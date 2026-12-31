// v2.10.0 — 证据驱动待办适配器：evidenceToSuggestions / scanEvidenceToBacklog。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evidenceToSuggestions, scanEvidenceToBacklog, formatScanResult } from "../lib/evidence-adapter.js";
import { readBacklog, completeBacklogItem, evolutionStatus } from "../lib/evolution.js";

const badEvidence = () => ({
  hostVersion: "0.9.9-test",
  compat: { qualified: false, level: "unverified", host_version: "0.9.9-test", message: "host not verified" },
  drift: { drifted: [{ id: 12, name: "SANDBOX" }], missing: [], chained: [] },
  selfcheck: { layers: [
    { title: "沙箱 confine 直通", kind: "host", state: "broken", note: "锚点未命中", broken: [{ id: 15, status: "drifted" }] },
    { title: "运行时提示词注入", kind: "runtime", state: "ok" },
    { title: "待应用层", kind: "host", state: "pending", pending: [1] },
  ] },
  capabilityMap: { capabilities: [
    { id: "refusal-retry", title: "拒绝重试", status: "degraded", detail: "runtime-guard 未挂载" },
    { id: "boost", title: "尾部强化段", status: "on", detail: "ok" },
  ] },
});

test("v2.10 证据翻译：降级/漂移/broken/未 qualified → 建议项，pending 与 on 不生成", () => {
  const sug = evidenceToSuggestions(badEvidence());
  const ids = sug.map((s) => s.id);
  assert.ok(ids.includes("cap-degraded-refusal-retry"));
  assert.ok(ids.includes("host-drift-0.9.9-test"));
  assert.ok(ids.some((id) => id.startsWith("selfcheck-broken-host-")));
  assert.ok(ids.includes("compat-0.9.9-test"));
  assert.equal(sug.length, 4, "pending 层与 on 能力不生成待办");
  const drift = sug.find((s) => s.id === "host-drift-0.9.9-test");
  assert.equal(drift.impact, 5); assert.equal(drift.effort, 3);
  assert.match(drift.why, /#12 SANDBOX/);
  const broken = sug.find((s) => s.id.startsWith("selfcheck-broken-host-"));
  assert.equal(broken.title, "自检 broken：沙箱 confine 直通");
  // 同输入确定性（id 稳定）
  assert.deepEqual(evidenceToSuggestions(badEvidence()).map((s) => s.id), ids);
});

test("v2.10 扫描合并：新增→幂等→重开→自动收口，手动种子不受影响", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v210-"));
  try {
    const ev = badEvidence();
    const s1 = scanEvidenceToBacklog(home, ev, { now: "2026-12-31T00:00:00.000Z" });
    assert.equal(s1.created, 4); assert.equal(s1.reopened, 0); assert.equal(s1.resolved, 0);
    let doc = readBacklog(home).doc;
    assert.equal(doc.items.filter((i) => i.source === "evidence-scan" && i.status === "open").length, 4);
    const seedsOpen = doc.items.filter((i) => !i.source && i.status === "open").length;
    assert.ok(seedsOpen > 0, "种子账本仍在");
    // 幂等：再次扫描不新增，只记 occurrences/lastSeenAt
    const s2 = scanEvidenceToBacklog(home, ev, { now: "2026-12-31T01:00:00.000Z" });
    assert.equal(s2.created, 0); assert.equal(s2.existing, 4); assert.equal(s2.reopened, 0);
    doc = readBacklog(home).doc;
    const capItem = doc.items.find((i) => i.id === "cap-degraded-refusal-retry");
    assert.equal(capItem.occurrences, 2, "首次 new(1)+第二次 existing(+1) = 2");
    // 人工结项后异常仍在 → 重开
    completeBacklogItem(home, "cap-degraded-refusal-retry", 99);
    const s3 = scanEvidenceToBacklog(home, ev, { now: "2026-12-31T02:00:00.000Z" });
    assert.equal(s3.reopened, 1); assert.equal(s3.created, 0);
    const reopened = readBacklog(home).doc.items.find((i) => i.id === "cap-degraded-refusal-retry");
    assert.equal(reopened.status, "open"); assert.equal(reopened.reopenCount, 1); assert.equal(reopened.round, null);
    // 异常消失 → 自动 open 项 resolved；手动种子保持 open
    const s4 = scanEvidenceToBacklog(home, { hostVersion: "0.9.9-test", compat: { qualified: true }, drift: {}, capabilityMap: { capabilities: [] } }, { now: "2026-12-31T03:00:00.000Z" });
    assert.equal(s4.suggestions, 0); assert.equal(s4.resolved, 4);
    doc = readBacklog(home).doc;
    assert.equal(doc.items.filter((i) => i.source === "evidence-scan" && i.status === "resolved").length, 4);
    assert.equal(doc.items.filter((i) => !i.source && i.status === "open").length, seedsOpen, "手动种子不被自动收口");
    const st = evolutionStatus(home);
    assert.equal(st.error, null);
    assert.match(formatScanResult(s2), /证据扫描（evidence-scan）/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("v2.10 dry-run 不写盘；无 home 干跑不抛", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v210-"));
  try {
    const s = scanEvidenceToBacklog(home, badEvidence(), { dryRun: true });
    assert.equal(s.dryRun, true); assert.equal(s.created, 4); assert.equal(s.path, null);
    assert.equal(readBacklog(home).present, false, "dry-run 不应落盘");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
