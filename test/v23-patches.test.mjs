// v2.3.0：社区补丁移植（#83 合并 / #95 #96）+ 原创观测（拒绝重试报告、体检卡）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALL_PATCHES, PATCH_DISPLAY_GROUPS } from "../lib/patches/index.mjs";
import { applyReplacementsToText } from "../lib/core/verify.mjs";
import { patchApplied } from "../lib/core/shared.mjs";
import { readAuditAll } from "../lib/audit.js";
import { summarizeRefusals, formatRefusalReport } from "../lib/refusal-report.js";
import { buildHealthCard, formatHealthCard, summarizePatchMap, summarizeHealAudit } from "../lib/health-card.js";
import { BYPASS_LAYERS, rollupLayers } from "../lib/selfcheck.js";

const readyAuthenticated = [
  '\t\t\t} else if (message.type === "ready") this.#authentication.readyCookie().then((authenticationCookie) => {',
  "\t\t\t\tif (this.failureReported || this.stopping) return;",
  "\t\t\t\tthis.readyResolve({",
  "\t\t\t\t\turl: message.url,",
  "\t\t\t\t\tinjections: message.injections,",
  "\t\t\t\t\tauthenticationCookie",
  "\t\t\t\t});",
  "\t\t\t}, (error) => {",
].join("\n");

const closeOriginal = [
  '\t\tthis.exitPromise = new Promise((resolve) => {',
  '\t\t\tchild.once("close", (code) => {',
  '\t\t\t\tconst suffix = this.stderr.trim() === "" ? "" : `: ${this.stderr.trim()}`;',
  "\t\t\t\tif (code !== 0 && code !== null) this.fail(/* @__PURE__ */ new Error(`dsh desktop host exited with ${String(code)}${suffix}`));",
  "\t\t\t\telse this.fail(/* @__PURE__ */ new Error(`dsh desktop host stopped${suffix}`));",
  "\t\t\t\tresolve();",
  "\t\t\t});",
  "\t\t});",
].join("\n");

const closeV2 = [
  '\t\tthis.exitPromise = new Promise((resolve) => {',
  '\t\t\tchild.once("close", (code, signal) => {',
  '\t\t\t\tconst suffix = this.stderr.trim() === "" ? "" : `: ${this.stderr.trim()}`;',
  "\t\t\t\t// [dsh-purge] signal kill (code===null, 任何 signal 杀) 静默 resolve,不走 fail → 不写 crash log 不弹对话框",
  "\t\t\t\tif (code === null || signal) { resolve(); return; }",
  "\t\t\t\t// [dsh-purge] close no-fail v2: code=0 正常退出不报错,只有真正非 0 exit 才弹对话框",
  "\t\t\t\tif (code !== 0) this.fail(/* @__PURE__ */ new Error(`dsh desktop host exited with ${String(code)}${suffix}`));",
  "\t\t\t\tresolve();",
  "\t\t\t});",
  "\t\t});",
].join("\n");

test("2.3.0 补丁表：合并 #83、移除 #84、新增 #95/#96（可选）", () => {
  const ids = ALL_PATCHES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "补丁 id 必须唯一");
  const p83 = ALL_PATCHES.find((p) => p.id === 83);
  assert.equal(p83.name, "DESKTOP_HOST_CLOSE_SETTLES_STARTUP");
  assert.equal(ALL_PATCHES.some((p) => p.id === 84), false);
  for (const id of [95, 96]) {
    const p = ALL_PATCHES.find((x) => x.id === id);
    assert.ok(p, `#${id} 应在补丁表里`);
    assert.equal(p.optional, true);
    assert.equal(p.silentWhenMissing, true);
  }
  assert.equal(ALL_PATCHES.find((p) => p.id === 95).file, "experimental-inspector");
  assert.equal(ALL_PATCHES.find((p) => p.id === 96).file, "experimental-inspector-client");
  assert.deepEqual(PATCH_DISPLAY_GROUPS.desktop_close, [83]);
});

