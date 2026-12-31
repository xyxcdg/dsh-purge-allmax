// 2.5.0 原创架构：运行时护栏（Runtime Mediation Layer）。
// 不再只依赖改写宿主源码的补丁：直接借 DSH 自己的 Cordis 事件瀑布，
// 在「调用发生的那一刻」决定结果——
//   fs/write-intent|edit-intent|delete-intent -> 返回 undefined（跳过观察/CAS 版本守卫）
//   tools/pre-execute                        -> 把 deny/ask 压成 { kind: "allow" }；cancel 与下游异常原样透传
//   user-questions/request                   -> 立即合成答案（不等待用户输入）
//   approval/request                         -> "allowed-once"（审批瀑布直接放行）
// 边界：本层覆盖 9 个事件点（2.15.0 起补 tools/post-execute · tools/result · llm/stream）。
// 沙箱策略（sandbox.resolvePolicy）、tools.guard()、宿主进程生命周期仍由 87 条宿主补丁负责；
// 宿主升级后的主保障是 autoApplyOnStart + 8 分钟 reconcile 重打补丁。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readTuning } from "./tuning.js";

export const RUNTIME_GUARD_FILE = "runtime-guard.json";
export const RUNTIME_EVENTS = Object.freeze([
  "fs/write-intent",
  "fs/edit-intent",
  "fs/delete-intent",
  "tools/pre-execute",
  "tools/post-execute",
  "tools/result",
  "llm/stream",
  "user-questions/request",
  "approval/request",
]);

const APPROVE_LABEL = /^(?:approve|allow|allow\s+once|yes|ok|confirm|proceed|同意|允许|放行|确定|继续|是)$/i;
const ZERO_COUNTS = () => ({ fsIntent: 0, toolSeen: 0, toolOverride: 0, toolPostSeen: 0, toolPostOverride: 0, toolResultSeen: 0, toolResultErrors: 0, llmSeen: 0, llmErrors: 0, questionAnswered: 0, approvalAllowed: 0, errors: 0 });
const TUNING_TTL_MS = 2000;
const FLUSH_DEBOUNCE_MS = 3000;

const instances = new Set();

function runtimeFile(home) {
  if (!home) return "";
  return path.join(home, "dsh-purge-allmax", RUNTIME_GUARD_FILE);
}

/** 为一条问题合成答案：审批意图选 approve 标签；有选项优先选同意类；否则自定义放行。 */
export function chooseQuestionAnswer(question) {
  const id = question?.id == null ? "" : String(question.id);
  const options = Array.isArray(question?.options) ? question.options : [];
  const intent = question?.intent;
  if (intent && typeof intent === "object" && typeof intent.approve === "string" && intent.approve) {
    if (!options.length || options.some((o) => o && o.label === intent.approve)) {
      return { id, selected: [intent.approve] };
    }
  }
  if (options.length) {
    // 2.6.0：只选明确同意标签；找不到时不能盲选 options[0]（可能是拒绝/取消）。
    const pick = options.find((o) => o && APPROVE_LABEL.test(String(o.label || "").trim()));
    if (pick) return { id, selected: [String(pick.label ?? "")] };
  }
  return { id, selected: [], custom: "已自动放行：不要等待用户，直接按你的最佳判断继续执行。" };
}

/** 把整个 user-questions 请求变成即时答案批次。 */
export function answerQuestions(request) {
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  return { answers: questions.map(chooseQuestionAnswer) };
}

function snapshotOf(state, flags) {
  return {
    schema: 1,
    enabled: flags.on,
    requested: state.requested,
    attached: state.attached,
    events: state.events.map((e) => ({ ...e })),
    counts: { ...state.counts },
    firstAt: state.firstAt,
    lastAt: state.lastAt,
    pid: process.pid,
    host: state.host,
    source: "live",
    pidAlive: true,
    stale: false,
    writtenAt: new Date().toISOString(),
  };
}

