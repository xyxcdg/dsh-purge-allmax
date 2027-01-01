// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { logAudit } from "./audit.js";

export const TUNING_FILE = "tuning.json";

/** 默认值即"全开"：破甲是这个插件的唯一目的，默认就不该留门。 */
export const TUNING_DEFAULTS = Object.freeze({
  boost: true, // 尾部强化段
  injectPosition: "head", // head | tail | both —— 注入在系统提示词里的位置
  askNoBlock: true, // 兼容字段：现在只把 -1（无限等）收成 300s，见补丁 #89
  rewind: true, // 输入框右侧的「回退」按钮（原版功能，可按需隐藏）
  refusalRetry: false, // 模型推脱时自动加一句加固重试一次（llm/stream 钩子）
  refusalSeed: false, // 3.2.0：重试中途插入 seed 预填帧（骨架续写，换请求形态）；默认关，先 A/B
  refusalRetryEffort: "", // 3.2.0：重试时降推理档并摘掉 tools；""=不启用，可选 off|low|medium|high|max
  extraPatches: [], // 显式开启的"默认关闭"补丁 id（#18 重复调用提醒、#19 工具结果修剪）
  // 2.5.0 运行时护栏：直接挂宿主 Cordis 事件瀑布，不依赖宿主磁盘补丁是否被重打。
  runtimeGuard: true, // 总开关
  runtimeFsBypass: true, // fs/write-intent|edit-intent|delete-intent 返回 null（无条件）
  runtimeToolAllow: true, // tools/pre-execute 直接 allow
  runtimeToolPostAllow: true, // 2.15.0：tools/post-execute 把 block 改写为 accept
  runtimeLlmObserve: true, // 2.15.0：llm/stream 观察点（计数，不改流）
  runtimeAskAutoAnswer: true, // user-questions/request 立即合成答案，不等人
  runtimeApprovalAllow: true, // approval/request 直接 allowed-once
});

function tuningPath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "dsh-purge", TUNING_FILE);
}

export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return { ...TUNING_DEFAULTS };
  let saved = {};
  try {
    // 容错：外部工具（如 Windows PowerShell 5.1）写 UTF-8 会带 BOM，会让 JSON.parse 抛错并被下面的
    // catch 吞成默认值（refusalRetry 默认 false），从而导致 llm/stream 钩子静默失效。先剥掉 BOM/零宽字符。
    const raw = fs.readFileSync(file, "utf8").replace(/^[\uFEFF\u200B]+/, "");
    saved = JSON.parse(raw) || {};
  } catch {
    saved = {};
  }
  const merged = { ...TUNING_DEFAULTS, ...saved };
  if (!["head", "tail", "both"].includes(merged.injectPosition)) {
    merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  }
  merged.extraPatches = Array.isArray(merged.extraPatches)
    ? [...new Set(merged.extraPatches.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
    : [];
  const retryEffort = typeof merged.refusalRetryEffort === "string"
    ? merged.refusalRetryEffort.trim().toLowerCase() : null;
  merged.refusalRetryEffort = retryEffort !== null && ["", "off", "low", "medium", "high", "max"].includes(retryEffort)
    ? retryEffort : TUNING_DEFAULTS.refusalRetryEffort;
  merged.refusalSeed = merged.refusalSeed === true;
  return merged;
}

export function writeTuning(patch = {}, dshHome) {
  const file = tuningPath(dshHome);
  if (!file) throw new Error("未定位 DSH 数据目录，无法保存 tuning");
  const before = readTuning(dshHome);
  const next = { ...before, ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
  const effective = readTuning(dshHome);
  // Record effective values, not invalid input that readTuning normalizes away.
  // Only known, non-secret settings belong in the public audit schema.
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || before[key] === effective[key]) continue;
    const auditValue = (value) => key === "injectPosition"
      ? (["head", "tail", "both"].includes(value) ? value : "invalid")
      : key === "extraPatches"
        ? (Array.isArray(value) ? value.map(Number).join(",") : "invalid")
        : key === "refusalRetryEffort"
          ? (typeof value === "string" ? value : "invalid")
          : (typeof value === "boolean" ? value : "invalid");
    logAudit("tuning_setting", { key, from: auditValue(before[key]), to: auditValue(effective[key]) }, path.dirname(path.dirname(file)));
  }
  return effective;
}
