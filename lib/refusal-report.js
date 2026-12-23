// 2.3.0 原创方向：拒绝重试的可观测性。
// 只读审计账本，不改任何运行时行为；所有计数都来自真实写入的 audit 事件，不推算“成功率”。
import { readAuditAll } from "./audit.js";

export const REFUSAL_WINDOW_DAYS_DEFAULT = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function bump(bag, key) {
  if (key === undefined || key === null || key === "") return;
  const k = String(key);
  bag[k] = (bag[k] || 0) + 1;
}

function sortedEntries(bag, limit = 12) {
  return Object.entries(bag)
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

/**
 * 汇总审计行。纯函数：同一批 rows 与 now 必得同一结果，可单测。
 * @param {object[]} rows
 * @param {{days?: number, now?: number}} options
 */
export function summarizeRefusals(rows, { days = REFUSAL_WINDOW_DAYS_DEFAULT, now = Date.now() } = {}) {
  const span = Number.isFinite(days) && days > 0 ? days : REFUSAL_WINDOW_DAYS_DEFAULT;
  const since = now - span * DAY_MS;
  const summary = {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    days: span,
    since: new Date(since).toISOString(),
    rowsScanned: Array.isArray(rows) ? rows.length : 0,
    rowsInWindow: 0,
    ignoredRows: 0,
    counts: { refusal_retry: 0, refusal_retry_exhausted: 0, empty_retry: 0, refusal_stream_outcome: 0 },
    frames: {},
    kinds: {},
    attempts: {},
    matches: {},
    outcomes: {},
    retriedOutcomes: {},
    recoveredAfterRetry: 0,
    replayAfterRetry: 0,
    failedAfterRetry: 0,
    lastRetryAt: null,
    lastExhaustedAt: null,
  };
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object" || typeof row.at !== "string") {
      summary.ignoredRows += 1;
      continue;
    }
    const t = Date.parse(row.at);
    if (!Number.isFinite(t)) {
      summary.ignoredRows += 1;
      continue;
    }
    if (t < since || t > now + 5 * 60 * 1000) continue;
    const ev = row.event;
    if (!(ev in summary.counts)) continue;
    summary.rowsInWindow += 1;
    summary.counts[ev] += 1;
    if (ev === "refusal_retry") {
      bump(summary.frames, row.frame);
      bump(summary.kinds, row.kind);
      bump(summary.attempts, row.attempt);
      if (typeof row.match === "number" && row.match >= 0) bump(summary.matches, row.match);
      if (!summary.lastRetryAt || row.at > summary.lastRetryAt) summary.lastRetryAt = row.at;
    } else if (ev === "refusal_retry_exhausted") {
      bump(summary.kinds, row.kind);
      if (typeof row.match === "number" && row.match >= 0) bump(summary.matches, row.match);
      if (!summary.lastExhaustedAt || row.at > summary.lastExhaustedAt) summary.lastExhaustedAt = row.at;
    } else if (ev === "empty_retry") {
      bump(summary.frames, row.frame);
      bump(summary.kinds, row.kind);
      bump(summary.attempts, row.attempt);
    } else if (ev === "refusal_stream_outcome") {
      bump(summary.outcomes, row.outcome);
      // attempt>1 的终态才是"重试之后发生了什么"；只按传输形态归类，不推算内容质量或成功率。
      if (Number.isFinite(row.attempt) && row.attempt > 1) {
        bump(summary.retriedOutcomes, row.outcome);
        const outcome = String(row.outcome || "");
        if (["text", "tool_call", "reasoning_only"].includes(outcome)) summary.recoveredAfterRetry += 1;
        else if (/-replay$/.test(outcome)) summary.replayAfterRetry += 1;
        else if (["finish-error", "finish-aborted", "error", "cancelled"].includes(outcome)) summary.failedAfterRetry += 1;
      }
    }
  }
  const refusalEvents = summary.counts.refusal_retry + summary.counts.refusal_retry_exhausted;
  summary.exhaustionShare = refusalEvents > 0
    ? Number((summary.counts.refusal_retry_exhausted / refusalEvents).toFixed(4))
    : 0;
  summary.framesTop = sortedEntries(summary.frames);
  summary.kindsTop = sortedEntries(summary.kinds);
  summary.attemptsTop = sortedEntries(summary.attempts, 12);
  summary.matchesTop = sortedEntries(summary.matches, 8);
  summary.outcomesTop = sortedEntries(summary.outcomes, 12);
  summary.retriedOutcomesTop = sortedEntries(summary.retriedOutcomes, 12);
  delete summary.frames;
  delete summary.kinds;
  delete summary.attempts;
  delete summary.matches;
  delete summary.outcomes;
  delete summary.retriedOutcomes;
  return summary;
}

/** 读完整审计（含轮转档）再汇总；审计不存在时返回零计数而不是报错。 */
export function collectRefusalReport({ home, days = REFUSAL_WINDOW_DAYS_DEFAULT, now = Date.now() } = {}) {
  const rows = readAuditAll({ home });
  return summarizeRefusals(rows, { days, now });
}

export function formatRefusalReport(r) {
  const kv = (list) => (list.length ? list.map((x) => `${x.key}×${x.count}`).join(" · ") : "（无）");
  const pct = `${(r.exhaustionShare * 100).toFixed(1)}%`;
  return [
    `破甲拒绝重试观测 · 最近 ${r.days} 天（${r.since} → ${r.generatedAt}）`,
    `  审计行：全档扫描 ${r.rowsScanned} · 窗内 ${r.rowsInWindow} · 无法解析 ${r.ignoredRows}`,
    `  事件：触发重试 ${r.counts.refusal_retry} · 重试耗尽 ${r.counts.refusal_retry_exhausted} · 空流重试 ${r.counts.empty_retry} · 终态观测 ${r.counts.refusal_stream_outcome}`,
    `  耗尽占拒绝事件：${pct}（${r.counts.refusal_retry_exhausted}/${r.counts.refusal_retry + r.counts.refusal_retry_exhausted}；只是审计事件比，不代表任务成功率）`,
    `  重试帧：${kv(r.framesTop)}`,
    `  判定类型：${kv(r.kindsTop)}`,
    `  结束形态：${kv(r.outcomesTop)}`,
    `  重试后形态（attempt>1）：恢复 ${r.recoveredAfterRetry} · 回放 ${r.replayAfterRetry} · 失败 ${r.failedAfterRetry}（恢复=文本/工具/仅推理，仅传输形态口径）`,
    `  重试后结束形态：${kv(r.retriedOutcomesTop)}`,
    `  最后重试：${r.lastRetryAt || "（无）"}`,
    `  最后耗尽：${r.lastExhaustedAt || "（无）"}`,
  ].join("\n");
}