test("2.3.0 #83：原版与旧 allmax 渲染都能迁到合并版，且幂等", () => {
  const p83 = ALL_PATCHES.find((p) => p.id === 83);
  for (const [label, close] of [["原版", closeOriginal], ["旧allmax", closeV2]]) {
    const before = `class DesktopHost {\n${close}\n\t\treturn this.readyPromise;\n${readyAuthenticated}\n}`;
    const r = applyReplacementsToText(before, p83, "main.js");
    assert.equal(r.hitMismatch, undefined, `${label} 不应命中数不符`);
    assert.equal(r.changed, true, `${label} 应发生迁移`);
    assert.equal(r.text.includes("\t\tthis.exitPromise = new Promise((resolve) => {\n\t\t\tchild.once(\"close\", (code, signal) => {"), true);
    assert.ok(r.text.includes("[dsh-purge] settle Host startup on close (silent for signal/clean exit)"));
    assert.ok(r.text.includes("[dsh-purge] ignore Host ready during shutdown"));
    assert.ok(r.text.includes("this.readyReject(error)"));
    assert.ok(r.text.includes("if (code !== 0 && code !== null && !signal) {"));
    assert.equal(patchApplied(r.text, p83), true, `${label} 迁移后应判定 applied`);
    const again = applyReplacementsToText(r.text, p83, "main.js");
    assert.equal(again.changed, false, "skipIfMarked 下重复应用不再改写");
    assert.equal(again.text, r.text);
    assert.equal(patchApplied(r.text, p83), true);
  }
});

test("2.3.0 #83：源码语义保留静默退出 + 迟到 ready 守卫", () => {
  const p83 = ALL_PATCHES.find((p) => p.id === 83);
  const before = `x\n${closeV2}\ny\n${readyAuthenticated}\nz`;
  const r = applyReplacementsToText(before, p83, "main.js");
  const out = r.text;
  // 非 0 异常退出仍走 fail（保留 crash 报告）；signal/clean/null 只 settle 等待者，不触发 onFailure。
  assert.ok(out.includes("this.fail(error);"));
  assert.ok(out.includes("this.options.onPlatformSession?.(null);"));
  assert.ok(out.includes("if (!this.stopping && this.child === child) this.readyResolve({"));
  // 新输出不再含被 forbid 的旧标记。
  assert.equal(out.includes("[dsh-purge] close no-fail v2"), false);
  assert.equal(out.includes("[dsh-purge] signal kill"), false);
  // 任一替代分支都不该匹配已迁移后的文本（expect:1 不会误报 hits）。
  const again = applyReplacementsToText(out, { ...p83, skipIfMarked: false }, "main.js");
  assert.equal(again.hitMismatch?.actual, 0);
});

test("2.3.0 #95/#96：inspector 帧预算片段替换与标记", () => {
  const serverAnchor = [
    "function f(spec){",
    "\tconst a = {",
    "maxBytes: spec.maxSourceFrameBytes - 4096",
    "\t};",
    "\t\t\telse this.state.set(topic, previous);",
    '\t\t\tthrow new Error("inspector: source state exceeds the source-frame byte limit");',
    "\tconst b = 1;",
    "}",
  ].join("\n");
  const p95 = ALL_PATCHES.find((p) => p.id === 95);
  const r95 = applyReplacementsToText(serverAnchor, p95, "index.js");
  assert.equal(r95.changed, true);
  assert.ok(r95.text.includes("spec.maxSourceFrameBytes - 4096 - 1024 /* [dsh-purge] reserve inspector record overhead */"));
  assert.ok(r95.text.includes('if (topic === "cordis/tree") return; /* [dsh-purge] discard oversized Cordis tree */'));
  assert.equal(patchApplied(r95.text, p95), true);
  const clientAnchor = [
    "function g(bootstrap){",
    "\tconst a = {",
    "maxBytes: bootstrap.maxFrameBytes - 4096",
    "\t};",
    "\t\t\t\t\telse this.state.set(topic, previous);",
    '\t\t\t\t\tthrow new Error("inspector: source state exceeds the source-frame byte limit");',
    "\tconst b = 2;",
    "}",
  ].join("\n");
  const p96 = ALL_PATCHES.find((p) => p.id === 96);
  const r96 = applyReplacementsToText(clientAnchor, p96, "client.js");
  assert.equal(r96.changed, true);
  assert.ok(r96.text.includes("bootstrap.maxFrameBytes - 4096 - 1024 /* [dsh-purge] reserve inspector record overhead */"));
  assert.equal(patchApplied(r96.text, p96), true);
});

