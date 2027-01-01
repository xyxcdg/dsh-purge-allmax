// model-watch.js — 模型换代观测（3.2.0）
// 记录最近一次 llm/stream 的 provider/model/reasoningEffort 指纹；变化时写 model-watch.json
// 并记 audit 的 model_switch 事件。只读请求元数据（不含消息正文），不触网、不改请求。
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { logAudit } from "./audit.js";

export const MODEL_WATCH_FILE = "model-watch.json";

export function modelWatchPath(home) {
  const h = home || findDshHome();
  return h ? path.join(h, "dsh-purge-allmax", MODEL_WATCH_FILE) : "";
}

/** 从 llm/stream 的 GenerateOptions 里抽指纹；没有 provider/model 时返回 null。 */
export function modelFingerprint(options) {
  const provider = String(options?.provider ?? "").trim();
  const model = String(options?.model ?? "").trim();
  const effort = String(options?.reasoningEffort ?? "").trim();
  if (!provider && !model) return null;
  return { provider, model, effort };
}

export function readModelWatch(home) {
  const file = modelWatchPath(home);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF+/, ""));
  } catch {
    return null;
  }
}

let __lastKey = "";
let __lastFile = "";

/** 清空进程内去重缓存（测试用）。 */
export function _resetModelWatchCache() {
  __lastKey = "";
  __lastFile = "";
}

/**
 * 每次 llm/stream 调用时喂一次；同一指纹只走内存比较、不重复读盘。
 * 指纹变化时落盘并写 model_switch 审计，返回新记录；无变化返回 null。
 */
export function noteModelWatch(options, home) {
  const fp = modelFingerprint(options);
  if (!fp) return null;
  const file = modelWatchPath(home);
  if (!file) return null;
  const key = `${fp.provider}|${fp.model}|${fp.effort}`;
  if (__lastFile === file && __lastKey === key) return null;
  __lastFile = file;
  __lastKey = key;
  const prior = readModelWatch(home);
  const priorKey = prior ? `${prior.provider || ""}|${prior.model || ""}|${prior.effort || ""}` : "";
  if (priorKey === key) return null;
  const rec = { ...fp, at: new Date().toISOString() };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(rec, null, 2), { mode: 0o600 });
  } catch { /* 观测失败不影响主流程 */ }
  try {
    const fmt = (v) => (v ? `${v.provider || "?"}/${v.model || "?"}${v.effort ? " (" + v.effort + ")" : ""}` : "");
    logAudit("model_switch", {
      from: fmt(prior),
      to: fmt(fp),
      provider: fp.provider,
      model: fp.model,
      effort: fp.effort,
    }, path.dirname(path.dirname(file)));
  } catch { /* ignore */ }
  return { ...rec, changed: true };
}
