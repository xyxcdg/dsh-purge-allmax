// v2.12.0 — 能力快照时间线：snapshots.jsonl → 变化史（capabilities --history）+ evolve scan 自动采样。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { appendCapabilitySnapshot, readCapabilitySnapshots, capabilityTimeline, formatCapabilityTimeline } from "../lib/capability-map.js";
import { formatScanResult } from "../lib/evidence-adapter.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function fakeMap(statuses) {
  const capabilities = Object.entries(statuses).map(([id, status]) => ({ id, status }));
  const counts = { total: capabilities.length, on: 0, off: 0, degraded: 0, unknown: 0 };
  for (const c of capabilities) counts[c.status] += 1;
  return { counts, capabilities };
}
const snap = (at, statuses) => {
  const m = fakeMap(statuses);
  return { at, ...m.counts, items: Object.entries(statuses).map(([id, status]) => ({ id, status })) };
};

test("v2.12 capabilityTimeline：首条 delta 为零，后续给出 Δ 与变化域", () => {
  const rows = [
    snap("2026-12-31T00:00:00.000Z", { a: "on", b: "on" }),
    snap("2026-12-31T01:00:00.000Z", { a: "degraded", b: "on" }),
    snap("2026-12-31T02:00:00.000Z", { a: "degraded", b: "off" }),
  ];
  const tl = capabilityTimeline(rows);
  assert.equal(tl.count, 3);
  assert.equal(tl.firstAt, "2026-12-31T00:00:00.000Z");
  assert.equal(tl.lastAt, "2026-12-31T02:00:00.000Z");
  assert.deepEqual(tl.entries[0].delta, { on: 0, off: 0, degraded: 0, unknown: 0 });
  assert.deepEqual(tl.entries[0].changed, []);
  assert.equal(tl.entries[1].delta.on, -1); assert.equal(tl.entries[1].delta.degraded, 1);
  assert.deepEqual(tl.entries[1].changed, [{ id: "a", from: "on", to: "degraded" }]);
  assert.equal(tl.entries[2].delta.off, 1);
  assert.deepEqual(tl.entries[2].changed, [{ id: "b", from: "on", to: "off" }]);
  assert.deepEqual(capabilityTimeline([]), { count: 0, firstAt: null, lastAt: null, entries: [] });
});

test("v2.12 formatCapabilityTimeline：空时间线提示先采样；非空含变化文本", () => {
  assert.match(formatCapabilityTimeline(capabilityTimeline([])), /尚无快照/);
  const tl = capabilityTimeline([snap("2026-12-31T00:00:00.000Z", { a: "on" }), snap("2026-12-31T01:00:00.000Z", { a: "degraded" })]);
  const text = formatCapabilityTimeline(tl);
  assert.match(text, /^能力快照时间线 · 2 条（2026-12-31T00:00:00\.000Z → 2026-12-31T01:00:00\.000Z）/);
  assert.match(text, /2026-12-31T01:00:00\.000Z · on 0\/1 · off 0 · degraded 1 · unknown 0 · 变化 a\(on→degraded\)/);
});

test("v2.12 落盘→读回→时间线→CLI capabilities --history --text", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v212-"));
  try {
    appendCapabilitySnapshot(home, fakeMap({ a: "on", b: "on" }));
    assert.equal(appendCapabilitySnapshot(home, fakeMap({ a: "degraded", b: "on" })).appended, true);
    const rows = readCapabilitySnapshots(home);
    assert.equal(rows.length, 2);
    const tl = capabilityTimeline(rows);
    assert.deepEqual(tl.entries[1].changed, [{ id: "a", from: "on", to: "degraded" }]);
    const env = { ...process.env, DSH_HOME: home, DSH_BASE: "" };
    const t = spawnSync(process.execPath, [path.join(repo, "bin", "community.js"), "capabilities", "--history", "--text"], { env, encoding: "utf8", timeout: 30000 });
    assert.equal(t.status, 0, t.stderr);
    assert.match(t.stdout, /能力快照时间线 · 2 条/);
    assert.match(t.stdout, /a\(on→degraded\)/);
    // 文本摘要里显示 evolve scan 的快照结果
    assert.match(formatScanResult({ source: "evidence-scan", suggestions: 0, created: 0, reopened: 0, existing: 0, resolved: 0, items: [], snapshot: { appended: true, reason: "ok" } }), /能力快照：已追加（ok）/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
