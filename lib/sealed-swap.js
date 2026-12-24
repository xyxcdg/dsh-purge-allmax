// 2.6.2 Windows 密封包自动换包：持久状态机（journal）+ 熔断策略。
// 纯逻辑，不碰磁盘与进程，便于单测；真正的执行在 lib/windows-asar-handoff.js 的 PowerShell 助手里。
export const SWAP_SCHEMA = 2;

// 活跃相位：助手还在干活（等待空闲/结束进程/换包/重启），读者据此判断是否「已安排」。
// ready/waiting_for_quit/waiting_for_unlock/moving 是 2.6.1 及更早的旧相位，保留读取兼容。
export const SWAP_ACTIVE_PHASES = Object.freeze([
  "starting",
  "preparing",
  "awaiting_idle",
  "stopping",
  "swapping",
  "relaunching",
  "ready",
  "waiting_for_quit",
  "waiting_for_unlock",
  "moving",
]);

export const SWAP_TERMINAL_PHASES = Object.freeze([
  "complete",
  "already_unsealed",
  "failed",
  "expired",
  "helper_stopped",
]);

export const SWAP_DEFAULTS = Object.freeze({
  attemptWindowMs: 30 * 60 * 1000,
  maxAttempts: 3,
  idleSeconds: 20,
  timeoutSeconds: 12 * 60 * 60,
  heartbeatSeconds: 10,
  staleMs: 60 * 1000,
  legacyStaleMs: 10 * 1000,
  pollMilliseconds: 500,
});

export function isSwapActivePhase(phase) {
  return SWAP_ACTIVE_PHASES.includes(String(phase || ""));
}

export function isSwapTerminalPhase(phase) {
  return SWAP_TERMINAL_PHASES.includes(String(phase || ""));
}

/** 读外部 journal（旧 2.6.1 没有 schema/attempts），统一成稳定形状。 */
export function normalizeSwapJournal(raw) {
  if (!raw || typeof raw !== "object") return null;
  const schema = Number.isFinite(Number(raw.schema)) && Number(raw.schema) > 0 ? Number(raw.schema) : 1;
  let attempts = [];
  if (Array.isArray(raw.attempts)) attempts = raw.attempts.map((item) => String(item || "")).filter(Boolean);
  else if (raw.attempts) attempts = [String(raw.attempts)];
  const autoSwap = raw.auto_swap === undefined ? schema >= SWAP_SCHEMA : raw.auto_swap === true;
  return {
    ...raw,
    schema,
    token: raw.token ? String(raw.token) : "",
    phase: String(raw.phase || ""),
    attempts: attempts.slice(-50),
    auto_swap: autoSwap,
  };
}

/** 时间窗内已经尝试过的次数（ISO 字符串数组；时钟回拨或未来时间不计入）。 */
export function recentSwapAttempts(journal, { now = Date.now(), windowMs = SWAP_DEFAULTS.attemptWindowMs } = {}) {
  const list = Array.isArray(journal?.attempts) ? journal.attempts : [];
  return list
    .map((item) => String(item || ""))
    .filter((iso) => {
      const at = Date.parse(iso);
      if (!Number.isFinite(at)) return false;
      const age = now - at;
      return age >= 0 && age <= windowMs;
    });
}

/** 熔断：窗口内尝试次数达到上限就不再自动重排，避免「反复杀 DSH 又失败」的循环。 */
export function swapCircuitState(journal, options = {}) {
  const windowMs = options.windowMs ?? SWAP_DEFAULTS.attemptWindowMs;
  const maxAttempts = options.maxAttempts ?? SWAP_DEFAULTS.maxAttempts;
  const recent = recentSwapAttempts(journal, { now: options.now, windowMs });
  return {
    attempts: recent.length,
    maxAttempts,
    windowMs,
    open: recent.length >= maxAttempts,
  };
}

/** 生成新一轮尝试的初始 journal（Node 侧落盘，助手接手后补 pid/相位/结果）。 */
export function buildSwapJournal({
  token,
  exe,
  asar,
  dshHome = "",
  backup = "",
  previous = null,
  autoSwap = true,
  now = Date.now(),
  windowMs = SWAP_DEFAULTS.attemptWindowMs,
} = {}) {
  const at = new Date(now).toISOString();
  const prevAttempts = Array.isArray(previous?.attempts)
    ? previous.attempts.map((item) => String(item || "")).filter(Boolean)
    : [];
  const attempts = autoSwap ? [...prevAttempts.slice(-19), at] : prevAttempts.slice(-20);
  const recent = recentSwapAttempts({ attempts }, { now, windowMs });
  return {
    schema: SWAP_SCHEMA,
    token: String(token || ""),
    phase: "starting",
    updated_at: at,
    detail: autoSwap ? "handoff requested" : "handoff requested (circuit open; manual quit only)",
    exe: String(exe || ""),
    asar: String(asar || ""),
    dsh_home: String(dshHome || ""),
    backup: String(backup || (asar ? `${asar}.purge-${token}.bak` : "")),
    archive_sha256: "",
    attempt: autoSwap ? recent.length : Number(previous?.attempt) || 0,
    attempts,
    auto_swap: autoSwap === true,
    pid: null,
  };
}

/** 状态摘要：面板/诊断可直接消费（不改变原字段）。 */
export function describeSwapJournal(raw) {
  const journal = normalizeSwapJournal(raw);
  if (!journal) return null;
  const circuit = swapCircuitState(journal);
  return {
    ...journal,
    active: isSwapActivePhase(journal.phase),
    terminal: isSwapTerminalPhase(journal.phase),
    circuit: { attempts: circuit.attempts, maxAttempts: circuit.maxAttempts, open: circuit.open },
  };
}
