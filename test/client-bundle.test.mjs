// client-bundle.test.mjs — 用 node:test 复刻 scripts/verify-client.mjs 的断言，
// 给原 DEAD 的 test / test:linux / test:next-host 三个 npm 脚本提供可运行入口。
// 运行：node --test test/client-bundle.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const clientPath = join(root, 'client.js');

const src = existsSync(clientPath) ? readFileSync(clientPath, 'utf8') : '';
const countOf = (hay, needle) => {
  let n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
};

test('client.js 存在且体积正常', () => {
  assert.ok(existsSync(clientPath), `找不到 ${clientPath}`);
  assert.ok(src.length > 100000, `client.js 体积异常：${src.length} 字节`);
});

test('client.js 语法通过 node --check', () => {
  execFileSync(process.execPath, ['--check', clientPath], { stdio: 'pipe' });
});

test('客户端入口 __ModuleLoader__.load 存在', () => {
  assert.ok(src.includes('__ModuleLoader__.load'));
});

test('品牌标记 dsh-purge-allmax 出现 >=5 次', () => {
  assert.ok(countOf(src, 'dsh-purge-allmax') >= 5);
});

test('演练台 var __dshPurgeDrill 出现 1 次', () => {
  assert.equal(countOf(src, 'var __dshPurgeDrill'), 1);
});

test('停靠坞键 dock.clean / dock.drill 存在', () => {
  assert.ok(countOf(src, '"dock.clean"') >= 1);
  assert.ok(countOf(src, '"dock.drill"') >= 1);
});

test('无陈旧 UI 品牌 "dsh-purge Community"', () => {
  assert.equal(countOf(src, 'dsh-purge Community'), 0);
});

test('无陈旧 welcome.repo 指向社区仓', () => {
  assert.equal(countOf(src, '"welcome.repo": "https://github.com/YuJunZhiXue/dsh-purge"'), 0);
});
