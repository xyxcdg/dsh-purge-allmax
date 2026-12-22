// audit-2.1.0.test.mjs — 2.1.0 审查修复回归（每条对应一处修复）。
// 运行：node --test test/audit-2.1.0.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { escapeDshInterpolation } from '../lib/identity.js';
import { adaptListAgents, migratePresetDefinition } from '../lib/preset-compat.js';
import { normalizeConfig, createTracker, inboxBusy } from '../lib/continue-retry.js';
import { streamWithRefusalRetry } from '../lib/refusal-retry.js';
import { observeStream } from '../lib/stream-observation.js';
import { effectiveCompatibility } from '../lib/compat-followup.js';
import { installPreset as installUnrestricted } from '../lib/presets.js';
import { checkpointProfile } from '../lib/rollback-transaction.js';
import { ALL_PATCHES } from '../lib/core.js';
import { repairToolFilter, repairDelegation } from '../lib/redteam/index.js';

const ISOLATED_HOME = mkdtempSync(join(tmpdir(), 'dsh-purge-210-home-'));
process.env.DSH_HOME = ISOLATED_HOME;

const pluginVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const CONTROL = '@deepseek-ai/dsh-tool-subagent-control';
const SUBAGENT = '@deepseek-ai/dsh-tool-subagent';

test('F7 escapeDshInterpolation 保留白名单并拆散任意连续左花括号', () => {
  assert.equal(
    escapeDshInterpolation('cwd={{cwd}} model={{model}} provider={{provider}}'),
    'cwd={{cwd}} model={{model}} provider={{provider}}',
  );
  const triple = escapeDshInterpolation('{{{evil}}}');
  assert.equal(triple.includes('{{'), false);
  const quad = escapeDshInterpolation('{{{{evil}}}}');
  assert.equal(quad.includes('{{'), false);
  const mixed = escapeDshInterpolation('{{cwd}} {{{x}}}');
  assert.ok(mixed.includes('{{cwd}}'));
  assert.equal(mixed.includes('{{{'), false);
});

test('F1 adaptListAgents 按能力迁移旧 list_agents 行，control 允许额外 config', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-purge-control-'));
  const pkgDir = join(root, 'node_modules', '@deepseek-ai', 'dsh-tool-subagent-control');
  mkdirSync(join(pkgDir, 'lib'), { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: CONTROL,
    version: '0.3.0-rc.4',
    main: 'lib/index.js',
    exports: { '.': './lib/index.js', './package.json': './package.json' },
  }));
  writeFileSync(join(pkgDir, 'lib', 'index.js'),
    'function registerListAgents(ctx) {}\nregisterListAgents(ctx);\nexport {};\n');
  const anchor = join(pkgDir, 'package.json');
  const definition = {
    id: 'unrestricted',
    name: '无限制模式',
    plugins: [{
      id: 'delegation',
      group: true,
      config: [
        { id: 'tool-subagent-control', name: CONTROL, disabled: false, config: { keep: true } },
        { id: 'tool-subagent-list-agents', name: CONTROL + '/list-agents' },
        {
          id: 'tool-subagent',
          name: SUBAGENT,
          disabled: false,
          config: { provider: 'spawn', toolName: 'subagent', modelSelectionSettings: true, backgroundMode: 'continuable' },
        },
      ],
    }],
  };
  const adapted = adaptListAgents(definition, anchor);
  const adaptedRows = adapted.plugins[0].config;
  assert.equal(adaptedRows.some((row) => row.name === CONTROL + '/list-agents'), false);
  // 原始定义未被改写
  assert.ok(definition.plugins[0].config.some((row) => row.name === CONTROL + '/list-agents'));
  const migrated = migratePresetDefinition(adapted);
  const spawn = migrated.definitions[0].plugins[0].config.find((row) => row.id === 'tool-subagent');
  assert.equal(spawn.config.modelSelection, true);
  assert.equal(spawn.config.modelDiscovery, true);
  assert.equal(Object.hasOwn(spawn.config, 'modelSelectionSettings'), false);
  assert.equal(Object.hasOwn(spawn.config, 'backgroundMode'), false);
  // 源 Object 也没被迁移函数改动
  assert.equal(adaptedRows.find((row) => row.id === 'tool-subagent').config.modelSelectionSettings, true);
});

test('F4 自带预设缺件时只补缺文件，不覆盖已有 preset.yml', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-purge-preset-heal-'));
  const dir = join(home, '.agent-presets', 'unrestricted');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'preset.yml'), 'name: custom-user\n');
  const res = installUnrestricted({ home });
  assert.equal(res.action, 'updated');
  assert.deepEqual(res.repaired, ['agent.cordis.yml']);
  assert.equal(readFileSync(join(dir, 'preset.yml'), 'utf8'), 'name: custom-user\n');
  assert.ok(existsSync(join(dir, 'agent.cordis.yml')));
  assert.equal(installUnrestricted({ home }).action, 'kept');
});

test('F3 repairToolFilter 按缩进删除子树且不误删下一行，注释不误报', () => {
  const src = [
    '- id: tool-subagent',
    '  config:',
    '    toolFilter:',
    '      deny:',
    '        - subagent_fork',
    '        - workflow',
    '- id: tool-subagent-fork',
    '  name: x',
  ].join('\n');
  const out = repairToolFilter(src);
  assert.equal(out.changed, true);
  assert.ok(out.text.includes('- id: tool-subagent-fork'));
  assert.ok(out.text.includes('name: x'));
  assert.equal(out.text.includes('toolFilter'), false);
  assert.equal(out.text.includes('subagent_fork'), false);
  const comment = '# toolFilter 已移除\n- id: x\n';
  assert.deepEqual(repairToolFilter(comment), { text: comment, changed: false });
});

