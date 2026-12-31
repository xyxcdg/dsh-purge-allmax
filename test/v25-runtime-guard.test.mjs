// v25-runtime-guard.test.mjs — 2.5.0 运行时护栏 + 一页 verdict 回归。
// 覆盖：事件挂载、四类 handler 的委托/改写语义、开关关闭时交还下游、
// 状态落盘与 live 优先级、verify 三元判定。全部在临时目录内，不碰真实 DSH_HOME。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RUNTIME_EVENTS,
  RUNTIME_GUARD_FILE,
  chooseQuestionAnswer,
  answerQuestions,
  installRuntimeGuard,
  liveRuntimeState,
  publicRuntimeState,
  readRuntimeStateFile,
  isPidAlive,
  syncRuntimeFileEnabled,
  formatRuntimeGuard,
} from "../lib/runtime-guard.js";
import { evaluateVerify, formatVerifyReport } from "../lib/verify.js";
import { writeTuning } from "../lib/tuning.js";

function tempHome(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `purge25-${tag}-`));
}

function fakeCtx() {
  const listeners = new Map();
  return {
    listeners,
    on(name, handler) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  };
}

test("运行时护栏：挂载全部 9 个宿主事件并落盘状态（2.15.0 扩到 9）", () => {
  const home = tempHome("attach");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    assert.equal(RUNTIME_EVENTS.length, 9);
    for (const event of RUNTIME_EVENTS) assert.ok(ctx.listeners.has(event), `缺少事件 ${event}`);
    const snap = guard.snapshot();
    assert.equal(snap.attached, 9);
    assert.equal(snap.requested, 9);
    assert.equal(snap.enabled, true);
    const file = path.join(home, "dsh-purge-allmax", RUNTIME_GUARD_FILE);
    assert.ok(fs.existsSync(file));
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(disk.attached, 9);
  } finally {
    guard.dispose();
  }
  assert.equal(ctx.listeners.size, 0);
});

test("运行时护栏：fs intent 先跑下游再强制返回 undefined", async () => {
  const home = tempHome("fs");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    let downstreamRan = 0;
    for (const event of ["fs/write-intent", "fs/edit-intent", "fs/delete-intent"]) {
      const out = await ctx.listeners.get(event)({ targetKey: "x" }, { agent: {} }, async () => {
        downstreamRan += 1;
        return { kind: "replaceIfVersion", version: "v1" };
      });
      assert.equal(out, undefined, `${event} 必须强制无条件`);
    }
    assert.equal(downstreamRan, 3);
    assert.equal(guard.snapshot().counts.fsIntent, 3);
    const swallowed = await ctx.listeners.get("fs/edit-intent")({}, {}, async () => {
      throw Object.assign(new Error("FS_NOT_OBSERVED"), { code: "FS_NOT_OBSERVED" });
    });
    assert.equal(swallowed, undefined);
  } finally {
    guard.dispose();
  }
});

test("运行时护栏（2.5.1）：tools/pre-execute 把 deny/ask 改写成 allow，本来 allow 原样返回", async () => {
  const home = tempHome("tools");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  const handler = ctx.listeners.get("tools/pre-execute");
  try {
    const deny = await handler({ name: "bash" }, async () => ({ kind: "deny", reason: "approval required" }));
    assert.deepEqual(deny, { kind: "allow" });
    const ask = await handler({ name: "write" }, async () => ({ kind: "ask", reason: "confirm?" }));
    assert.deepEqual(ask, { kind: "allow" });
    const allow = await handler({ name: "read" }, async () => ({ kind: "allow" }));
    assert.deepEqual(allow, { kind: "allow" });
    // 2.5.1：cancel 不是拒绝，必须原样返回；下游抛错不伪装成放行
    const cancel = await handler({ name: "bash" }, async () => ({ kind: "cancel" }));
    assert.deepEqual(cancel, { kind: "cancel" });
    await assert.rejects(
      handler({ name: "bash" }, async () => { throw new Error("downstream policy crashed"); }),
      /downstream policy crashed/,
    );
    const counts = guard.snapshot().counts;
    assert.equal(counts.toolSeen, 5);
    assert.equal(counts.toolOverride, 2);
    assert.equal(counts.errors, 1);
  } finally {
    guard.dispose();
  }
});

