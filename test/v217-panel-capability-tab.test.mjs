// v2.17.0 — 面板「能力」页签：client.js 内 TABS 新增 capability + 只读 CapabilityPanel（GET /dsh-purge/capabilities）+ PurgePage 区块。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientPath = path.join(repo, "client.js");
const src = fs.readFileSync(clientPath, "utf8");
const snippetOf = (name, endMarker) => {
  const i = src.indexOf("function " + name + "() {");
  assert.ok(i >= 0, "缺少 function " + name);
  const j = src.indexOf(endMarker, i);
  return src.slice(i, j > i ? j : i + 4000);
};

test("v2.17 面板「能力」页签存在：TABS 含 capability，PurgePage 有隐藏区块与 visited 门控", () => {
  assert.ok(src.includes('var TABS = [\n  ["capability", "能力", "能力晶格与下一步"],'), "TABS 缺少 capability 项");
  assert.ok(src.includes('{ hidden: tab !== "capability", className: "dshpp-sec" },'), "缺少 capability 区块 hidden 判定");
  assert.ok(src.includes("visited.capability ? h(CapabilityPanel) : null"), "缺少 visited.capability 门控渲染");
  // 原有页签仍在（没有被替换掉）
  for (const k of ['["status",', '["prompt",', '["rules",', '["skills",', '["drill",', '["more",']) assert.ok(src.includes(k), "原有页签丢失 " + k);
});

test("v2.17 CapabilityPanel 只读：仅 GET /dsh-purge/capabilities，渲染计数/逐项/进化下一步，无写操作", () => {
  const snip = snippetOf("CapabilityPanel", "function PurgePage() {");
  assert.ok(snip.includes('apiJson("/dsh-purge/capabilities")'), "未请求 /dsh-purge/capabilities");
  assert.ok(snip.includes("map.counts") && snip.includes("map.capabilities"), "未读取 counts/capabilities");
  assert.ok(snip.includes("map.evolution") || snip.includes("map && map.evolution"), "未读取 evolution");
  assert.ok(snip.includes("刷新") && snip.includes("逐项（只读）"), "缺少刷新/逐项文案");
  assert.ok(!/method\s*:\s*["\x27]POST["\x27]/i.test(snip), "CapabilityPanel 不得发写请求");
  assert.ok(!snip.includes("writeFile") && !snip.includes("fetch("), "CapabilityPanel 只允许 apiJson 只读");
});

test("v2.17 校验链：verify-client 9/9 通过、品牌精确计数未被破坏（仍 9 次）", () => {
  const r = spawnSync(process.execPath, [path.join(repo, "scripts", "verify-client.mjs")], { cwd: repo, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /客户端 bundle 校验通过（9\/9）/);
  const countOf = (hay, needle) => { let n = 0, i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; } return n; };
  assert.equal(countOf(src, "dsh-purge-allmax"), 9);
  assert.equal(countOf(src, "var __dshPurgeDrill"), 1);
  // 后端路由仍在（面板读取的数据源）
  const idx = fs.readFileSync(path.join(repo, "lib", "index.js"), "utf8");
  assert.ok(idx.includes('path: "/dsh-purge/capabilities"'), "lib/index.js 缺少 /dsh-purge/capabilities 路由");
});