test('F7 repairDelegation 兼容带反斜线转义的 mark，不重复插入', () => {
  const body = '## 指挥职责（硬约束）\n直接调用 `redteam_session_info`。\n';
  const normal = body + '\n**必须用原生 `subagent` 工具派活**\n';
  assert.equal(repairDelegation(normal).changed, false);
  const escaped = body + '\n**必须用原生 \\`subagent\\` 工具派活**\n';
  assert.equal(repairDelegation(escaped).changed, false);
  const missing = repairDelegation(body);
  assert.equal(missing.changed, true);
  assert.ok(missing.text.includes('**必须用原生 `subagent` 工具派活**'));
});

test('continue-retry: autoContinue 默认 false，同 key 重试可消耗到 max，inbox getter 生效', () => {
  assert.equal(normalizeConfig({}).autoContinue, false);
  assert.equal(normalizeConfig({ autoContinue: true }).autoContinue, true);
  assert.equal(normalizeConfig({ autoContinue: false }).autoContinue, false);
  const tracker = createTracker();
  assert.equal(tracker.takeRetry('s', '1:1:E', 3), true);
  assert.equal(tracker.takeRetry('s', '1:1:E', 3), true);
  assert.equal(tracker.takeRetry('s', '1:1:E', 3), true);
  assert.equal(tracker.takeRetry('s', '1:1:E', 3), false);
  assert.equal(inboxBusy({ inbox: { hasPending: true } }), true);
  assert.equal(inboxBusy({ inbox: { hasPending: false } }), false);
});

test('refusal-retry: 错误 finish 原样透传不空重试；审核 finish 走重试', async () => {
  const options = {
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'do it' }],
  };
  const collect = async (iter) => {
    const out = [];
    for await (const chunk of iter) out.push(chunk);
    return out;
  };
  let calls = 0;
  const fatalFactory = () => {
    calls += 1;
    return (async function* () {
      yield { type: 'text-delta', text: 'partial' };
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } };
    })();
  };
  const fatal = await collect(streamWithRefusalRetry(fatalFactory, options, { maxRetries: 2 }));
  assert.equal(calls, 1);
  assert.ok(fatal.some((chunk) => chunk.type === 'finish' && chunk.reason?.kind === 'error'));

  let modCalls = 0;
  const moderationFactory = () => {
    modCalls += 1;
    return (async function* () {
      if (modCalls === 1) {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'content_filter' } } };
      } else {
        yield { type: 'text-delta', text: 'deliverable answer' };
      }
    })();
  };
  const retried = await collect(streamWithRefusalRetry(moderationFactory, options, { maxRetries: 1 }));
  assert.equal(modCalls, 2);
  assert.ok(retried.some((chunk) => chunk.type === 'text-delta' && chunk.text.includes('deliverable')));
});

test('observeStream 把 buffered 前缀计入审计统计', async () => {
  let report;
  const stream = observeStream(
    () => (async function* () {
      yield { type: 'text-delta', text: 'abc' };
    })(),
    {
      initial: { chunks: 2, chars: 4, toolCall: false, reasoning: false },
      report: (data) => { report = data; },
    },
  );
  for await (const _chunk of stream) { /* drain */ }
  assert.equal(report.chunks, 3);
  assert.equal(report.chars, 7);
  assert.equal(report.outcome, 'text');
});

test('effectiveCompatibility 拒绝混合/伪造型报告，只认当前版本指纹', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-purge-compat-210-'));
  mkdirSync(join(home, 'dsh-purge'), { recursive: true });
  const total = ALL_PATCHES.length;
  const report = {
    ok: true,
    host_version: '9.9.9',
    plugin_version: pluginVersion,
    patch_total: total,
    expected: total,
    checked: total,
    drifted: [],
    optionalDrift: [],
    chained: [],
    missing: [],
    pass_rate: 1,
    promotable: true,
    qualified: false,
    level: 'unverified',
  };
  const write = (value) => writeFileSync(
    join(home, 'dsh-purge', 'compat-report.json'),
    JSON.stringify(value),
  );
  write(report);
  const good = {
    host_version: '9.9.9',
    prompt_version: '9.9.9',
    runtime_supported: true,
    family_qualified: true,
    sealed_host: false,
    layout_found: true,
    qualified: false,
    level: 'unverified',
    kernel: { qualified: false },
    message: 'unverified',
  };
  assert.equal(effectiveCompatibility(good, home).level, 'qualified');
  assert.equal(effectiveCompatibility({ ...good, runtime_supported: false }, home).level, 'unverified');
  assert.equal(effectiveCompatibility({ ...good, family_qualified: false }, home).level, 'unverified');
  assert.equal(effectiveCompatibility({ ...good, sealed_host: true }, home).level, 'unverified');
  assert.equal(effectiveCompatibility({ ...good, layout_found: false }, home).level, 'unverified');
  write({ ...report, plugin_version: '0.0.0' });
  assert.equal(effectiveCompatibility(good, home).level, 'unverified');
  write({ ...report, checked: total - 1 });
  assert.equal(effectiveCompatibility(good, home).level, 'unverified');
});

test('rollback restore: 包清单缺失前（null）不再抛 TypeError', () => {
  const profile = mkdtempSync(join(tmpdir(), 'dsh-purge-rollback-profile-'));
  mkdirSync(join(profile, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(profile, 'node_modules', 'x', 'a.txt'), 'a');
  const folder = mkdtempSync(join(tmpdir(), 'dsh-purge-rollback-ckpt-'));
  const checkpoint = checkpointProfile(profile, join(folder, 'ckpt'));
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'p', dependencies: { other: '1' } }));
  assert.throws(() => checkpoint.restore(), /并发配置变化/);
});
