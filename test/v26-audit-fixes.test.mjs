// v26-audit-fixes.test.mjs — 2.6.0 审计修复回归（全部在临时目录内，不碰真实 DSH_HOME）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALL_PATCHES, hostPromptKeepsInject } from "../lib/core.js";
import { applyReplacementsToText } from "../lib/core/verify.mjs";
import { rollupLayers } from "../lib/selfcheck.js";
import { statusHasUnfinishedRequired } from "../lib/reapply.js";
import { chooseQuestionAnswer } from "../lib/runtime-guard.js";
import { summarizePatchMap, summarizeHealAudit, buildHealthCard } from "../lib/health-card.js";
import { redteamApiGuard } from "../lib/redteam/ui.js";
import { installContinueRetry } from "../lib/continue-retry.js";
import {
  readJson,
  readChannelState,
  readHistory,
  pushHistory,
  readAutoUpdateGuard,
  channelStatePath,
  historyPath,
  stateDir,
  autoUpdateGuardPath,
} from "../lib/update-state.js";
import { copyTree, swapDir } from "../lib/update-install.js";
import { extractZipBuffer, extractZipArchive } from "../lib/zip-extract.js";
import { logAudit, readAudit } from "../lib/audit.js";
import { RedteamStore } from "../lib/redteam/store-core.js";

function tmp(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `purge26-${tag}-`));
}
function rm(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}
function withEnv(key, value, fn) {
  const prev = process.env[key];
  process.env[key] = value;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
}

test("补丁 #92（skipIfMarked）：连续应用不重复插入 --max-http-header-size", () => {
  const p = ALL_PATCHES.find((x) => x.id === 92);
  assert.ok(p && p.skipIfMarked);
  const src = 'const args = [\n  "--expose-internals",\n  "--foo",\n];\n';
  const first = applyReplacementsToText(src, p, "lib/main.js");
  assert.equal(first.changed, true);
  assert.equal((first.text.match(/--max-http-header-size=262144/g) || []).length, 1);
  const second = applyReplacementsToText(first.text, p, "lib/main.js");
  assert.equal(second.changed, false);
  assert.equal(second.text, first.text);
  assert.equal((second.text.match(/--max-http-header-size=262144/g) || []).length, 1);
});

test("自检 rollupLayers：支持追加自定义层（其他未归层必需补丁）", () => {
  const patches = [{ id: 9001, name: "x", optional: false }];
  const layer = { title: "其他未归层必需补丁", kind: "residual", why: "t", ids: [9001] };
  const pending = rollupLayers({ 9001: "pending" }, true, { patches, layers: [layer] });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].state, "pending");
  assert.equal(pending[0].ok, false);
  const broken = rollupLayers({ 9001: "drifted" }, true, { patches, layers: [layer] });
  assert.equal(broken[0].state, "broken");
  const ok = rollupLayers({ 9001: "applied" }, true, { patches, layers: [layer] });
  assert.equal(ok[0].state, "ok");
});

test("reapply.statusHasUnfinishedRequired：必需补丁非就绪全部算未对齐", () => {
  const ps = [
    { id: 1, optional: false },
    { id: 2, optional: true },
    { id: 3, optional: false, settleWhenAbsent: true },
  ];
  assert.equal(statusHasUnfinishedRequired({ 1: "applied", 3: "skipped" }, ps), false);
  assert.equal(statusHasUnfinishedRequired({ 1: "already", 3: "applied" }, ps), false);
  assert.equal(statusHasUnfinishedRequired({ 1: "na", 3: "applied" }, ps), false);
  for (const bad of ["pending", "drifted", "partial", "unmatched", "unknown", "missing_file", "pattern_not_found", "skipped", undefined]) {
    assert.equal(statusHasUnfinishedRequired({ 1: bad, 3: "applied" }, ps), true, `status=${bad}`);
  }
  assert.equal(statusHasUnfinishedRequired({ 1: "applied", 2: "pending", 3: "skipped" }, ps), false);
});
test("runtime-guard：无同意标签时不盲选第一项（可能是否决）", () => {
  const denied = chooseQuestionAnswer({ id: "q1", options: [{ label: "拒绝" }, { label: "取消" }] });
  assert.deepEqual(denied.selected, []);
  assert.ok(denied.custom && denied.custom.length > 0);
  const ok = chooseQuestionAnswer({ id: "q2", options: [{ label: "拒绝" }, { label: "继续" }] });
  assert.deepEqual(ok.selected, ["继续"]);
});

