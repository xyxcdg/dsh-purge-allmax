#!/usr/bin/env node
// verify-client.mjs — 验证 client.js 客户端 bundle 的完整性、品牌与功能标记。
// 修复原 build:client / check:client / test:ui 指向的 packages/purge-panel/*（从未提交，永久 DEAD）。
// 退出码：0 = 全部通过；1 = 有断言失败。
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const clientPath = join(root, 'client.js');

const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, name, detail });
  } catch (e) {
    results.push({ ok: false, name, detail: e && e.message ? e.message : String(e) });
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function countOf(hay, needle) {
  let n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

let src = '';
check('client.js 存在且非空', () => {
  assert(existsSync(clientPath), `找不到 ${clientPath}`);
  src = readFileSync(clientPath, 'utf8');
  assert(src.length > 100000, `client.js 体积异常：${src.length} 字节（应 >100000）`);
  return `${src.length} 字节`;
});

check('语法通过 node --check', () => {
  assert(src.length > 0, 'client.js 未读取到');
  execFileSync(process.execPath, ['--check', clientPath], { stdio: 'pipe' });
  return 'node --check EXIT 0';
});

check('客户端入口 __ModuleLoader__.load 存在', () => {
  assert(src.includes('__ModuleLoader__.load'), '缺少 __ModuleLoader__.load 客户端入口');
  return 'ok';
});

check('品牌标记 dsh-purge-allmax 存在(>=5)', () => {
  const n = countOf(src, 'dsh-purge-allmax');
  assert(n >= 5, `dsh-purge-allmax 出现 ${n} 次（应 >=5）`);
  return `${n} 次`;
});

check('演练台 __dshPurgeDrill 定义存在(=1)', () => {
  const n = countOf(src, 'var __dshPurgeDrill');
  assert(n === 1, `var __dshPurgeDrill 出现 ${n} 次（应 =1）`);
  return `${n} 次`;
});

check('停靠坞键 dock.clean 存在', () => {
  const n = countOf(src, '"dock.clean"');
  assert(n >= 1, '"dock.clean" 缺失');
  return `${n} 次`;
});

check('停靠坞键 dock.drill 存在', () => {
  const n = countOf(src, '"dock.drill"');
  assert(n >= 1, '"dock.drill" 缺失');
  return `${n} 次`;
});

check('无陈旧 UI 品牌 "dsh-purge Community"', () => {
  const n = countOf(src, 'dsh-purge Community');
  assert(n === 0, `仍残留 ${n} 处 "dsh-purge Community"（应 0，改写为 dsh-purge-allmax）`);
  return '0 处';
});

check('无陈旧 welcome.repo 指向社区仓', () => {
  const needle = '"welcome.repo": "https://github.com/YuJunZhiXue/dsh-purge"';
  const n = countOf(src, needle);
  assert(n === 0, `仍残留 ${n} 处旧 welcome.repo 社区仓链接（应 0）`);
  return '0 处';
});

let failed = 0;
for (const r of results) {
  const mark = r.ok ? '✔' : '✘';
  if (!r.ok) failed++;
  console.log(`${mark} ${r.name}  —  ${r.detail}`);
}
console.log('');
if (failed === 0) {
  console.log(`✔ 客户端 bundle 校验通过（${results.length}/${results.length}）`);
  process.exit(0);
} else {
  console.log(`✘ 客户端 bundle 校验失败（${failed}/${results.length}）`);
  process.exit(1);
}
