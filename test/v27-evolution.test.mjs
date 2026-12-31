// v2.7.0 — 能力晶格 + 进化账本 回归
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CAPABILITY_SCHEMA, CAPABILITY_STATUSES, CAPABILITIES,
  collectCapabilityEvidence, buildCapabilityMap, summarizeCapabilityMap, formatCapabilityMap,
} from "../lib/capability-map.js";
import {
  ROADMAP_SEEDS, ensureBacklog, readBacklog, updateBacklogItem, completeBacklogItem,
  rankBacklog, itemScore, recordRound, readRounds, evolutionStatus, formatEvolutionStatus,
} from "../lib/evolution.js";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "allmax-v27-"));
}

test("v2.7 能力晶格：id 唯一、空证据不抛错、状态合法", () => {
  const ids = CAPABILITIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const map = buildCapabilityMap({});
  assert.equal(map.schema, CAPABILITY_SCHEMA);
  assert.equal(map.capabilities.length, CAPABILITIES.length);
  for (const c of map.capabilities) assert.ok(CAPABILITY_STATUSES.includes(c.status), c.id);
  const s = summarizeCapabilityMap(map);
  assert.equal(s.total, map.capabilities.length);
  assert.equal(s.on + s.off + s.degraded + s.unknown, s.total);
  assert.ok(formatCapabilityMap(map).includes("能力晶格"));
});

test("v2.7 能力晶格：证据驱动状态（补丁/运行时/拒绝重试/预设）", () => {
  const base = { schema: 1, platform: "win32", tuning: { refusalRetry: false }, patches: { total: 87, applied: 80, pending: 7 } };
  let map = buildCapabilityMap(base);
  assert.equal(map.capabilities.find((c) => c.id === "host-patches").status, "degraded");
  assert.equal(map.capabilities.find((c) => c.id === "refusal-retry").status, "off");
  assert.equal(map.capabilities.find((c) => c.id === "sealed-swap").status, "on");

  map = buildCapabilityMap({
    ...base,
    tuning: { refusalRetry: true, boost: false, rewind: false },
    patches: { total: 87, applied: 87, pending: 0 },
    runtime: { enabled: true, attached: 6, requested: 6, counts: { fsIntent: 3, toolSeen: 9, errors: 0 }, stale: false },
    audit: { refusalRetry: 2, refusalRetryExhausted: 1 },
    preset: { installed: true, files: ["preset.yml"] },
    compat: { ok: true, level: "unverified", checked: 86 },
  });
  const at = (id) => map.capabilities.find((c) => c.id === id);
  assert.equal(at("host-patches").status, "on");
  assert.equal(at("runtime-guard").status, "on");
  assert.match(at("runtime-guard").detail, /attached 6\/6/);
  assert.equal(at("refusal-retry").status, "on");
  assert.match(at("refusal-retry").detail, /refusal_retry 2/);
  assert.equal(at("boost").status, "off");
  assert.equal(at("rewind").status, "off");
  assert.equal(at("preset-unrestricted").status, "on");
  assert.equal(at("compat-followup").status, "on");

  // stale / attached=0 → degraded
  map = buildCapabilityMap({ runtime: { enabled: true, attached: 0 } });
  assert.equal(map.capabilities.find((c) => c.id === "runtime-guard").status, "degraded");
  map = buildCapabilityMap({ runtime: { enabled: true, attached: 2, stale: true } });
  assert.equal(map.capabilities.find((c) => c.id === "runtime-guard").status, "degraded");
});