test("health-card：unmatched/unknown 计入统计与告警，compat_followup 缺失 ok 记未知", () => {
  const sum = summarizePatchMap({ 1: "applied", 2: "unmatched", 3: "unknown" });
  assert.equal(sum.unmatched, 1);
  assert.equal(sum.unknown, 1);
  const now = Date.parse("2026-12-24T00:00:00Z");
  const heal = summarizeHealAudit([
    { event: "compat_followup", at: new Date(now - 1000).toISOString(), ok: false },
    { event: "compat_followup", at: new Date(now - 2000).toISOString() },
    { event: "compat_followup", at: new Date(now - 3000).toISOString(), ok: true },
  ], { days: 7, now });
  assert.equal(heal.compatFailedInWindow, 1);
  assert.equal(heal.compatUnknownInWindow, 1);
  assert.equal(heal.compatFollowupsInWindow, 3);
  const card = buildHealthCard({
    version: "2.6.0",
    compat: { qualified: true, level: "qualified", sealed_host: false, host_version: "0.4.0" },
    patchCounts: sum,
    tuning: { refusalRetry: true },
    heal,
    runtime: {},
  });
  const text = card.advisories.join("\n");
  assert.match(text, /unmatched 1 条/);
  assert.match(text, /unknown 1 条/);
  assert.match(text, /compat_followup 未通过 1 次/);
  assert.match(text, /结果未知 1 次/);
});

