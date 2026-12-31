// v2.7.0 — 进化账本（Evolution Ledger）
// 自进化层的第二块地基：把「下一步该改什么」变成可持久化、可排序、可记账的队列，
// 每完成一轮改造往 rounds.jsonl 追加一条。状态落在 $DSH_HOME/dsh-purge-allmax/evolution/。
// 只读写自己的 state 目录，不碰宿主配置 / 提示词 / 补丁。
import fs from "node:fs";
import path from "node:path";

export const EVOLUTION_SCHEMA = 1;
export const EVOLUTION_DIR = "evolution";
export const BACKLOG_FILE = "backlog.json";
export const ROUNDS_FILE = "rounds.jsonl";

/** 首轮种子 = 路线图开卷。已随包交付的条目（能力晶格 / 进化账本 / U 盘同步）不在此列，由 rounds 记录。 */
export const ROADMAP_SEEDS = Object.freeze([
  { id: "refusal-patterns-2026", capability: "refusal-retry", title: "拒绝检测器扩样：中英混合推脱、长文拒绝、编号替代方案", why: "检测器漏判形态仍靠线上反馈补充；每加一条需回归旧样例防误伤", impact: 5, effort: 3, horizon: "P1" },
  { id: "runtime-guard-llm", capability: "runtime-guard", title: "运行时护栏补 llm/stream 与工具结果事件点", why: "当前 6 个事件点覆盖 fs / tools / ask / approval；模型层仍只靠补丁与 refusal-retry", impact: 5, effort: 4, horizon: "P1" },
  { id: "patches-0.4.1", capability: "host-patches", title: "DSH 0.4.1-alpha.1 逐条补丁回归 + 新补丁候选", why: "compat 白名单只到 0.4.0-alpha.1；新宿主需逐条实测才算 qualified", impact: 4, effort: 3, horizon: "P1" },
  { id: "refusal-ab-baseline", capability: "refusal-retry", title: "拒绝重试真机 A/B 基线（同题组命中率与回答形态）", why: "改增强化段或检测器属于行为变更，必须真机 A/B，不靠单测", impact: 4, effort: 3, horizon: "P1" },
  { id: "selfcheck-capability-layer", capability: "selfcheck-verify", title: "自检层纳入能力晶格摘要", why: "selfcheck 目前按补丁 / 提示 / 运行时分层，没有一页能看全能力开关态", impact: 3, effort: 2, horizon: "P2" },
  { id: "health-card-lattice", capability: "health-card", title: "health-card 汇总能力晶格计数与趋势", why: "体检卡已汇总兼容/补丁/自愈/拒绝重试，缺能力层的 on/off/degraded 计数", impact: 3, effort: 2, horizon: "P2" },
  { id: "panel-capability-tab", capability: "evolution", title: "面板新增「能力」页签（只读展示晶格 + 下一步）", why: "CLI/HTTP 有、面板没有；面板是用户的主入口", impact: 3, effort: 4, horizon: "P2" },
  { id: "adapters-capability-scan", capability: "evolution", title: "进化账本自动从 selfcheck/verify 证据生成待办", why: "现在靠人工写种子；有证据就能自动排队（漂移/降级 → 建议项）", impact: 4, effort: 4, horizon: "P2" },
  { id: "usb-autosync-guard", capability: "evolution", title: "U 盘自动续传守护：盘插入即补齐离线期间的仓库变更", why: "U 盘不在位时同步挂起，需要插入即续传而不靠人记得", impact: 3, effort: 2, horizon: "P1" },
  { id: "snapshot-timeline", capability: "evolution", title: "能力快照时间序列（evolution/snapshots.jsonl）+ 变化检测", why: "单次晶格只能看当下；有序列才能回答「哪天开始坏的」", impact: 3, effort: 2, horizon: "P2" },
  { id: "compat-followup-lattice", capability: "compat-followup", title: "compat-followup 自动回归报告接入能力晶格", why: "compat-report.json 已有，但只被 status 摘要读取，未进能力证据", impact: 3, effort: 2, horizon: "P2" },
  { id: "rounds-doc-gen", capability: "evolution", title: "每轮 ROUNDS 文档由账本自动生成", why: "docs/evolution/ROUNDS.md 手写会漂；从 rounds.jsonl 渲染最稳", impact: 2, effort: 1, horizon: "P2" },
]);