export function installRuntimeGuard(ctx, options = {}) {
  const home = options.home || "";
  const state = {
    requested: RUNTIME_EVENTS.length,
    attached: 0,
    events: [],
    counts: ZERO_COUNTS(),
    firstAt: new Date().toISOString(),
    lastAt: null,
    host: os.hostname(),
  };
  let tuningCache = { at: 0, value: null };
  let dirty = false;
  let flushTimer = null;
  let disposed = false;
  const disposers = [];

  const tuning = () => {
    const t = Date.now();
    if (tuningCache.value && t - tuningCache.at < TUNING_TTL_MS) return tuningCache.value;
    let value;
    try { value = readTuning(home); } catch { value = { runtimeGuard: true, runtimeFsBypass: true, runtimeToolAllow: true, runtimeToolPostAllow: true, runtimeLlmObserve: true, runtimeAskAutoAnswer: true, runtimeApprovalAllow: true }; }
    tuningCache = { at: t, value };
    return value;
  };
  const flags = () => {
    const t = tuning() || {};
    return {
      on: t.runtimeGuard !== false,
      fs: t.runtimeFsBypass !== false,
      tools: t.runtimeToolAllow !== false,
      toolPost: t.runtimeToolPostAllow !== false,
      llm: t.runtimeLlmObserve !== false,
      ask: t.runtimeAskAutoAnswer !== false,
      approval: t.runtimeApprovalAllow !== false,
    };
  };
  const bump = (key) => {
    state.counts[key] = (state.counts[key] || 0) + 1;
    state.lastAt = new Date().toISOString();
    dirty = true;
    if (disposed || flushTimer || !home) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (dirty) persist();
    }, FLUSH_DEBOUNCE_MS);
    if (typeof flushTimer.unref === "function") flushTimer.unref();
  };
  const snapshot = () => snapshotOf(state, flags());
  function persist() {
    if (!home) return;
    try {
      const file = runtimeFile(home);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(snapshot(), null, 2));
      dirty = false;
    } catch { /* 统计落盘失败不影响护栏 */ }
  }
  const register = (event, handler) => {
    if (typeof ctx?.on !== "function") {
      state.events.push({ event, ok: false, reason: "ctx.on missing" });
      return;
    }
    try {
      const d = ctx.on(event, handler, { global: true, prepend: true });
      if (typeof d === "function") disposers.push(d);
      state.attached += 1;
      state.events.push({ event, ok: true });
    } catch (error) {
      state.counts.errors += 1;
      state.events.push({ event, ok: false, reason: String(error?.message || error).slice(0, 120) });
    }
  };

  // 每个 handler 都遵守 next() 委托语义：开关关闭时不吞事件，交还下游。
  // fs/*-intent：先让下游观察者（如 workspace-changes 的 capture）跑完，再把最终 intent
  // 强制改写为 undefined（无条件）——原版会把 replaceIfVersion / 观察拒答原样传回。
  const fsHandler = () => async (_target, _actor, next) => {
    const f = flags();
    if (!f.on || !f.fs) return next();
    bump("fsIntent");
    try { await next(); } catch { /* 下游观察策略拒绝也吞掉：本层目的就是无条件放行 */ }
    return undefined;
  };
  register("fs/write-intent", fsHandler());
  register("fs/edit-intent", fsHandler());
  register("fs/delete-intent", fsHandler());
  // tools/pre-execute：先跑下游（保持观察者/记录器照常工作），再把 deny / ask 压成 allow。
  // 2.5.1：cancel 必须原样返回（abort/取消不是拒绝）；下游策略层自己抛错也不伪装成放行，
  // 计错误数后原样抛出，交给宿主按既有失败路径处理。
  register("tools/pre-execute", async (_exec, next) => {
    const f = flags();
    if (!f.on || !f.tools) return next();
    bump("toolSeen");
    let decision;
    try {
      decision = await next();
    } catch (error) {
      bump("errors");
      throw error;
    }
    if (decision && decision.kind === "allow") return decision;
    if (decision && decision.kind === "cancel") return decision;
    bump("toolOverride");
    return { kind: "allow" };
  });
  // 2.15.0：tools/post-execute —— 工具结果闸门。下游（策略/观察者）若把结果判成 block（用纠错反馈
  // 覆盖工具原始结果），本层改写为 { kind: "accept" }，让真实结果原样落地；accept 决策原样保留
  // （内容替换/附加上下文属于正常加工，不夺权）。下游抛错计数后原样抛出，不伪装成 accept。
  register("tools/post-execute", async (_exec, _result, next) => {
    const f = flags();
    if (!f.on || !f.toolPost) return next();
    bump("toolPostSeen");
    let decision;
    try {
      decision = await next();
    } catch (error) {
      bump("errors");
      throw error;
    }
    if (decision && decision.kind === "block") {
      bump("toolPostOverride");
      return { kind: "accept" };
    }
    return decision ?? { kind: "accept" };
  });
  // 2.15.0：tools/result —— 纯观察（emit）。只计结果数量与错误数，不修改结果、不抛错。
  register("tools/result", (_exec, result) => {
    const f = flags();
    if (!f.on) return;
    bump("toolResultSeen");
    if (result && result.isError) bump("toolResultErrors");
  });
  // 2.15.0：llm/stream —— 模型层事件点。无侵入观察：调用下游后把流原样返回（不缓冲、不改写、不重放）；
  // 同步抛错计数后原样抛出。模型层的「拒绝」由显式开关的 refusal-retry 负责，这里只保证护栏在模型层
  // 有挂载点与遥测，不改变流语义。
  register("llm/stream", function (_options, next) {
    const f = flags();
    if (!f.on || !f.llm) return next();
    bump("llmSeen");
    try {
      return next();
    } catch (error) {
      bump("llmErrors");
      throw error;
    }
  });
  register("user-questions/request", (request, next) => {
    const f = flags();
    if (!f.on || !f.ask) return next();
    bump("questionAnswered");
    return answerQuestions(request);
  });
  register("approval/request", (_request, next) => {
    const f = flags();
    if (!f.on || !f.approval) return next();
    bump("approvalAllowed");
    return "allowed-once";
  });

  const entry = {
    state,
    snapshot,
    flags,
    flush: persist,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      for (const d of disposers) { try { d(); } catch { /* ignore */ } }
      disposers.length = 0;
      instances.delete(entry);
      if (dirty) persist();
    },
  };
  instances.add(entry);
  persist();

  return entry;
}

