// compat-followup-qualify.test.mjs — 版本通过状态由逐条回归报告动态决定（不靠手工白名单）。
// 运行：node --test test/compat-followup-qualify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { effectiveCompatibility } from '../lib/compat-followup.js';
import { ALL_PATCHES } from '../lib/core.js';
import { readFileSync } from 'node:fs';

const pluginVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const TOTAL = ALL_PATCHES.length;

const raw = (host_version = '9.9.9') => ({
  host_version,
  prompt_version: host_version,
  runtime_supported: true,
  family_qualified: true,
  sealed_host: false,
  layout_found: true,
  qualified: false,
  level: 'unverified',
  kernel: { qualified: false },
  message: 'unverified',
});

function homeWith(report) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-purge-autofollow-'));
  mkdirSync(join(home, 'dsh-purge'), { recursive: true });
  writeFileSync(join(home, 'dsh-purge', 'compat-report.json'), JSON.stringify(report));
  return home;
}

const cleanReport = (extra = {}) => ({
  ok: true,
  host_version: '9.9.9',
  ts: '2026-01-01T00:00:00.000Z',
  plugin_version: pluginVersion,
  patch_total: TOTAL,
  expected: TOTAL,
  checked: TOTAL,
  drifted: [],
  optionalDrift: [{ id: 76 }, { id: 91 }, { id: 54 }],
  chained: [],
  missing: [],
  pass_rate: 1,
  promotable: true,
  qualified: false,
  level: 'unverified',
  ...extra,
});

test('当前宿主版本 + 必需项全绿报告 => 动态 qualified（不写版本白名单）', () => {
  const out = effectiveCompatibility(raw(), homeWith(cleanReport()));
  assert.equal(out.level, 'qualified');
  assert.equal(out.qualified, true);
  assert.equal(out.auto_qualified, true);
});

test('报告过期/缺失/有必需漂移 => 保持 unverified', () => {
  assert.equal(effectiveCompatibility(raw(), homeWith(cleanReport({ host_version: '9.9.8' }))).level, 'unverified');
  assert.equal(effectiveCompatibility(raw(), mkdtempSync(join(tmpdir(), 'dsh-purge-autofollow-none-'))).level, 'unverified');
  assert.equal(effectiveCompatibility(raw(), homeWith(cleanReport({ drifted: [{ id: 1 }] }))).level, 'unverified');
  assert.equal(effectiveCompatibility(raw(), homeWith(cleanReport({ missing: [{ id: 1 }] }))).level, 'unverified');
  assert.equal(effectiveCompatibility(raw(), homeWith(cleanReport({ chained: [{ id: 1 }] }))).level, 'unverified');
  assert.equal(effectiveCompatibility(raw(), homeWith(cleanReport({ checked: 0, pass_rate: 0, promotable: false }))).level, 'unverified');
});

test('已 qualified 的静态基线原样返回', () => {
  const already = { ...raw(), qualified: true, level: 'qualified' };
  assert.equal(effectiveCompatibility(already, homeWith(cleanReport())), already);
});
