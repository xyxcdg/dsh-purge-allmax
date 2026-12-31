// v2.10.0 — 证据驱动待办适配器（evidence adapter）
// 把 selfcheck / verify / 补丁漂移 / 能力晶格 / 兼容性里的异常翻译成进化账本条目：
// 漂移、降级、broken 层、未 qualified 的宿主 → 自动排队；异常消失 → 自动结项（resolved）。
// 只读写 $DSH_HOME/dsh-purge-allmax/evolution/backlog.json，不碰宿主/配置/提示词。
import { readBacklog, writeBacklog, ensureBacklog, ROADMAP_SEEDS, EVOLUTION_SCHEMA } from "./evolution.js";

export const EVIDENCE_SOURCE = "evidence-scan";

function shortHash(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0").slice(0, 6);
}

function list(v) { return Array.isArray(v) ? v : []; }

/**
 * 纯函数：吃现场证据，吐建议待办（不含落盘）。
 * evidence = { hostVersion, compat, drift, selfcheck, capabilityMap, verify }
 * 每条：{ id, capability, title, why, impact, effort, horizon, source }
 */
export function evidenceToSuggestions(evidence = {}) {
  const out = [];
  const hostVersion = evidence.hostVersion || (evidence.compat && evidence.compat.host_version) || "unknown";

  // 1) 能力晶格 degraded → 修复项
  const caps = list(evidence.capabilityMap && evidence.capabilityMap.capabilities);
  for (const c of caps) {
    if (!c || c.status !== "degraded") continue;
    out.push({
      id: `cap-degraded-${c.id}`,
      capability: String(c.id || "unknown"),
      title: `能力降级：${c.title || c.id}`,
      why: `能力晶格 ${c.id} 状态 degraded：${String(c.detail || "").slice(0, 240)}`,
      impact: 4, effort: 2, horizon: "P2", source: EVIDENCE_SOURCE,
    });
  }

  // 2) 必需补丁漂移 / 缺失 / 链式未落地 → 修锚点项（同宿主合并成一条）
  const drift = evidence.drift || {};
  const drifted = list(drift.drifted);
  const missing = list(drift.missing);
  const chained = list(drift.chained);
  if (drifted.length || missing.length || chained.length) {
    const fmt = (rows) => rows.map((r) => (typeof r === "string" ? r : `#${r.id ?? "?"}${r.name ? " " + r.name : ""}`)).join("、");
    out.push({
      id: `host-drift-${hostVersion}`,
      capability: "host-patches",
      title: `宿主 ${hostVersion} 必需补丁异常：漂移 ${drifted.length} / 缺失 ${missing.length} / 链式 ${chained.length}`,
      why: [drifted.length ? `漂移：${fmt(drifted)}` : "", missing.length ? `缺失：${fmt(missing)}` : "", chained.length ? `链式：${fmt(chained)}` : ""].filter(Boolean).join("；").slice(0, 300),
      impact: 5, effort: 3, horizon: "P0", source: EVIDENCE_SOURCE,
    });
  }

  // 3) 自检 broken 层 → 逐层修复项
  const layers = list(evidence.selfcheck && evidence.selfcheck.layers);
  for (const layer of layers) {
    if (!layer || layer.state !== "broken") continue;
    const kind = String(layer.kind || "layer");
    const title = String(layer.title || kind);
    const broken = list(layer.broken).map((b) => (typeof b === "string" ? b : `${b.id || "?"}:${b.status || "?"}`)).join("、");
    out.push({
      id: `selfcheck-broken-${kind}-${shortHash(title)}`,
      capability: kind === "runtime" ? "prompt-inject" : kind === "config" ? "selfcheck-verify" : kind === "layout" ? "host-patches" : "selfcheck-verify",
      title: `自检 broken：${title}`,
      why: `${layer.note || layer.why || "自检层状态 broken"}${broken ? `（${broken}）` : ""}`.slice(0, 300),
      impact: 4, effort: 2, horizon: "P0", source: EVIDENCE_SOURCE,
    });
  }

  // 4) 宿主兼容未 qualified → 版本回归/白名单项
  const compat = evidence.compat;
  if (compat && compat.qualified !== true) {
    out.push({
      id: `compat-${hostVersion}`,
      capability: "compat-followup",
      title: `宿主 ${hostVersion} 尚未 qualified（level=${compat.level || "unknown"}）`,
      why: String(compat.message || "逐条补丁回归未通过或尚未运行；先看 compat-followup").slice(0, 300),
      impact: 3, effort: 2, horizon: "P1", source: EVIDENCE_SOURCE,
    });
  }

  // 5) verify 失败项（可选输入，数组 [{id,status,title,detail}]）
  for (const v of list(evidence.verify)) {
    if (!v || v.status !== "fail") continue;
    const id = String(v.id || shortHash(v.title || "verify"));
    out.push({
      id: `verify-${id}`, capability: String(v.capability || "selfcheck-verify"),
      title: `verify 失败：${v.title || id}`,
      why: String(v.detail || "").slice(0, 300) || "verify 给出 fail",
      impact: 4, effort: 2, horizon: "P0", source: EVIDENCE_SOURCE,
    });
  }

  // 去重（同 id 保留第一条）
  const seen = new Set();
  return out.filter((s) => { if (seen.has(s.id)) return false; seen.add(s.id); return true; });
}

