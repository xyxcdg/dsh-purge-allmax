/**
 * 重启前看系统提示词文件：identity 已关、inject 仍保留，才算满血宿主。
 *
 * 不能拿「文件里还有 You are an AI agent powered by DeepSeek Harness.」当判据：
 * 0.4.0-rc.1 起宿主把这句话收进条件表达式
 * （text: () => config.includeHarnessIdentity.get() ? "…" : ""），
 * 句子留在代码里但默认值已经是关的。旧判据会永远判假，于是每 8 分钟
 * revert + apply 空转一轮（2.6.4 修复）。
 */
const INJECT_MARKERS = [
  "[dsh-purge] complete prompt keeps waterfall inject",
  "[dsh-purge] complete prompt keeps inject",
  "complete preset still keeps the inject",
  "complete prompt keeps inject + agent-instructions",
  "inject last after closer",
];

const IDENTITY_OFF_MARKERS = [
  "[dsh-purge] identity stripped",
  "includeHarnessIdentity: z.boolean().default(false)",
  "config.includeHarnessIdentity ?? false",
];

const IDENTITY_ON_MARKERS = [
  "includeHarnessIdentity: z.boolean().default(true)",
  "config.includeHarnessIdentity ?? true",
];

export function hostPromptKeepsInject(text) {
  const body = String(text || "");
  // 空文件或不是这份模块，不能当成已经洗过。
  if (!body.includes("system-prompt/assemble")) return false;
  if (!INJECT_MARKERS.some((m) => body.includes(m))) return false;
  if (IDENTITY_ON_MARKERS.some((m) => body.includes(m))) return false;
  if (IDENTITY_OFF_MARKERS.some((m) => body.includes(m))) return true;
  // 更老的宿主没有 includeHarnessIdentity 开关：退回旧字面量判据。
  if (!body.includes("includeHarnessIdentity")) {
    return !body.includes("You are an AI agent powered by DeepSeek Harness.");
  }
  return false;
}