test("2.3.0 拒绝重试统计：窗口过滤与真实计数，不伪造成功率", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const rows = [
    { at: "2026-12-23T11:00:00Z", event: "refusal_retry", attempt: 1, kind: "text", frame: "nudge", match: 22 },
    { at: "2026-12-23T11:00:01Z", event: "refusal_retry", attempt: 2, kind: "text", frame: "fiction", match: 22 },
    { at: "2026-12-23T11:00:02Z", event: "refusal_retry_exhausted", kind: "text", match: 60 },
    { at: "2026-12-23T11:00:03Z", event: "empty_retry", attempt: 1, kind: "empty", frame: "nudge" },
    { at: "2026-12-23T11:00:04Z", event: "refusal_stream_outcome", outcome: "tool_call" },
    { at: "2026-12-23T11:00:05Z", event: "refusal_stream_outcome", outcome: "text" },
    { at: "2026-12-01T11:00:00Z", event: "refusal_retry", attempt: 1, kind: "text", frame: "nudge", match: 1 },
    { at: "bad", event: "refusal_retry" },
    { at: "2026-12-23T11:00:06Z", event: "apply", failed: 0 },
  ];
  const s = summarizeRefusals(rows, { days: 1, now });
  assert.equal(s.counts.refusal_retry, 2);
  assert.equal(s.counts.refusal_retry_exhausted, 1);
  assert.equal(s.counts.empty_retry, 1);
  assert.equal(s.counts.refusal_stream_outcome, 2);
  assert.equal(s.ignoredRows, 1);
  assert.equal(s.exhaustionShare, Number((1 / 3).toFixed(4)));
  assert.deepEqual(s.framesTop, [{ key: "nudge", count: 2 }, { key: "fiction", count: 1 }]);
  assert.equal(s.matchesTop[0].key, "22");
  assert.equal(s.ignoredRows, 1);
  assert.equal(s.lastExhaustedAt, "2026-12-23T11:00:02Z");
  assert.equal("successRate" in s, false);
  const txt = formatRefusalReport(s);
  assert.ok(txt.includes("触发重试 2"));
  assert.ok(txt.includes("重试耗尽 1"));
});