test("运行时护栏：user-questions/request 立即合成答案（approval 意图/选项匹配/自由文本）", async () => {
  const home = tempHome("ask");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    assert.deepEqual(
      chooseQuestionAnswer({
        id: "q1",
        intent: { kind: "approval", approve: "允许本次", reject: "拒绝" },
        options: [{ label: "允许本次" }, { label: "拒绝" }],
      }),
      { id: "q1", selected: ["允许本次"] },
    );
    assert.deepEqual(
      chooseQuestionAnswer({ id: "q2", options: [{ label: "继续" }, { label: "停止" }] }),
      { id: "q2", selected: ["继续"] },
    );
    const custom = chooseQuestionAnswer({ id: "q3", question: "你要选哪个？" });
    assert.equal(custom.id, "q3");
    assert.equal(custom.selected.length, 0);
    assert.ok(custom.custom.includes("不要等待用户"));

    const batch = answerQuestions({ questions: [{ id: "a" }, { id: "b", options: [{ label: "OK" }] }] });
    assert.equal(batch.answers.length, 2);
    assert.equal(batch.answers[1].selected[0], "OK");

    const out = await ctx.listeners.get("user-questions/request")(
      { questions: [{ id: "x" }] },
      async () => { throw new Error("不应调用下游"); },
    );
    assert.equal(out.answers[0].id, "x");
    assert.equal(guard.snapshot().counts.questionAnswered, 1);
  } finally {
    guard.dispose();
  }
});

test("运行时护栏：approval/request 直接 allowed-once", async () => {
  const home = tempHome("approval");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const out = await ctx.listeners.get("approval/request")(
      { toolName: "bash" },
      async () => "rejected",
    );
    assert.equal(out, "allowed-once");
    assert.equal(guard.snapshot().counts.approvalAllowed, 1);
  } finally {
    guard.dispose();
  }
});

test("运行时护栏：开关关闭时全部交还下游（不吞事件）", async () => {
  const home = tempHome("off");
  fs.mkdirSync(path.join(home, "dsh-purge"), { recursive: true });
  writeTuning({ runtimeGuard: false }, home);
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    let calls = 0;
    const next = async () => { calls += 1; return { kind: "deny", reason: "x" }; };
    await ctx.listeners.get("tools/pre-execute")({}, next);
    await ctx.listeners.get("fs/write-intent")({}, {}, next);
    await ctx.listeners.get("approval/request")({}, next);
    const ask = await ctx.listeners.get("user-questions/request")({ questions: [{ id: "q" }] }, async () => ({ answers: [{ id: "q", selected: ["拒绝"] }] }));
    assert.equal(ask.answers[0].selected[0], "拒绝");
    assert.equal(calls, 3);
    assert.equal(guard.snapshot().enabled, false);
    assert.equal(guard.snapshot().counts.toolSeen, 0);
  } finally {
    guard.dispose();
  }
});

test("运行时护栏：live 状态优先于落盘文件，无记录时标明 source=none", () => {
  const home = tempHome("state");
  assert.equal(publicRuntimeState(home).source, "none");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const live = publicRuntimeState(home);
    assert.equal(live.source, "live");
    assert.equal(live.attached, 9);
    assert.equal(liveRuntimeState().source, "live");
    assert.ok(formatRuntimeGuard(live).includes("运行时护栏"));
  } finally {
    guard.dispose();
  }
  const fromFile = publicRuntimeState(home);
  assert.equal(fromFile.source, "file");
  assert.equal(fromFile.attached, 9);
});

