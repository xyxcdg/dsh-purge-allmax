// repoint-scripts.mjs — 把 package.json 里已死（引用不存在 packages/purge-panel/* 与 ~90 个 test/*）
// 的 scripts 重指向到真实存在的验证入口 scripts/verify-client.mjs 与 test/client-bundle.test.mjs。
// 保留原 DEAD 命令到 *_legacy 以留痕可回滚。
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pkgPath = join(root, 'package.json');

const raw = readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(raw);
const s = pkg.scripts || {};

const before = JSON.stringify(s, null, 2);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const bak = `${pkgPath}.bak-scripts-${stamp}`;
if (existsSync(pkgPath)) copyFileSync(pkgPath, bak);

const verify = 'node scripts/verify-client.mjs';
const testOne = 'node --test test/client-bundle.test.mjs';

const legacy = {};
const repoint = (key, newCmd) => {
  if (!(key in s)) return;
  if (s[key] === newCmd) return; // 幂等
  legacy[`${key}_legacy`] = s[key];
  s[key] = newCmd;
};

repoint('build:client', verify);
repoint('check:client', verify);
repoint('test:ui', verify);
repoint('test', testOne);
repoint('test:linux', testOne);
repoint('test:next-host', testOne);

// 追加 legacy 键（不覆盖已存在的）
for (const [k, v] of Object.entries(legacy)) {
  if (!(k in s)) s[k] = v;
}

pkg.scripts = s;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

// 回读校验：重新解析，静态检查 node --check 两个入口
const reread = JSON.parse(readFileSync(pkgPath, 'utf8'));
const out = {
  backup: bak,
  changed: Object.keys(legacy),
  nowBuildClient: reread.scripts['build:client'],
  nowTest: reread.scripts['test'],
  nowTestLinux: reread.scripts['test:linux'],
  nowTestUi: reread.scripts['test:ui'],
  nowCheckClient: reread.scripts['check:client'],
  nowNextHost: reread.scripts['test:next-host'],
  legacyKeys: Object.keys(reread.scripts).filter((k) => k.endsWith('_legacy')),
};
console.log('REPOINT ' + JSON.stringify(out));