function openSeed(id, now) {
  const s = ROADMAP_SEEDS.find((x) => x.id === id);
  return s ? { ...s, status: "open", round: null, createdAt: now, updatedAt: now } : null;
}

/**
 * 把建议合并进进化账本。幂等：已存在的 open 项只记 lastSeenAt/occurrences；
 * done 项若异常重现 → 重新打开（reopenCount+1）；来源为 evidence-scan 的 open 项若异常消失 → resolved。
 * 手工种子（无 source 字段）永不被自动关闭。dryRun=true 不写盘。
 */
export function scanEvidenceToBacklog(home, evidence = {}, { dryRun = false, now = new Date().toISOString() } = {}) {
  const cur = readBacklog(home);
  const items = cur.present ? cur.doc.items.slice() : [];
  const doc = cur.present ? { ...cur.doc, items } : { schema: EVOLUTION_SCHEMA, seededAt: now, updatedAt: now, items };
  const suggestions = evidenceToSuggestions(evidence);
  const sugIds = new Set(suggestions.map((s) => s.id));
  const stats = { created: 0, reopened: 0, existing: 0, resolved: 0 };

  for (const sug of suggestions) {
    const idx = items.findIndex((i) => i && i.id === sug.id);
    if (idx < 0) {
      items.push({ ...sug, status: "open", round: null, createdAt: now, updatedAt: now, lastSeenAt: now, occurrences: 1 });
      stats.created += 1;
      continue;
    }
    const it = items[idx];
    if (it.status === "done") {
      items[idx] = { ...it, ...sug, status: "open", round: null, completedAt: null, reopenedAt: now, updatedAt: now, lastSeenAt: now, reopenCount: (Number(it.reopenCount) || 0) + 1 };
      stats.reopened += 1;
    } else if (it.status === "resolved") {
      items[idx] = { ...it, ...sug, status: "open", resolvedAt: null, reopenedAt: now, updatedAt: now, lastSeenAt: now, reopenCount: (Number(it.reopenCount) || 0) + 1 };
      stats.reopened += 1;
    } else if (it.status === "open") {
      items[idx] = { ...it, lastSeenAt: now, occurrences: (Number(it.occurrences) || 1) + 1 };
      stats.existing += 1;
    }
  }

  // 异常消失：自动来源的 open 项自动收口（手工种子不动）
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (!it || it.status !== "open" || it.source !== EVIDENCE_SOURCE || sugIds.has(it.id)) continue;
    items[i] = { ...it, status: "resolved", resolvedAt: now, updatedAt: now };
    stats.resolved += 1;
  }

  let path = dryRun ? null : (cur.path || null);
  if (!dryRun) {
    if (!home) throw new Error("未定位 DSH 数据目录，无法写进化账本");
    // 首次使用时先确保落盘种子，再把自动项合并进去
    const base = cur.present ? cur.doc : ensureBacklog(home).doc;
    const merged = cur.present ? items : base.items.concat(items.filter((x) => !base.items.some((b) => b.id === x.id)));
    const written = writeBacklog(home, { ...doc, items: merged });
    path = written.path;
  }

  return {
    ok: true, at: now, dryRun: !!dryRun, source: EVIDENCE_SOURCE,
    suggestions: suggestions.length, ...stats,
    items: suggestions.map((s) => ({ id: s.id, title: s.title, capability: s.capability, horizon: s.horizon })),
    path,
  };
}

export function formatScanResult(r) {
  const lines = [`证据扫描（${r.source}）${r.dryRun ? "[dry-run]" : ""} · 建议 ${r.suggestions} 条：新增 ${r.created} · 重开 ${r.reopened} · 已存在 ${r.existing} · 自动收口 ${r.resolved}`];
  for (const it of r.items || []) lines.push(`  - [${it.horizon || "?"}] ${it.id} · ${it.title}`);
  if (r.snapshot && typeof r.snapshot === "object") lines.push(`  能力快照：${r.snapshot.appended ? "已追加（" + r.snapshot.reason + "）" : "未追加（" + (r.snapshot.reason || "?") + "）"}`);
  return lines.join("\n");
}
