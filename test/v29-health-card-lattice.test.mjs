// v2.9.0 — health-card 汇总能力晶格计数/需关注项/趋势 + 能力快照时间序列。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendCapabilitySnapshot,
  readCapabilitySnapshots,
  diffCapabilitySnapshots,
  capabilityTrendFromHistory,
} from "../lib/capability-map.js";
import { buildHealthCard, formatHealthCard } from "../lib/health-card.js";

function fakeMap(statuses) {
  const capabilities = Object.entries(statuses).map(([id, status]) => ({ id, status }));
  const counts = { total: capabilities.length, on: 0, off: 0, degraded: 0, unknown: 0 };
  for (const c of capabilities) counts[c.status] += 1;
  return { counts, capabilities };
}

test("v2.9 能力快照：追加、幂等、变化对比与趋势", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v29-"));
  try {
    const m1 = fakeMap({ a: "on", b: "on" });
    const r1 = appendCapabilitySnapshot(home, m1);
    assert.equal(r1.appended, true);
    assert.equal(r1.previous, null);
    assert.equal(r1.snapshot.on, 2);
    assert.equal(readCapabilitySnapshots(home).length, 1);
    // 相同状态不重复落盘
    const r2 = appendCapabilitySnapshot(home, m1);
    assert.equal(r2.appended, false);
    assert.equal(r2.reason, "unchanged");
    assert.equal(readCapabilitySnapshots(home).length, 1);
    // 状态变化：未追加前读趋势能看到变化；追加后落第 2 条快照
    const m2 = fakeMap({ a: "degraded", b: "on" });
    const trend = capabilityTrendFromHistory(home, m2);
    assert.deepEqual(trend.changed, [{ id: "a", from: "on", to: "degraded" }]);
    const r3 = appendCapabilitySnapshot(home, m2);
    assert.equal(r3.appended, true);
    assert.equal(r3.previous.on, 2);
    assert.equal(readCapabilitySnapshots(home).length, 2);
    assert.equal(trend.deltas.on, -1);
    assert.equal(trend.deltas.degraded, 1);
    assert.equal(diffCapabilitySnapshots(null, r3.snapshot), null);
    // 无 home 不写盘也不抛
    const r0 = appendCapabilitySnapshot("", m1);
    assert.equal(r0.appended, false);
    assert.equal(r0.reason, "no_home");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("v2.9 体检卡：无能力数据时 capability=null 且文本不出现能力行", () => {
  const card = buildHealthCard({ version: "test", compat: { qualified: true, level: "qualified", host_version: "x" } });
  assert.equal(card.capability, null);
  assert.doesNotMatch(formatHealthCard(card), /能力晶格：/);
});

test("v2.9 体检卡：能力计数 + 需关注项 + 趋势 + degraded 提醒", () => {
  const m2 = fakeMap({ a: "degraded", b: "on" });
  const trend = { from: "2026-12-31T00:00:00.000Z", to: "2026-12-31T01:00:00.000Z", changed: [{ id: "a", from: "on", to: "degraded" }], deltas: { on: -1, off: 0, degraded: 1, unknown: 0 } };
  const card = buildHealthCard({ version: "test", compat: { qualified: true, level: "qualified", host_version: "x" }, capability: m2, capabilityTrend: trend });
  assert.equal(card.capability.total, 2);
  assert.equal(card.capability.on, 1);
  assert.equal(card.capability.degraded, 1);
  assert.deepEqual(card.capability.attention, [{ id: "a", status: "degraded" }]);
  assert.ok(card.advisories.some((x) => x.includes("能力晶格 degraded 1 项：a")));
  const text = formatHealthCard(card);
  assert.match(text, /能力晶格：2 项 · on 1 · off 0 · degraded 1 · unknown 0 · 需关注 a\(degraded\)/);
  assert.match(text, /趋势：较 2026-12-31T00:00:00\.000Z 变化 a\(on→degraded\)/);
});