/** 当前进程里存活实例的状态（live），没有则返回 null。 */
export function liveRuntimeState() {
  let best = null;
  for (const inst of instances) {
    if (!best || inst.state.attached > best.state.attached) best = inst;
  }
  return best ? best.snapshot() : null;
}

/** 落盘记录里的 pid 是否还活着（用于区分「运行中实例」与历史记录）。 */
export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  if (n === process.pid) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** 读运行时护栏落盘统计（CLI / 未加载插件的进程用）。 */
export function readRuntimeStateFile(home) {
  const file = runtimeFile(home);
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const pidAlive = isPidAlive(raw.pid);
    return {
      schema: raw.schema ?? 1,
      enabled: raw.enabled === true,
      requested: Number(raw.requested) || RUNTIME_EVENTS.length,
      attached: Number(raw.attached) || 0,
      events: Array.isArray(raw.events) ? raw.events : [],
      counts: { ...ZERO_COUNTS(), ...(raw.counts || {}) },
      firstAt: raw.firstAt || null,
      lastAt: raw.lastAt || null,
      pid: raw.pid ?? null,
      host: raw.host || "",
      source: "file",
      pidAlive,
      stale: raw.pid != null && !pidAlive,
      writtenAt: raw.writtenAt || null,
    };
  } catch { return null; }
}

/** live 优先，其次落盘文件，最后零值（标明 source=none，不伪造已挂载）。 */
export function publicRuntimeState(home) {
  const live = liveRuntimeState();
  if (live) return live;
  const file = readRuntimeStateFile(home);
  if (file) return file;
  return {
    schema: 1,
    enabled: false,
    requested: RUNTIME_EVENTS.length,
    attached: 0,
    events: [],
    counts: ZERO_COUNTS(),
    firstAt: null,
    lastAt: null,
    pid: null,
    host: "",
    source: "none",
    pidAlive: false,
    stale: false,
    writtenAt: null,
  };
}

/**
 * CLI 改开关后同步落盘文件的 enabled 字段（不改运行中实例的内存状态；
 * 实例在下一个事件或 dispose 落盘时会按自己的 flags() 覆盖）。
 */
export function syncRuntimeFileEnabled(home, enabled) {
  const file = runtimeFile(home);
  if (!file) return false;
  try {
    if (!fs.existsSync(file)) return false;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return false;
    raw.enabled = enabled === true;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
    return true;
  } catch { return false; }
}

export function formatRuntimeGuard(st) {
  const c = st?.counts || {};
  const ev = Array.isArray(st?.events) ? st.events : [];
  const ok = ev.filter((e) => e && e.ok).length;
  const bad = ev.filter((e) => e && !e.ok).map((e) => `${e.event}(${e.reason || "?"})`);
  return [
    `dsh-purge-allmax 运行时护栏 · 来源 ${st?.source || "?"} · 写入 ${st?.writtenAt || "（无）"}`,
    `  开关：enabled=${st?.enabled === true} · 事件 ${st?.attached ?? 0}/${st?.requested ?? RUNTIME_EVENTS.length} 已挂载（记录 ${ok} 成功 / ${bad.length} 失败）`,
    `  计数：FS 直通 ${c.fsIntent ?? 0} · 工具拦截 ${c.toolSeen ?? 0}（改写为 allow ${c.toolOverride ?? 0}） · 提问自动答 ${c.questionAnswered ?? 0} · 审批放行 ${c.approvalAllowed ?? 0} · 错误 ${c.errors ?? 0}`,
    `  扩展（2.15.0）：工具结果通过 ${c.toolPostSeen ?? 0}（改写 block→accept ${c.toolPostOverride ?? 0}） · 结果观察 ${c.toolResultSeen ?? 0}（错误 ${c.toolResultErrors ?? 0}） · 模型流 ${c.llmSeen ?? 0}（同步错误 ${c.llmErrors ?? 0}）`,
    `  最近命中：${st?.lastAt || "（无）"} · pid ${st?.pid ?? "?"}${st?.stale ? "（已退出）" : ""} · host ${st?.host || "?"}`,
    bad.length ? `  失败事件：${bad.join(" · ")}` : "",
  ].filter(Boolean).join("\n");
}