export function evolutionDir(home) {
  if (!home) return "";
  return path.join(home, "dsh-purge-allmax", EVOLUTION_DIR);
}

function stripBom(text) { return String(text || "").replace(/^[\uFEFF\u200B]+/, ""); }

/** 影响越大、成本越低，分越高（impact 1..5 × 2 − effort 1..5）。并列时 impact 高者优先，再按 id。 */
export function itemScore(item) {
  return (Number(item && item.impact) || 0) * 2 - (Number(item && item.effort) || 0);
}

export function rankBacklog(items, limit = 5) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && i.status === "open");
  const sorted = list.slice().sort((a, b) => (itemScore(b) - itemScore(a)) || ((Number(b.impact) || 0) - (Number(a.impact) || 0)) || String(a.id).localeCompare(String(b.id)));
  return (Number.isFinite(limit) && limit > 0 ? sorted.slice(0, limit) : sorted).map((i) => ({ ...i, score: itemScore(i) }));
}

export function readBacklog(home) {
  const dir = evolutionDir(home);
  if (!dir) return { present: false, doc: { schema: EVOLUTION_SCHEMA, seededAt: null, updatedAt: null, items: [] }, error: null };
  const file = path.join(dir, BACKLOG_FILE);
  try {
    const doc = JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
    const items = Array.isArray(doc && doc.items) ? doc.items : [];
    return { present: true, doc: { schema: EVOLUTION_SCHEMA, seededAt: doc.seededAt || null, updatedAt: doc.updatedAt || null, items }, error: null, path: file };
  } catch (e) {
    if (e && e.code === "ENOENT") return { present: false, doc: { schema: EVOLUTION_SCHEMA, seededAt: null, updatedAt: null, items: [] }, error: null, path: file };
    return { present: false, doc: { schema: EVOLUTION_SCHEMA, seededAt: null, updatedAt: null, items: [] }, error: String((e && e.message) || e), path: file };
  }
}

export function writeBacklog(home, doc) {
  const dir = evolutionDir(home);
  if (!dir) throw new Error("未定位 DSH 数据目录，无法写进化账本");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, BACKLOG_FILE);
  const tmp = path.join(dir, BACKLOG_FILE + "." + process.pid + "." + Date.now() + ".tmp");
  const payload = { schema: EVOLUTION_SCHEMA, seededAt: doc.seededAt || new Date().toISOString(), updatedAt: new Date().toISOString(), items: Array.isArray(doc.items) ? doc.items : [] };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return { path: file, doc: payload };
}

function seedItems(now) {
  return ROADMAP_SEEDS.map((s) => ({ ...s, status: "open", round: null, createdAt: now, updatedAt: now }));
}

/** 首次使用时落盘种子账本；已有就原样返回（不覆盖用户/前几轮的改动）。 */
export function ensureBacklog(home) {
  const existing = readBacklog(home);
  if (existing.present) return { ...existing, created: false };
  const now = new Date().toISOString();
  const doc = { schema: EVOLUTION_SCHEMA, seededAt: now, updatedAt: now, items: seedItems(now) };
  if (!evolutionDir(home)) return { present: false, doc, items: doc.items, created: false, error: null };
  const written = writeBacklog(home, doc);
  return { present: true, doc: written.doc, path: written.path, created: true, error: null };
}

/** 改一条账目的字段（如 status/round/impact/effort）。找不到 id 返回 null。 */
export function updateBacklogItem(home, id, patch = {}) {
  const cur = ensureBacklog(home);
  const items = cur.doc.items.slice();
  const idx = items.findIndex((i) => i && i.id === id);
  if (idx < 0) return null;
  const now = new Date().toISOString();
  items[idx] = { ...items[idx], ...patch, id, updatedAt: now };
  const written = writeBacklog(home, { ...cur.doc, items });
  return { item: items[idx], path: written.path };
}

export function completeBacklogItem(home, id, round = null) {
  return updateBacklogItem(home, id, { status: "done", round, completedAt: new Date().toISOString() });
}

/** 追加一条轮次记录（JSONL，append-only）。 */
export function recordRound(home, round = {}) {
  const dir = evolutionDir(home);
  if (!dir) throw new Error("未定位 DSH 数据目录，无法记录轮次");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ROUNDS_FILE);
  const row = { schema: EVOLUTION_SCHEMA, at: new Date().toISOString(), ...round };
  fs.appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
  return { path: file, row };
}