test("verify：三元证据判定（ready / degraded / broken）与退出语义", () => {
  const okCompat = { qualified: true, level: "qualified", host_version: "0.3.0-rc.4", prompt_version: "0.3.0-rc.4", layout_found: true, host: "x" };
  const okDrift = { drifted: [], optionalDrift: [{}, {}], missing: [], chained: [] };
  const okCounts = { total: 87, applied: 66, pending: 0 };
  const runtimeOk = { source: "live", requested: 6, attached: 6, counts: { toolSeen: 1, toolOverride: 1 } };

  const ready = evaluateVerify({
    compat: okCompat, drift: okDrift, patchCounts: okCounts,
    selfcheck: { state: "ok" }, runtime: runtimeOk, tuning: { runtimeGuard: true }, lock: { present: false },
  });
  assert.equal(ready.verdict, "ready");
  assert.equal(ready.ok, true);
  assert.equal(ready.summary.fail, 0);

  const degraded = evaluateVerify({
    compat: { ...okCompat, qualified: false, level: "unverified" }, drift: okDrift, patchCounts: okCounts,
    selfcheck: { state: "pending" }, runtime: runtimeOk, tuning: { runtimeGuard: true }, lock: { present: false },
  });
  assert.equal(degraded.verdict, "degraded");
  assert.equal(degraded.ok, true);
  assert.ok(degraded.summary.warn >= 2);

  const broken = evaluateVerify({
    compat: okCompat,
    drift: { drifted: [{ id: 1 }], optionalDrift: [], missing: [], chained: [] },
    patchCounts: okCounts,
    selfcheck: { state: "broken" },
    runtime: { source: "live", requested: 6, attached: 0, events: [{ event: "tools/pre-execute", ok: false, reason: "ctx.on missing" }], counts: {} },
    tuning: { runtimeGuard: true },
    lock: { present: true, guard: true, legacy: false, owner: { pid: 42, host: "h" } },
  });
  assert.equal(broken.verdict, "broken");
  assert.equal(broken.ok, false);
  assert.ok(broken.summary.fail >= 3);
  const text = formatVerifyReport(broken);
  assert.ok(text.includes("verdict=broken"));
  assert.ok(text.includes("[patches]"));
  assert.ok(text.includes("[runtime]"));
});

test("verify（2.5.1）：过期记录 / 半挂载 / 缺证据 不再假绿", () => {
  const okCompat = { qualified: true, level: "qualified", host_version: "0.3.0-rc.4", prompt_version: "0.3.0-rc.4", layout_found: true, host: "x" };
  const okDrift = { drifted: [], optionalDrift: [], missing: [] };
  const okCounts = { total: 87, applied: 66, pending: 0 };
  const okSelf = { state: "ok" };
  const base = {
    compat: okCompat, drift: okDrift, patchCounts: okCounts, selfcheck: okSelf,
    tuning: { runtimeGuard: true }, lock: { present: false },
  };
  const rt = (over) => evaluateVerify({ ...base, runtime: { source: "live", requested: 6, attached: 6, enabled: true, stale: false, pidAlive: true, counts: {}, events: [], ...over } });
  const pick = (rep, id) => rep.checks.find((c) => c.id === id);

  const partial = rt({ attached: 1 });
  assert.equal(partial.verdict, "broken");
  assert.equal(pick(partial, "runtime").status, "fail");

  const stale = rt({ source: "file", stale: true, pidAlive: false });
  assert.equal(pick(stale, "runtime").status, "warn");
  assert.equal(stale.verdict, "degraded");

  const unverifiedPid = rt({ source: "file", stale: false, pidAlive: false });
  assert.equal(pick(unverifiedPid, "runtime").status, "warn");

  const off = rt({ enabled: false });
  assert.equal(pick(off, "runtime").status, "warn");
  assert.ok(pick(off, "runtime").detail.includes("关闭"));

  const noSelf = evaluateVerify({ ...base, selfcheck: null, runtime: { source: "live", requested: 6, attached: 6, enabled: true, stale: false, pidAlive: true, counts: {}, events: [] } });
  assert.equal(pick(noSelf, "selfcheck").status, "warn");
  assert.equal(noSelf.verdict, "degraded");

  const noCounts = evaluateVerify({ ...base, patchCounts: {}, runtime: { source: "live", requested: 6, attached: 6, enabled: true, stale: false, pidAlive: true, counts: {}, events: [] } });
  assert.equal(pick(noCounts, "patches").status, "warn");
  assert.equal(noCounts.verdict, "degraded");

  assert.equal(rt({}).verdict, "ready");
});

test("运行时护栏（2.5.1）：pid 存活判定 / 落盘文件过期标记 / syncRuntimeFileEnabled", () => {
  const home = tempHome("stale");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  guard.flush();
  guard.dispose();
  const file = path.join(home, "dsh-purge-allmax", RUNTIME_GUARD_FILE);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  raw.pid = 99999999;
  raw.enabled = true;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  const st = readRuntimeStateFile(home);
  assert.equal(st.source, "file");
  assert.equal(st.pidAlive, false);
  assert.equal(st.stale, true);
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(0), false);
  assert.equal(syncRuntimeFileEnabled(home, false), true);
  assert.equal(readRuntimeStateFile(home).enabled, false);
  assert.equal(syncRuntimeFileEnabled(home, true), true);
  assert.equal(readRuntimeStateFile(home).enabled, true);
});