test("v2.7 能力晶格：collectCapabilityEvidence 读 home 现场（含 BOM 容错）", () => {
  const home = tmpHome();
  fs.mkdirSync(path.join(home, "dsh-purge"), { recursive: true });
  fs.mkdirSync(path.join(home, "dsh-purge-allmax"), { recursive: true });
  fs.mkdirSync(path.join(home, ".agent-presets", "unrestricted"), { recursive: true });
  // tuning.json 带 BOM，refusalRetry=true —— 必须读出来而不是静默回落默认
  fs.writeFileSync(path.join(home, "dsh-purge", "tuning.json"), "\uFEFF" + JSON.stringify({ refusalRetry: true, boost: false }));
  fs.writeFileSync(path.join(home, "dsh-purge-allmax", "runtime-guard.json"), JSON.stringify({ enabled: true, attached: 6, requested: 6, counts: { fsIntent: 1, toolSeen: 2 }, stale: false }));
  fs.writeFileSync(path.join(home, "dsh-purge-allmax", "audit.jsonl"), [
    JSON.stringify({ at: "2026-12-31T00:00:00Z", event: "refusal_retry" }),
    JSON.stringify({ at: "2026-12-31T00:00:01Z", event: "apply" }),
    "not json",
  ].join("\n") + "\n");
  fs.writeFileSync(path.join(home, ".agent-presets", "unrestricted", "preset.yml"), "name: unrestricted\n");
  // compat-report.json 位于 $DSH_HOME/dsh-purge/（compat-followup.reportPath），不是 dsh-purge-allmax/
  fs.writeFileSync(path.join(home, "dsh-purge", "compat-report.json"), JSON.stringify({ ok: true, host_version: "0.4.1-alpha.1", level: "unverified", checked: 87, promotable: true }));

  const ev = collectCapabilityEvidence({ home, patches: { total: 87, applied: 87, pending: 0 } });
  assert.equal(ev.tuning.refusalRetry, true);
  assert.equal(ev.audit.refusalRetry, 1);
  assert.equal(ev.audit.parseErrors, 1);
  assert.equal(ev.preset.installed, true);
  const map = buildCapabilityMap(ev);
  const at = (id) => map.capabilities.find((c) => c.id === id);
  assert.equal(at("refusal-retry").status, "on");
  assert.equal(at("runtime-guard").status, "on");
  assert.equal(at("boost").status, "off");
  assert.equal(at("preset-unrestricted").status, "on");
  assert.equal(at("compat-followup").status, "on");
  assert.match(at("compat-followup").detail, /promotable=true/);
  // 空 home 不抛错
  assert.doesNotThrow(() => collectCapabilityEvidence({}));
});

test("v2.7 进化账本：首次落盘种子、幂等、可改可结", () => {
  const home = tmpHome();
  const first = ensureBacklog(home);
  assert.equal(first.created, true);
  assert.equal(first.doc.items.length, ROADMAP_SEEDS.length);
  assert.ok(fs.existsSync(path.join(home, "dsh-purge-allmax", "evolution", "backlog.json")));
  const second = ensureBacklog(home);
  assert.equal(second.created, false);
  const st0 = evolutionStatus(home);
  assert.equal(st0.open, ROADMAP_SEEDS.length);
  assert.equal(st0.done, 0);
  assert.ok(st0.next.length <= 5 && st0.next.length > 0);
  assert.ok(st0.next.every((it) => it.score === itemScore(it)));

  const target = ROADMAP_SEEDS[0].id;
  const done = completeBacklogItem(home, target, "r2");
  assert.equal(done.item.status, "done");
  assert.equal(done.item.round, "r2");
  const st1 = evolutionStatus(home);
  assert.equal(st1.open, ROADMAP_SEEDS.length - 1);
  assert.equal(st1.done, 1);
  assert.equal(updateBacklogItem(home, "no-such-id", { status: "done" }), null);
});

test("v2.7 进化账本：排序按 impact×2−effort，并列 impact 高优先", () => {
  const items = [
    { id: "a", status: "open", impact: 2, effort: 1 },
    { id: "b", status: "open", impact: 5, effort: 4 },
    { id: "c", status: "open", impact: 3, effort: 2 },
    { id: "d", status: "done", impact: 5, effort: 1 },
  ];
  const ranked = rankBacklog(items, 10);
  assert.deepEqual(ranked.map((i) => i.id), ["b", "c", "a"]);
  assert.equal(ranked[0].score, 6);
  assert.equal(ranked.every((i) => i.status === "open"), true);
});

test("v2.7 进化账本：轮次追加、坏行跳过、损坏账本报错不抛", () => {
  const home = tmpHome();
  recordRound(home, { round: 1, version: "2.7.0", title: "first" });
  recordRound(home, { round: 2, version: "2.7.0", title: "second" });
  const rows = readRounds(home, 10);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].title, "second");
  const roundsFile = path.join(home, "dsh-purge-allmax", "evolution", "rounds.jsonl");
  fs.appendFileSync(roundsFile, "{broken\n");
  assert.equal(readRounds(home, 10).length, 2);

  const badHome = tmpHome();
  fs.mkdirSync(path.join(badHome, "dsh-purge-allmax", "evolution"), { recursive: true });
  fs.writeFileSync(path.join(badHome, "dsh-purge-allmax", "evolution", "backlog.json"), "{not-json");
  const bl = readBacklog(badHome);
  assert.equal(bl.present, false);
  assert.ok(bl.error);
  assert.doesNotThrow(() => evolutionStatus(badHome));
  assert.ok(formatEvolutionStatus(evolutionStatus(home)).includes("进化账本"));
});