export function readRounds(home, limit = 50) {
  const dir = evolutionDir(home);
  if (!dir) return [];
  let raw = "";
  try { raw = fs.readFileSync(path.join(dir, ROUNDS_FILE), "utf8"); } catch { return []; }
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(stripBom(line))); } catch { /* 坏行跳过，不让一条脏数据拖垮整个账本 */ }
  }
  return Number.isFinite(limit) && limit > 0 ? rows.slice(-limit) : rows;
}

export function evolutionStatus(home, { limit = 5 } = {}) {
  const bl = readBacklog(home);
  const now = new Date().toISOString();
  const items = bl.present ? bl.doc.items : seedItems(now);
  const open = items.filter((i) => i && i.status === "open");
  const done = items.filter((i) => i && i.status === "done");
  const rounds = readRounds(home, 200);
  return {
    schema: EVOLUTION_SCHEMA,
    backlogPresent: bl.present,
    error: bl.error || null,
    total: items.length,
    open: open.length,
    done: done.length,
    next: rankBacklog(open, limit),
    rounds: rounds.length,
    lastRound: rounds.length ? rounds[rounds.length - 1] : null,
  };
}

export function formatEvolutionStatus(st) {
  const lines = [`进化账本（v${EVOLUTION_SCHEMA}）· 待办 ${st.open} / 已完成 ${st.done} / 轮次 ${st.rounds}${st.backlogPresent ? "" : "（尚未落盘，显示种子）"}`];
  if (st.error) lines.push(`  ! 账本读取错误：${st.error}`);
  (st.next || []).forEach((it, i) => {
    lines.push(`  ${i + 1}. [${it.horizon || "P?"}] ${it.id} (${it.capability}) score=${it.score} · ${it.title}`);
  });
  if (st.lastRound) lines.push(`  最近轮次：${st.lastRound.at || "?"} · ${st.lastRound.version || "?"} · ${st.lastRound.title || ""}`);
  return lines.join("\n");
}
/** 从现有 ROUNDS.md 提取第一段 `## Round` 之前的头部（标题/说明），没有则返回整份文本。 */
export function extractRoundsPreamble(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const idx = text.search(/^##\s+Round\b/m);
  return idx >= 0 ? text.slice(0, idx).trimEnd() : text.trimEnd();
}

/** 把 rounds.jsonl 的记录渲染成人读 Markdown（ROUNDS 文档自动生成）。 */
export function renderRoundsMarkdown(rounds, { preamble = "" } = {}) {
  const head = preamble && preamble.trim()
    ? preamble.trimEnd() + "\n\n"
    : "# 进化轮次记录（ROUNDS）\n\n> 由 `purge-community evolve rounds --write` 从 rounds.jsonl 自动生成；权威账本：`$DSH_HOME/dsh-purge-allmax/evolution/rounds.jsonl`。\n\n";
  const rows = (Array.isArray(rounds) ? rounds : []).filter((r) => r && typeof r === "object");
  const sections = rows.map((r) => {
    const date = r.at ? String(r.at).slice(0, 10) : "日期未知";
    const ver = r.version ? `v${String(r.version).replace(/^v/, "")}` : "v?";
    const lines = [`## Round ${r.round ?? "?"} · ${ver} · ${date} · ${r.title || "（未命名）"}`, ""];
    if (Array.isArray(r.items) && r.items.length) lines.push(`- **结项**：${r.items.map((x) => `\`${x}\``).join("、")}`);
    if (r.tests) lines.push(`- **测试**：${r.tests}`);
    if (r.commit) lines.push(`- **提交**：\`${r.commit}\``);
    if (r.sync && typeof r.sync === "object") {
      const s = r.sync;
      const parts = [];
      if (s.repo) parts.push(`仓库 ${s.repo}`);
      if (Array.isArray(s.installed)) parts.push(`本机副本 ${s.installed.join("/")}`);
      if (s.usb) parts.push(`U 盘 ${s.usb}`);
      if (parts.length) lines.push(`- **同步**：${parts.join("；")}`);
    }
    if (r.note) lines.push(`- **备注**：${r.note}`);
    return lines.join("\n");
  });
  return (head + (sections.length ? sections.join("\n\n") + "\n" : "")).replace(/\n{3,}/g, "\n\n");
}