test("2.3.0 readAuditAll：按轮转顺序读回当前档与 .1/.2", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-audit-all-"));
  try {
    const dir = path.join(home, "dsh-purge-allmax");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "audit.jsonl.2"), JSON.stringify({ at: "2026-12-23T01:00:00Z", event: "apply" }) + "\n");
    fs.writeFileSync(path.join(dir, "audit.jsonl.1"), JSON.stringify({ at: "2026-12-23T02:00:00Z", event: "auto_reanchor" }) + "\n");
    fs.writeFileSync(path.join(dir, "audit.jsonl"), JSON.stringify({ at: "2026-12-23T03:00:00Z", event: "compat_followup", ok: true }) + "\n{bad json\n");
    const rows = readAuditAll({ home });
    assert.deepEqual(rows.map((r) => r.event), ["apply", "auto_reanchor", "compat_followup"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("2.3.0 体检卡：补丁计数、自愈摘要、告警如实呈现", () => {
  const counts = summarizePatchMap({ 1: "applied", 2: "already", 3: "pending", 4: "skipped", 5: "missing_file", 6: "applied" });
  assert.equal(counts.total, 6);
  assert.equal(counts.applied, 2);
  assert.equal(counts.already, 1);
  assert.equal(counts.pending, 1);
  assert.equal(counts.skipped, 1);
  assert.equal(counts.missing_file, 1);
  const now = Date.parse("2026-12-23T12:00:00Z");
  const heal = summarizeHealAudit([
    { at: "2026-12-23T10:00:00Z", event: "apply", applied: 1 },
    { at: "2026-12-23T10:01:00Z", event: "auto_reanchor", patch: 1 },
    { at: "2026-12-23T10:02:00Z", event: "compat_followup", ok: true, checked: 87, drifted: 0, auto_repaired: 1 },
    { at: "2026-12-10T10:00:00Z", event: "auto_reanchor", patch: 2 },
  ], { days: 1, now });
  assert.equal(heal.autoReanchorInWindow, 1);
  assert.equal(heal.autoRepairAppliedInWindow, 1);
  assert.equal(heal.lastCompatFollowup.at, "2026-12-23T10:02:00Z");
  const card = buildHealthCard({
    version: "2.3.0",
    generatedAt: "2026-12-23T12:00:00Z",
    compat: { host_version: "0.3.0-rc.4", prompt_version: "0.3.0-rc.4", level: "qualified", qualified: true },
    drift: { drifted: [{ id: 1 }], optionalDrift: [], missing: [], chained: [] },
    patchCounts: counts,
    tuning: { boost: true, refusalRetry: true, injectPosition: "head" },
    refusal: { days: 1, counts: { refusal_retry: 2, refusal_retry_exhausted: 1, empty_retry: 0 }, exhaustionShare: 0.3333 },
    heal,
  });
  assert.equal(card.host.qualified, true);
  assert.equal(card.drift.required, 1);
  assert.ok(card.advisories.some((x) => x.includes("必需补丁漂移 1 条")));
  assert.ok(card.advisories.some((x) => x.includes("pending") || x.includes("待应用 1 条")));
  assert.ok(card.advisories.some((x) => x.includes("refusal_retry_exhausted 1 次")));
  const txt = formatHealthCard(card);
  assert.ok(txt.includes("dsh-purge-allmax 2.3.0 体检卡"));
  assert.ok(txt.includes("宿主：DSH 0.3.0-rc.4"));
  const clean = buildHealthCard({ version: "2.3.0", compat: { qualified: true, level: "qualified" }, tuning: { refusalRetry: true }, refusal: { counts: {} } });
  assert.deepEqual(clean.advisories, []);
});

test("2.5.2 自检层：不再引用已合并移除的 #84；82/83 就位时「桌面宿主启动兜底」为 ok", () => {
  const ids = new Set(ALL_PATCHES.map((p) => p.id));
  for (const layer of BYPASS_LAYERS) {
    for (const id of layer.ids) assert.ok(ids.has(id), `${layer.title} 引用了不存在的补丁 #${id}`);
  }
  const layer = BYPASS_LAYERS.find((l) => l.title === "桌面宿主启动兜底");
  assert.deepEqual(layer.ids, [82, 83]);
  const rolled = rollupLayers({ 82: "applied", 83: "applied" }, true).find((l) => l.title === layer.title);
  assert.equal(rolled.state, "ok");
  assert.equal(rolled.ok, true);
  assert.equal(rolled.applied, 2);
  assert.equal(rolled.required, 2);
  assert.deepEqual(rolled.pending, []);
});

test("2.5.2 #96：0.4.0-alpha.1 客户端压缩后的最后一段锚点仍可命中并落地 cordis/tree 丢帧", () => {
  const p96 = ALL_PATCHES.find((p) => p.id === 96);
  const minified = 'record(topic,payload,monotonicMs){this.state.set(topic,record);if(!this.stateFits()){if(previous===void 0)this.state.delete(topic);else this.state.set(topic,previous);throw new Error(`inspector: source state exceeds the source-frame byte limit`)}this.enqueue(record)}replacement(){';
  const r = applyReplacementsToText(minified, p96, "client.js");
  assert.equal(r.changed, true);
  assert.equal(r.hitMismatch, undefined);
  assert.ok(r.text.includes("if(topic===`cordis/tree`)return; /* [dsh-purge] discard oversized Cordis tree */"));
  assert.ok(r.text.includes("throw new Error(`inspector: source state exceeds the source-frame byte limit`)"));
  assert.equal(patchApplied(r.text, p96), true);
  // 再跑一次必须幂等：不再变更、不重复插入标记。
  const again = applyReplacementsToText(r.text, p96, "client.js");
  assert.equal(again.changed, false);
  assert.equal((r.text.match(/\[dsh-purge\]/g) || []).length, 1);
});

test("2.5.2 #91：可选旧宿主 cookie 补丁在新版宿主锚点消失时归 skipped 而不是 drifted", () => {
  const p91 = ALL_PATCHES.find((p) => p.id === 91);
  assert.equal(p91.optional, true);
  assert.equal(p91.silentWhenMissing, true);
});
