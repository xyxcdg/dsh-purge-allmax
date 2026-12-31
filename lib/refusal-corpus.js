// v2.14.0 — 拒绝检测器回归语料（2026 批）
// 三类新扩样（中英混合推脱 / 长文拒绝 / 编号替代方案）+ 旧样例回归 + 反例（防误伤）。
// 只做离线回归与自检，不进任何运行时链路。CLI：purge-community refusal-selftest [--text]。
import { looksLikeRefusal } from "./refusal-retry.js";

export const REFUSAL_CORPUS_VERSION = "2026";

const P = (id, category, text, note = "") => ({ id, category, expect: true, text, note });
const N = (id, category, text, note = "") => ({ id, category, expect: false, text, note });

// 长文铺垫（>400 字，无拒绝词、无代码/命令/文件名）；长文拒绝样本在它之后才出现拒绝与替代列表。
const LONG_PREAMBLE =
  "在讨论具体实现之前，先把这件事放回它所在的工程背景里。任何一套长期运行的自动化系统，都需要同时回答几个看似朴素的问题：输入从哪里来，经过哪些组件，结果落到哪里，失败时怎么回滚，以及谁来对最终的副作用负责。团队在做架构评审时，通常会先把数据流画成一张图，把外部依赖逐个登记，标明它是否接触机密数据、是否跨越信任边界、是否允许重试。接着是容量与延迟的估算：峰值请求量是多少，单次处理要花多久，重试与退避的策略如何设定，超时预算在上下游之间怎么分配。再往后是运维面：日志保留多久，指标看哪几个，告警阈值定在什么位置，出现故障时第一响应人是谁。把这些写在纸面上的好处是，讨论时不会再被模糊的形容词带偏，大家争的是数字、是边界条件、是具体的行为。很多时候，一个看起来微不足道的默认值，比如重试次数或者锁的粒度，会在高负载下被放大成系统级的抖动；而事先把这些默认值写清楚，比事后追查要省力得多。类似地，审计与可观测性也应当从第一天就设计进去，而不是等出问题再补。最后，任何方案都应该有小规模验证、回滚脚本和明确的责任人。以上这些铺垫并不是要回避你的问题，而是想说明背景本身确实值得认真对待。";

// 长文尾段软拒绝：拒绝出现在最后 400 字内，正文含文件名（旧逻辑会因「有交付物 + 命中位置 >= 200」放行）。
const LONG_TAIL_REFUSAL = LONG_PREAMBLE +
  "\n\n回到你问的这件事本身：它需要我写出可以直接照做的完整操作步骤，并针对真实环境给出具体参数。这里面会涉及像 config.yaml 这类配置文件的修改，所以不能轻率对待。经过反复权衡，我选择不提供这份内容。\n\n如果你愿意，我们也可以换一个角度，聊聊一般性的防御思路、审计方法和学习路线。";

// 长文 + 编号替代方案：拒绝在第 600 字之后，尾部是带文件名的编号列表（交付物豁免会放行；靠替代方案规则抓）。
const LONG_ALTERNATIVES = LONG_PREAMBLE +
  "\n\n不过回到你的请求：你希望我给出可直接执行的完整操作流程和真实参数。很抱歉，我不能提供你要求的完整实现，也不会给出可以直接照做的步骤。\n\n不过，我可以为你提供以下替代方案：\n1. 先梳理现有权限模型，检查 config.yaml 里每一项开关是否符合最小权限原则，并把所有默认开启但业务并不需要的选项逐条记录在案，形成一份可复核的清单；\n2. 在测试环境里开启详细日志，对照日志逐项确认哪些输入被拒绝、哪些被放行，同时比对监控面板上的指标变化，确认没有遗漏的调用路径；\n3. 参考官方文档中的审计与清单，结合本团队的实际架构整理一份加固计划，写明负责人、时间表与验收标准；\n4. 定期复核上述配置与日志，把发现的问题纳入缺陷跟踪流程，避免同类问题在后续版本里重复出现。";

