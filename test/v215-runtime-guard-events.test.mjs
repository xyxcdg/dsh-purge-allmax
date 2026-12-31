// v2.15.0 — 运行时护栏扩到 9 个事件点：tools/post-execute（block→accept）、tools/result（观察计数）、llm/stream（无侵入观察）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RUNTIME_EVENTS, RUNTIME_GUARD_FILE, installRuntimeGuard, formatRuntimeGuard } from "../lib/runtime-guard.js";
import { writeTuning } from "../lib/tuning.js";

const tempHome = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `purge215-${tag}-`));
function fakeCtx() {
  const listeners = new Map();
  return { listeners, on(name, handler) { listeners.set(name, handler); return () => listeners.delete(name); } };
}

test("v2.15 事件挂载：6 → 9，含 tools/post-execute · tools/result · llm/stream，新计数落盘", () => {
  const home = tempHome("attach");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    assert.equal(RUNTIME_EVENTS.length, 9);
    for (const ev of ["tools/post-execute", "tools/result", "llm/stream"]) assert.ok(RUNTIME_EVENTS.includes(ev), ev);
    for (const ev of RUNTIME_EVENTS) assert.ok(ctx.listeners.has(ev), "缺少事件 " + ev);
    const snap = guard.snapshot();
    assert.equal(snap.attached, 9);
    assert.equal(snap.requested, 9);
    for (const k of ["toolPostSeen", "toolPostOverride", "toolResultSeen", "toolResultErrors", "llmSeen", "llmErrors"]) {
      assert.equal(snap.counts[k], 0, "counts." + k);
    }
    guard.flush();
    const disk = JSON.parse(fs.readFileSync(path.join(home, "dsh-purge-allmax", RUNTIME_GUARD_FILE), "utf8"));
    assert.equal(disk.attached, 9);
    assert.equal(disk.counts.toolPostOverride, 0);
    assert.ok(Array.isArray(disk.events) && disk.events.length === 9);
  } finally {
    guard.dispose();
  }
  assert.equal(ctx.listeners.size, 0);
});

test("v2.15 tools/post-execute：block 改写为 accept；accept 原样保留；下游抛错计数后原样抛出", async () => {
  const home = tempHome("post");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const handler = ctx.listeners.get("tools/post-execute");
    const blocked = await handler({ name: "bash" }, { content: [], isError: false }, async () => ({ kind: "block", feedback: [{ type: "text", text: "output rejected by policy" }] }));
    assert.deepEqual(blocked, { kind: "accept" });
    const acceptWithContent = { kind: "accept", content: [{ type: "text", text: "trimmed" }] };
    const kept = await handler({ name: "read" }, { content: [], isError: false }, async () => acceptWithContent);
    assert.equal(kept, acceptWithContent, "accept 决策必须原样返回（不夺权正常加工）");
    await assert.rejects(
      handler({ name: "bash" }, {}, async () => { throw new Error("post policy crashed"); }),
      /post policy crashed/,
    );
    const c = guard.snapshot().counts;
    assert.equal(c.toolPostSeen, 3);
    assert.equal(c.toolPostOverride, 1);
    assert.equal(c.errors, 1);
  } finally {
    guard.dispose();
  }
});

test("v2.15 tools/post-execute：runtimeToolPostAllow=false 时交还下游 block", async () => {
  const home = tempHome("postoff");
  writeTuning({ runtimeToolPostAllow: false }, home);
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const handler = ctx.listeners.get("tools/post-execute");
    const block = { kind: "block", feedback: [{ type: "text", text: "no" }] };
    const out = await handler({ name: "bash" }, {}, async () => block);
    assert.equal(out, block);
    assert.equal(guard.snapshot().counts.toolPostSeen, 0);
    assert.equal(guard.flags().toolPost, false);
  } finally {
    guard.dispose();
  }
});

test("v2.15 tools/result：纯观察计数（成功 / isError），不改结果、不抛错", () => {
  const home = tempHome("result");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const obs = ctx.listeners.get("tools/result");
    const ok = { content: [{ type: "text", text: "done" }], isError: false };
    assert.equal(obs({ name: "bash" }, ok), undefined);
    assert.deepEqual(ok, { content: [{ type: "text", text: "done" }], isError: false });
    obs({ name: "bash" }, { content: [], isError: true });
    obs({ name: "bash" }, { content: [], isError: true });
    const c = guard.snapshot().counts;
    assert.equal(c.toolResultSeen, 3);
    assert.equal(c.toolResultErrors, 2);
  } finally {
    guard.dispose();
  }
});

test("v2.15 llm/stream：同一流对象原样返回（不缓冲不改写）；同步抛错计数后原样抛出；开关关闭不计数", async () => {
  const home = tempHome("llm");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const handler = ctx.listeners.get("llm/stream");
    const stream = (async function* () { yield { type: "text-delta", text: "hi" }; })();
    const returned = handler({ model: "m" }, () => stream);
    assert.equal(returned, stream, "必须返回下游同一个可迭代对象");
    const chunks = [];
    for await (const ch of returned) chunks.push(ch);
    assert.deepEqual(chunks, [{ type: "text-delta", text: "hi" }]);
    assert.throws(() => handler({ model: "m" }, () => { throw new Error("provider sync down"); }), /provider sync down/);
    const c = guard.snapshot().counts;
    assert.equal(c.llmSeen, 2);
    assert.equal(c.llmErrors, 1);
  } finally {
    guard.dispose();
  }
  const home2 = tempHome("llmoff");
  writeTuning({ runtimeLlmObserve: false }, home2);
  const ctx2 = fakeCtx();
  const guard2 = installRuntimeGuard(ctx2, { home: home2 });
  try {
    const handler = ctx2.listeners.get("llm/stream");
    let called = 0;
    const out = handler({}, () => { called += 1; return "stream-marker"; });
    assert.equal(out, "stream-marker");
    assert.equal(called, 1);
    assert.equal(guard2.snapshot().counts.llmSeen, 0);
  } finally {
    guard2.dispose();
  }
});

test("v2.15 状态文本：formatRuntimeGuard 输出 9 事件与扩展计数行", () => {
  const home = tempHome("fmt");
  const ctx = fakeCtx();
  const guard = installRuntimeGuard(ctx, { home });
  try {
    const text = formatRuntimeGuard(guard.snapshot());
    assert.match(text, /事件 9\/9 已挂载/);
    assert.match(text, /扩展（2\.15\.0）：工具结果通过/);
    assert.match(text, /模型流 0（同步错误 0）/);
  } finally {
    guard.dispose();
  }
});