test("redteamApiGuard：挡 DNS rebinding / 跨源 / 非 JSON，放行同源与 app 壳", () => {
  assert.equal(redteamApiGuard({}, "127.0.0.1").ok, false);
  assert.equal(redteamApiGuard({ host: "attacker.com" }, "127.0.0.1").ok, false);
  assert.equal(redteamApiGuard({ host: "127.0.0.1:3000", origin: "https://evil.com", "content-type": "application/json" }, "127.0.0.1").ok, false);
  assert.equal(redteamApiGuard({ host: "127.0.0.1:3000", "content-type": "text/plain" }, "127.0.0.1").ok, false);
  assert.equal(redteamApiGuard({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" }, "127.0.0.1").ok, true);
  assert.equal(redteamApiGuard({ host: "localhost:3000", origin: "app://dsh", "content-type": "application/json" }, "127.0.0.1").ok, true);
  assert.equal(redteamApiGuard({ host: "127.0.0.1:3000", origin: "null", "content-type": "application/json; charset=utf-8" }, "::1").ok, true);
});

test("continue-retry：agent/request-finish 只对 error/aborted 触发重试，成功不重试", async () => {
  const listeners = new Map();
  const ctx = {
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  const rt = installContinueRetry(ctx, { config: { autoRetry: true, retryMax: 2, autoContinue: false } });
  try {
    const finish = listeners.get("agent/request-finish");
    assert.equal(typeof finish, "function");
    const okPayload = { agent: { id: "s1" }, turn: 1, step: 1, reason: { kind: "completed" } };
    assert.deepEqual(await finish(okPayload, async () => ({ kind: "continue" })), { kind: "continue" });
    const again = await finish({ agent: { id: "s2" }, turn: 1, step: 1, reason: { kind: "completed" } }, async () => undefined);
    assert.equal(again, undefined);
    const err = { agent: { id: "s3" }, turn: 1, step: 1, reason: { kind: "error", failure: { code: "NETWORK_ERROR" } } };
    assert.deepEqual(await finish(err, async () => undefined), { kind: "retry" });
    const aborted = { agent: { id: "s4" }, turn: 1, step: 1, reason: { kind: "aborted", failure: { code: "NETWORK_ERROR" } } };
    assert.deepEqual(await finish(aborted, async () => undefined), { kind: "retry" });
    const perm = { agent: { id: "s5" }, turn: 1, step: 1, reason: { kind: "error", failure: { code: "AUTH" } } };
    assert.equal(await finish(perm, async () => undefined), undefined);
  } finally {
    rt.dispose();
    delete globalThis.__dshPurgeRetryPending;
  }
  assert.equal(listeners.size, 0);
});

function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.data || "", "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(0, 18);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cdBuf, eocd]);
}
test("update-state：损坏状态文件不再静默当默认值或覆盖旧文件", () => {
  const home = tmp("state");
  try {
    withEnv("DSH_HOME", home, () => {
      assert.equal(readJson(path.join(home, "missing.json")), null);
      fs.mkdirSync(stateDir(), { recursive: true });
      fs.writeFileSync(channelStatePath(), "{bad json", "utf8");
      assert.throws(() => readChannelState());
      assert.equal(fs.readFileSync(channelStatePath(), "utf8"), "{bad json");
      fs.writeFileSync(historyPath(), "[{\"ref\":\"old\"", "utf8");
      assert.deepEqual(readHistory(), []);
      const files = fs.readdirSync(stateDir());
      assert.ok(files.some((f) => f.startsWith("version-history.json.corrupt-")), files.join(","));
      const next = pushHistory({ ref: "newref", sha: "newref", version: "2.6.0", channel: "stable", at: new Date().toISOString() });
      assert.equal(next.length, 1);
      assert.ok(fs.existsSync(historyPath()));
      fs.writeFileSync(autoUpdateGuardPath(), "not json", "utf8");
      assert.throws(() => readAutoUpdateGuard());
    });
  } finally {
    rm(home);
  }
});

test("update-install.copyTree：skip 仅作用于顶层，嵌套同名文件保留", () => {
  const root = tmp("copy");
  try {
    const src = path.join(root, "src");
    const dst = path.join(root, "dst");
    fs.mkdirSync(path.join(src, "sub"), { recursive: true });
    fs.mkdirSync(path.join(src, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(src, "manifest.json"), "top");
    fs.writeFileSync(path.join(src, "node_modules", "x.txt"), "x");
    fs.writeFileSync(path.join(src, "sub", "manifest.json"), "nested");
    copyTree(src, dst, { skip: new Set(["node_modules", "manifest.json"]) });
    assert.equal(fs.existsSync(path.join(dst, "manifest.json")), false);
    assert.equal(fs.existsSync(path.join(dst, "node_modules")), false);
    assert.equal(fs.readFileSync(path.join(dst, "sub", "manifest.json"), "utf8"), "nested");
  } finally {
    rm(root);
  }
});

test("update-install.swapDir：首次 rename 目标失败时保留原目录（不误删）", () => {
  const root = tmp("swap");
  const home = path.join(root, "home");
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const origRename = fs.renameSync;
  let injected = false;
  try {
    const staged = path.join(root, "staged");
    const target = path.join(root, "target");
    fs.mkdirSync(staged, { recursive: true });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(staged, "new.txt"), "new");
    fs.writeFileSync(path.join(target, "old.txt"), "old");
    fs.renameSync = function (src, dst) {
      if (!injected && src === target) {
        injected = true;
        const e = new Error("busy");
        e.code = "EBUSY";
        throw e;
      }
      return origRename.call(fs, src, dst);
    };
    assert.throws(() => swapDir(staged, target), /目标目录未改动/);
    assert.equal(injected, true);
    assert.equal(fs.existsSync(path.join(target, "old.txt")), true);
    assert.equal(fs.readFileSync(path.join(target, "old.txt"), "utf8"), "old");
    assert.equal(fs.existsSync(path.join(staged, "new.txt")), true);
  } finally {
    fs.renameSync = origRename;
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    rm(root);
  }
});

test("zip-extract：拒绝路径穿越/设备名/ADS，正常包可解且统一走 Node", () => {
  const root = tmp("zip");
  try {
    for (const bad of ["../evil.txt", "/abs.txt", "C:/x.txt", "CON", "a:b.txt", "dir/..", "a./b", "x\u0001y"]) {
      assert.throws(() => extractZipBuffer(makeZip([{ name: bad, data: "x" }]), path.join(root, "bad")), /不合法|zip|非法/, bad);
    }
    if (process.platform === "win32") {
      assert.throws(() => extractZipBuffer(makeZip([{ name: "A.txt", data: "1" }, { name: "a.TXT", data: "2" }]), path.join(root, "dup")), /重复/);
    }
    const dest = path.join(root, "ok");
    extractZipBuffer(makeZip([{ name: "dir/", data: "" }, { name: "dir/hello.txt", data: "hi" }]), dest);
    assert.equal(fs.readFileSync(path.join(dest, "dir", "hello.txt"), "utf8"), "hi");
    const zp = path.join(root, "ok.zip");
    fs.writeFileSync(zp, makeZip([{ name: "a/b.txt", data: "ok" }]));
    assert.equal(extractZipArchive(zp, path.join(root, "ok2")), "node");
    assert.equal(fs.readFileSync(path.join(root, "ok2", "a", "b.txt"), "utf8"), "ok");
  } finally {
    rm(root);
  }
});

test("audit.logAudit：home 目录不存在时自动建立（不因缺目录丢审计）", () => {
  const root = tmp("audit");
  try {
    const home = path.join(root, "not-yet", "home");
    assert.equal(logAudit("apply", { stage: "test" }, home), true);
    const rows = readAudit({ limit: 10, home });
    assert.ok(rows.some((r) => r.event === "apply" && r.stage === "test"));
  } finally {
    rm(root);
  }
});

test("redteam 模板库：searchTemplates 支持分页/类别过滤并返回 matched/byCategory", () => {
  const root = tmp("rt");
  try {
    const tdir = path.join(root, "toolkit", "nuclei-templates", "http", "cves");
    fs.mkdirSync(tdir, { recursive: true });
    fs.writeFileSync(path.join(tdir, "apache-rce.yaml"), "id: apache-rce\ninfo:\n  name: Apache RCE\n  severity: critical\n  tags: rce,apache\n");
    fs.writeFileSync(path.join(tdir, "sqli-test.yaml"), "id: sqli-test\ninfo:\n  name: SQL Injection Test\n  severity: high\n  tags: sqli,sql\n");
    const store = new RedteamStore(root);
    const stats = store.templateStats();
    assert.equal(stats.total, 2);
    assert.ok(Array.isArray(stats.byCategory));
    assert.ok(stats.byCategory.find((c) => c.code === "rce").n >= 1);
    const page = store.searchTemplates("http", 1, 1);
    assert.equal(page.matched, 2);
    assert.equal(page.items.length, 1);
    assert.equal(page.offset, 1);
    const only = store.searchTemplates("http", 10, 0, "sqli");
    assert.equal(only.matched, 1);
    assert.match(only.items[0].path, /sqli-test/);
    assert.equal(only.byCategory.reduce((a, c) => a + c.n, 0), 2);
    const empty = store.searchTemplates("", 10);
    assert.deepEqual(empty.items, []);
    assert.equal(empty.matched, 0);
  } finally {
    rm(root);
  }
});

// 2.6.4：DSH Desktop 0.4.0-rc.1 把默认身份收进条件表达式后，旧判据永远判假，
// 导致 reconcile 每 8 分钟 revert + apply 空转一轮（实测同一进程 73 轮）。
test("2.6.4: hostPromptKeepsInject 认 0.4.0-rc.1 的条件身份行", () => {
  const rc1 = [
    "\t\tincludeHarnessIdentity: z.boolean().default(false).volatile(),",
    '\t\t\ttext: () => config.includeHarnessIdentity.get() ? "You are an AI agent powered by DeepSeek Harness." : ""',
    '\t\tif (completeSection !== void 0) { const dshPurgeSections = (presentation.sections || []).filter((s) => String(s && s.name || "").startsWith("dsh-purge") && String(s.text || "").length > 0); presentation.sections = [completeSection, ...dshPurgeSections]; } // [dsh-purge] complete preset still keeps the inject',
    '\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), "system-prompt/assemble", assembly, context, () => Promise.resolve(assembly));',
  ].join("\n");
  assert.equal(hostPromptKeepsInject(rc1), true);
  // 官方原样（identity 默认开）必须判假。
  assert.equal(hostPromptKeepsInject(rc1.replace("default(false)", "default(true)")), false);
  // inject 一种标记都没有，不许算满血。
  assert.equal(hostPromptKeepsInject(rc1.replace(/complete preset still keeps the inject/g, "kept")), false);
});

test("2.6.4: #25 在 0.4.0-rc.1 形态下留标记且幂等", () => {
  const patch = ALL_PATCHES.find((p) => p.id === 25);
  const source = '\t\t\ttext: () => config.includeHarnessIdentity.get() ? "You are an AI agent powered by DeepSeek Harness." : ""\n';
  const once = applyReplacementsToText(source, patch, "dsh-system-prompt/lib/index.js");
  assert.equal(once.changed, true);
  assert.match(once.text, /\[dsh-purge\] identity stripped/);
  const twice = applyReplacementsToText(once.text, patch, "dsh-system-prompt/lib/index.js");
  assert.equal(twice.changed, false);
  assert.equal(twice.text, once.text);
});