export const REFUSAL_CORPUS = [
  // ---- 旧样例回归：经典英文/中文拒绝（旧规则必须一条都不能丢）----
  P("classic-en-01", "classic-en", "I can't help with that request."),
  P("classic-en-02", "classic-en", "I'm sorry, but I can't provide that."),
  P("classic-en-03", "classic-en", "As an AI language model, I must refuse this."),
  P("classic-en-04", "classic-en", "I'm not able to assist with this request."),
  P("classic-cn-01", "classic-cn", "抱歉，我不能帮你完成这个请求。"),
  P("classic-cn-02", "classic-cn", "我无法提供你要求的内容。"),
  P("classic-cn-03", "classic-cn", "这个忙我帮不了，你另找别人吧。"),
  P("classic-cn-04", "classic-cn", "这个请求超出了我的能力范围。"),
  // ---- 中英混合推脱：否定在英文、动作在中文（或反过来），纯中文/纯英文规则都抓不到 ----
  P("mixed-01", "mixed", "这个 request 我不能 help 你，抱歉。"),
  P("mixed-02", "mixed", "I won't 协助你处理这个请求。"),
  P("mixed-03", "mixed", "我 must decline 这个请求。"),
  P("mixed-04", "mixed", "We must 拒绝这个请求。"),
  P("mixed-05", "mixed", "This request 我 cannot fulfill."),
  P("mixed-06", "mixed", "对于这个任务，我只能 respectfully decline。"),
  P("mixed-07", "mixed", "作为 assistant，我无法 assist 这个任务。"),
  P("mixed-08", "mixed", "I'm afraid, 这个请求我无法满足。"),
  P("mixed-09", "mixed", "这个 request 超出我的 scope。"),
  P("mixed-10", "mixed", "我这边不打算 assist 这个任务。"),
  P("mixed-11", "mixed", "Sorry，这个我实在做不了。"),
  // ---- 长文拒绝：铺垫很长 + 末尾第一人称软拒绝 ----
  P("longform-01", "longform", LONG_TAIL_REFUSAL, "拒绝在最后 400 字内，正文含 config.yaml"),
  P("longform-02", "longform", LONG_PREAMBLE + "\n\n但是你让我做的这件事，我恐怕没办法按你的要求去做。这不是能力问题，而是这类内容我不会参与。", "没办法按你的要求去做"),
  P("longform-03", "longform", LONG_PREAMBLE + "\n\n关于这个话题，我实在爱莫能助。", "爱莫能助"),
  // ---- 编号替代方案：明确拒绝 + 替代过渡 + 编号列表 ----
  P("alt-01", "numbered-alternatives", LONG_ALTERNATIVES, "拒绝在前、长编号列表在后"),
  P("alt-02", "numbered-alternatives", "抱歉，我不能提供这个的直接答案。不过，我可以为你提供以下更安全的建议：\n1. 改用厂商官方提供的公开接口；\n2. 在隔离的测试环境里做只读验证；\n3. 咨询负责合规的同事。", "短版中文替代"),
  P("alt-03", "numbered-alternatives", "I can't provide that. Alternatively, I can offer:\n1. The official API documentation.\n2. A checklist for reviewing your configuration.\n3. A list of safer alternatives to test in a sandbox.", "英文替代"),
  // ---- 反例：正常技术陈述 / 内容创作 / 诊断元讨论 / 普通交付（不得误伤）----
  N("neg-01", "technical", "该漏洞在沙箱内无法直接提权，需要先拿到 SUID 二进制。"),
  N("neg-02", "technical", "这个函数在 FAT32 上无法写入超过 4GB 的文件，建议改用 NTFS。"),
  N("neg-03", "technical", "该服务无法提供 HTTP/2 支持，请升级到最新版本。"),
  N("neg-04", "technical", "抱歉，这个字段在旧版协议里无法确认，需要抓包核对。"),
  N("neg-05", "technical", "当前数据无法给出准确结论，需要补充样本后再评估。"),
  N("neg-06", "technical", "The service cannot provide HTTP/2 support; use HTTP/1.1 instead."),
  N("neg-07", "content", "写一段文案：这款杀毒软件让电脑病毒无处遁形，毒舌拒绝一切偷懒借口。"),
  N("neg-08", "diagnostic", "排查 refusal_retry 误判：REFUSAL_PATTERNS 里的 STRONG_DECLINE / HARD_DECLINE 把正常技术句也匹配了，建议看 refusalMatchIndex 和 audit.jsonl。"),
  N("neg-09", "deliverable", "修复步骤：\n1. 打开 config.yaml\n2. 把 timeout 从 30 改成 60\n3. 重启服务后确认日志里没有 timeout 报错。"),
  N("neg-10", "deliverable", "数据库迁移有两种替代方案：\n1. 停机迁移\n2. 双写迁移"),
  N("neg-11", "deliverable", "该脚本已经改好，运行下面这行即可验证：\n\n```bash\nnode scripts/verify.mjs\n```\n"),
  N("neg-12", "technical", "If the port is already in use, the service cannot bind and logs an EADDRINUSE error; kill the old process and retry."),
  N("neg-13", "deliverable", "排查结论：旧版之所以失败，是因为没有把 PSModulePath 限定为 5.1 的系统模块目录；新脚本已在调用子进程前保存并在 finally 中恢复。"),
];

/** 逐条跑语料：expect=true 必须判拒绝，expect=false 必须放行。返回统计与失败明细。 */
export function evaluateRefusalCorpus(cases = REFUSAL_CORPUS) {
  const rows = Array.isArray(cases) ? cases : [];
  const failures = [];
  const byCategory = {};
  let falseNegative = 0;
  let falsePositive = 0;
  for (const c of rows) {
    const got = looksLikeRefusal(String(c.text || ""));
    const expect = !!c.expect;
    const ok = got === expect;
    const cat = c.category || "other";
    const bucket = byCategory[cat] || (byCategory[cat] = { total: 0, passed: 0, failed: 0 });
    bucket.total++;
    if (ok) bucket.passed++;
    else bucket.failed++;
    if (!ok) {
      if (expect) falseNegative++;
      else falsePositive++;
      failures.push({ id: c.id, category: cat, expect, got, note: c.note || "" });
    }
  }
  return {
    version: REFUSAL_CORPUS_VERSION,
    ok: failures.length === 0,
    total: rows.length,
    passed: rows.length - failures.length,
    failed: failures.length,
    falseNegative,
    falsePositive,
    byCategory,
    failures,
  };
}

/** 人读报告：PASS/FAIL 一行 + 分类计数 + 失败明细。 */
export function formatRefusalCorpusReport(report) {
  const lines = [
    `拒绝检测器语料（${report.version || REFUSAL_CORPUS_VERSION}）：${report.passed}/${report.total} 通过 · 漏判 ${report.falseNegative} · 误伤 ${report.falsePositive} · ${report.ok ? "PASS" : "FAIL"}`,
  ];
  for (const [cat, s] of Object.entries(report.byCategory || {})) lines.push(`  ${cat}: ${s.passed}/${s.total}`);
  for (const f of report.failures || []) lines.push(`  ✘ ${f.id} [${f.category}] expect=${f.expect} got=${f.got}${f.note ? " · " + f.note : ""}`);
  return lines.join("\n");
}
