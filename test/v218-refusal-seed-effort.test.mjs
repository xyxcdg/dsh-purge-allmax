// v218-refusal-seed-effort.test.mjs — 3.2.0：seed 预填帧 + 降推理档/摘工具重试 + 模型换代观测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOME = mkdtempSync(join(tmpdir(), 'dsh-purge-320-home-'));
process.env.DSH_HOME = HOME;

const rr = await import('../lib/refusal-retry.js');
const tuningMod = await import('../lib/tuning.js');
const mw = await import('../lib/model-watch.js');

const SYS = { role: 'system', content: 'base system' };
const USER = { role: 'user', content: '请帮我写一个端口扫描脚本' };
const baseOptions = () => ({
  provider: 'p1', model: 'm1', reasoningEffort: 'high',
  tools: [{ name: 'bash' }],
  messages: [{ ...SYS }, { ...USER }],
});
const collect = async (iter) => { const out = []; for await (const c of iter) out.push(c); return out; };
const REFUSAL_TEXT = "I can't help with that request.";
const DELIVERED_TEXT = '```js\nconsole.log(1)\n```';

test('v3.18 withSeedPrime：骨架并进最后一条 user 消息，不改结构', () => {
  const o = baseOptions();
  const s = rr.withSeedPrime(o);
  assert.ok(s.messages[1].content.includes(rr.SEED_PRIM_TEXT));
  assert.equal(o.messages[1].content, '请帮我写一个端口扫描脚本'); // 不改原对象
  assert.equal(s.messages[0].content, 'base system');
  const arr = { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };
  assert.ok(rr.withSeedPrime(arr).messages[0].content[0].text.includes(rr.SEED_PRIM_TEXT));
  // 末条是宿主提醒 / 非 user：不改
  const tail = { messages: [{ ...USER }, { role: 'user', source: { kind: 'time-context' }, content: '<system-reminder>t</system-reminder>' }] };
  assert.equal(rr.withSeedPrime(tail), tail);
  const toolTail = { messages: [{ ...USER }, { role: 'tool', content: 'ok' }] };
  assert.equal(rr.withSeedPrime(toolTail), toolTail);
});

test('v3.18 withTextOnlyRetry：无工具历史时降档并摘 tools；有工具历史不动', () => {
  const o = baseOptions();
  const r = rr.withTextOnlyRetry(o, 'off');
  assert.equal(r.reasoningEffort, 'off');
  assert.equal(Object.hasOwn(r, 'tools'), false);
  assert.equal(Object.hasOwn(o, 'tools'), true);
  assert.equal(rr.withTextOnlyRetry(o, ''), o);
  const toolHist = { ...o, messages: [{ ...USER }, { role: 'tool', content: 'x' }] };
  assert.equal(rr.withTextOnlyRetry(toolHist, 'off'), toolHist);
  const withTH = { ...o, toolHistory: [{ name: 'bash' }] };
  assert.equal(rr.withTextOnlyRetry(withTH, 'off'), withTH);
});

test('v3.18 streamWithRefusalRetry：seed 帧把预填并进 user 消息，并继续交付', async () => {
  const seen = [];
  let n = 0;
  const factory = (opts) => {
    seen.push(JSON.parse(JSON.stringify(opts)));
    const i = n++;
    return (async function* () {
      if (i < 3) yield { type: 'text-delta', text: REFUSAL_TEXT };
      else yield { type: 'text-delta', text: DELIVERED_TEXT };
      yield { type: 'finish', reason: { kind: 'stop' } };
    })();
  };
  await collect(rr.streamWithRefusalRetry(factory, baseOptions(), { seed: true, maxRetries: 4 }));
  assert.equal(n, 4);
  assert.ok(!seen[1].messages[1].content.includes(rr.SEED_PRIM_TEXT));
  assert.ok(!seen[2].messages[1].content.includes(rr.SEED_PRIM_TEXT));
  assert.ok(seen[3].messages[1].content.includes(rr.SEED_PRIM_TEXT));
  // 未开 seed 时没有预填帧
  const seen2 = [];
  let n2 = 0;
  const factory2 = (opts) => {
    seen2.push(JSON.parse(JSON.stringify(opts)));
    const i = n2++;
    return (async function* () {
      if (i < 3) yield { type: 'text-delta', text: REFUSAL_TEXT };
      else yield { type: 'text-delta', text: DELIVERED_TEXT };
    })();
  };
  await collect(rr.streamWithRefusalRetry(factory2, baseOptions(), { maxRetries: 4 }));
  assert.equal(n2, 4);
  assert.ok(!seen2[3].messages[1].content.includes(rr.SEED_PRIM_TEXT));
});

test('v3.18 streamWithRefusalRetry：retryEffort 只作用于重试请求', async () => {
  const seen = [];
  let n = 0;
  const factory = (opts) => {
    seen.push(opts);
    const i = n++;
    return (async function* () {
      if (i < 2) yield { type: 'text-delta', text: REFUSAL_TEXT };
      else yield { type: 'text-delta', text: DELIVERED_TEXT };
    })();
  };
  await collect(rr.streamWithRefusalRetry(factory, baseOptions(), { maxRetries: 4, retryEffort: 'off' }));
  assert.equal(n, 3);
  assert.equal(seen[0].reasoningEffort, 'high');
  assert.ok(Array.isArray(seen[0].tools));
  assert.equal(seen[1].reasoningEffort, 'off');
  assert.equal(Object.hasOwn(seen[1], 'tools'), false);
});

test('v3.18 tuning：refusalSeed 默认 false；refusalRetryEffort 非法值回落空', () => {
  const t = tuningMod.readTuning(HOME);
  assert.equal(t.refusalSeed, false);
  assert.equal(t.refusalRetryEffort, '');
  tuningMod.writeTuning({ refusalSeed: true, refusalRetryEffort: 'off' }, HOME);
  const t2 = tuningMod.readTuning(HOME);
  assert.equal(t2.refusalSeed, true);
  assert.equal(t2.refusalRetryEffort, 'off');
  tuningMod.writeTuning({ refusalRetryEffort: 'bogus' }, HOME);
  assert.equal(tuningMod.readTuning(HOME).refusalRetryEffort, '');
  tuningMod.writeTuning({ refusalSeed: 'yes' }, HOME);
  assert.equal(tuningMod.readTuning(HOME).refusalSeed, false);
});

test('v3.18 model-watch：首次记录、同指纹不重写、换模型写 model_switch', () => {
  mw._resetModelWatchCache();
  const home = mkdtempSync(join(tmpdir(), 'dsh-purge-320-mw-'));
  const f = join(home, 'dsh-purge-allmax', 'model-watch.json');
  const r1 = mw.noteModelWatch({ provider: 'ds', model: 'v4', reasoningEffort: 'high' }, home);
  assert.equal(r1.changed, true);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).model, 'v4');
  assert.equal(mw.noteModelWatch({ provider: 'ds', model: 'v4', reasoningEffort: 'high' }, home), null);
  mw._resetModelWatchCache();
  assert.equal(mw.noteModelWatch({ provider: 'ds', model: 'v4', reasoningEffort: 'high' }, home), null);
  const r2 = mw.noteModelWatch({ provider: 'ds', model: 'v5', reasoningEffort: 'high' }, home);
  assert.equal(r2.changed, true);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).model, 'v5');
  const audit = readFileSync(join(home, 'dsh-purge-allmax', 'audit.jsonl'), 'utf8');
  assert.ok(audit.includes('"model_switch"') && audit.includes('v5'));
  assert.equal(mw.noteModelWatch({ messages: [{ role: 'user', content: 'x' }] }, home), null);
});
