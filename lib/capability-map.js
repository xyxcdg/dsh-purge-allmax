// v2.7.0 — 能力晶格（Capability Lattice）
// 自进化层的第一块地基：把「这个插件会什么、此刻哪些开着、证据是什么」
// 压成一份机器可读的清单，供 CLI `purge-community capabilities`、
// HTTP `GET /dsh-purge/capabilities` 与 lib/evolution.js 共同消费。
// 本模块只读：不写盘、不改行为、不触发宿主调用。
import fs from "node:fs";
import path from "node:path";

export const CAPABILITY_SCHEMA = 1;
export const CAPABILITY_STATUSES = Object.freeze(["on", "off", "degraded", "unknown"]);

const ALLMAX_DIR = "dsh-purge-allmax";
const stripBom = (text) => String(text || "").replace(/^[\uFEFF\u200B]+/, "");

function cap(id, layer, title, summary, probe) {
  return Object.freeze({ id, layer, title, summary, probe });
}

function readJsonSafe(file) {
  try {
    const value = JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
    return { ok: true, value };
  } catch (e) {
    if (e && e.code === "ENOENT") return { ok: false, missing: true, error: null };
    return { ok: false, missing: false, error: String((e && e.message) || e) };
  }
}

/** 只读当前审计文件，数出与能力判定有关的事件。读不到时返回全零而不是抛错。 */
function readAuditSummary(file) {
  const out = {
    lines: 0,
    refusalRetry: 0,
    refusalRetryExhausted: 0,
    applies: 0,
    autoReanchor: 0,
    lastAutoReanchorAt: null,
    lastApplyAt: null,
    parseErrors: 0,
  };
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8"); } catch { return out; }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(stripBom(line)); } catch { out.parseErrors += 1; continue; }
    if (!row || typeof row !== "object") continue;
    out.lines += 1;
    const event = row.event || row.type || "";
    if (event === "refusal_retry") out.refusalRetry += 1;
    else if (event === "refusal_retry_exhausted") out.refusalRetryExhausted += 1;
    else if (event === "apply") {
      out.applies += 1;
      if (row.at && (!out.lastApplyAt || row.at > out.lastApplyAt)) out.lastApplyAt = row.at;
    } else if (event === "auto_reanchor") {
      out.autoReanchor += 1;
      if (row.at && (!out.lastAutoReanchorAt || row.at > out.lastAutoReanchorAt)) out.lastAutoReanchorAt = row.at;
    }
  }
  return out;
}

/**
 * 采集能力判定所需的现场证据。只读 home 下的状态文件；patches 由调用方给出
 * （CLI 用 patchStatus、HTTP 用 /dsh-purge/status 缓存里的 patch_status）。
 */
export function collectCapabilityEvidence({ home = "", patches = null, platform = process.platform, hostVersion = null } = {}) {
  const ev = {
    schema: CAPABILITY_SCHEMA,
    collectedAt: new Date().toISOString(),
    home: home || null,
    platform: platform || null,
    hostVersion: hostVersion || null,
    tuning: null,
    tuningError: null,
    runtime: null,
    runtimeError: null,
    audit: null,
    preset: null,
    compat: null,
    patches: patches || null,
  };
  if (!home) return ev;
  const base = path.join(home, ALLMAX_DIR);

  const tuning = readJsonSafe(path.join(home, "dsh-purge", "tuning.json"));
  if (tuning.ok && tuning.value && typeof tuning.value === "object") ev.tuning = tuning.value;
  else if (!tuning.missing && !tuning.ok) ev.tuningError = tuning.error;
  else if (!tuning.missing && tuning.ok) ev.tuningError = "tuning.json 不是对象";

  const runtime = readJsonSafe(path.join(base, "runtime-guard.json"));
  if (runtime.ok && runtime.value && typeof runtime.value === "object") ev.runtime = runtime.value;
  else if (!runtime.missing && !runtime.ok) ev.runtimeError = runtime.error;

  ev.audit = readAuditSummary(path.join(base, "audit.jsonl"));

  const presetDir = path.join(home, ".agent-presets", "unrestricted");
  const presetFiles = ["preset.yml", "agent.cordis.yml"];
  const present = presetFiles.filter((name) => { try { return fs.existsSync(path.join(presetDir, name)); } catch { return false; } });
  ev.preset = { installed: present.length > 0, dir: presetDir, files: present };

  // compat-followup.reportPath() = $DSH_HOME/dsh-purge/compat-report.json；旧位置仅作兼容回退。
  let compat = readJsonSafe(path.join(home, "dsh-purge", "compat-report.json"));
  if (compat.missing) compat = readJsonSafe(path.join(base, "compat-report.json"));
  if (compat.ok && compat.value && typeof compat.value === "object") ev.compat = compat.value;
  else if (!compat.missing && !compat.ok) ev.compat = { ok: false, error: compat.error };

  return ev;
}

export const CAPABILITIES = Object.freeze([
  cap("host-patches", "L0", "宿主补丁引擎", "把 87 条锚点补丁写进 DSH 宿主源码（审批 / 沙箱 / 提示词 / 工具面）。", (ev) => {
    const p = ev.patches;
    if (!p || !p.total) return { status: "unknown", detail: "未取得补丁状态（宿主未定位或读取失败）" };
    const applied = Number(p.applied) || 0;
    const pending = Number(p.pending) || 0;
    const drifted = Number(p.drifted) || 0;
    const patternNotFound = Number(p.patternNotFound) || 0;
    const partial = Number(p.partial) || 0;
    const unmatched = Number(p.unmatched) || 0;
    const bad = drifted + patternNotFound + partial + unmatched;
    if (bad) return { status: "degraded", detail: `applied ${applied}/${p.total}；漂移/未命中 ${bad}` };
    if (pending) return { status: "degraded", detail: `applied ${applied}/${p.total}；待应用 ${pending}` };
    if (applied === 0) return { status: "degraded", detail: `applied 0/${p.total}（宿主未解包或尚未应用）` };
    return { status: "on", detail: `applied ${applied}/${p.total}` };
  }),
  cap("runtime-guard", "L1", "运行时护栏", "直接挂宿主的 9 个 Cordis 事件（fs 意图 / tools 前·后·结果 / llm/stream / 提问 / 审批），不依赖磁盘补丁。", (ev) => {
    const t = ev.tuning || {};
    const rt = ev.runtime;
    if (!rt) return { status: "unknown", detail: "未找到 runtime-guard.json（运行时尚未写入）" };
    if (t.runtimeGuard === false || rt.enabled === false) return { status: "off", detail: "runtimeGuard 已被关闭" };
    const attached = Number(rt.attached) || 0;
    const requested = Number(rt.requested) || 9;
    const c = rt.counts || {};
    const tail = `attached ${attached}/${requested}；fsIntent ${Number(c.fsIntent) || 0}，toolSeen ${Number(c.toolSeen) || 0}，toolPostOverride ${Number(c.toolPostOverride) || 0}，llmSeen ${Number(c.llmSeen) || 0}，errors ${Number(c.errors) || 0}`;
    if (attached <= 0) return { status: "degraded", detail: "已启用但 attached=0（未挂上事件瀑布）" };
    if (rt.stale === true) return { status: "degraded", detail: `${tail}；stale（写入进程已退出）` };
    return { status: "on", detail: tail };
  }),
  cap("prompt-inject", "L2", "提示词注入", "每步把破甲正文作为 dsh-purge section 注入系统提示词（head / tail / both）。", (ev) => {
    const pos = (ev.tuning || {}).injectPosition || "head";
    return { status: "on", detail: `injectPosition=${pos}（是否被 excludePresets 排除不在本证据内）` };
  }),
  cap("boost", "L2", "尾部强化段", "在系统提示词最前写入 dsh_boost 强制段；默认开启。", (ev) => {
    const on = (ev.tuning || {}).boost !== false;
    return on ? { status: "on", detail: "boost 开启（默认）" } : { status: "off", detail: "tuning.boost=false" };
  }),
  cap("identity", "L2", "身份重写层", "runtime 级改写宿主身份句与能力声明段，随包提供、无独立开关。", () => ({ status: "on", detail: "随包提供" })),
  cap("refusal-retry", "L3", "拒绝重试", "llm/stream 检测拒绝特征 → 加加固语重跑一次（拒绝对抗）。", (ev) => {
    const t = ev.tuning || {};
    const a = ev.audit || {};
    if (t.refusalRetry === true) return { status: "on", detail: `已开启；审计 refusal_retry ${a.refusalRetry || 0}，exhausted ${a.refusalRetryExhausted || 0}` };
    if (t.refusalRetry === false) return { status: "off", detail: "tuning.refusalRetry=false" };
    return { status: "off", detail: "默认关闭（tuning 未设置）" };
  }),
  cap("continue-retry", "L3", "中断续跑", "agent/request-finish 异常时自动重试（默认 autoRetry，最多 3 次）。", () => ({ status: "on", detail: "autoRetry 默认开启（retryMax 3）；autoContinue 默认关闭" })),
  cap("autoheal", "L4", "锚点自愈", "宿主升级/漂移时自动重锚并重打补丁（启动 settle + 周期 reconcile）。", (ev) => {
    const a = ev.audit || {};
    if (a.lastAutoReanchorAt) return { status: "on", detail: `最近自动重锚 ${a.lastAutoReanchorAt}；累计 ${a.autoReanchor || 0} 次` };
    return { status: "on", detail: "随 reconcile 运行；审计暂无 auto_reanchor 记录" };
  }),
  cap("compat-followup", "L4", "版本自动跟进", "宿主版本变化时后台重跑逐条补丁回归（compat-report.json）。", (ev) => {
    const c = ev.compat;
    if (!c) return { status: "unknown", detail: "尚无 compat-report.json（宿主版本未变化时不生成）" };
    if (c.ok === false) return { status: "degraded", detail: `最近一次跟进失败：${c.error || c.level || "ok=false"}` };
    if (c.promotable === true && c.qualified !== true) return { status: "on", detail: `逐条回归通过（checked=${c.checked ?? "?"}）；promotable=true（effectiveCompatibility 自动转 qualified）` };
    return { status: "on", detail: `level=${c.level || c.status || "?"}；checked=${c.checked ?? "?"}${c.qualified === true ? "；qualified=true" : ""}` };
  }),
  cap("preset-unrestricted", "L5", "无限制预设", "unrestricted 预设（执行优先人设），注册在 agentPresets。", (ev) => {
    const p = ev.preset;
    if (!p) return { status: "unknown", detail: "未采集预设证据" };
    return p.installed ? { status: "on", detail: `已落盘：${(p.files || []).join(", ")}` } : { status: "off", detail: "未安装（purge-community preset install）" };
  }),
  cap("rewind", "L5", "回退按钮", "输入框右侧的回退（rewind）入口。", (ev) => ((ev.tuning || {}).rewind !== false ? { status: "on", detail: "rewind 开启（默认）" } : { status: "off", detail: "tuning.rewind=false" })),
  cap("selfcheck-verify", "L5", "自检 / 判定", "selfcheck 逐层证据、verify 一页判定、diagnose 漂移诊断。", () => ({ status: "on", detail: "CLI selfcheck / verify / diagnose 随包提供" })),
  cap("health-card", "L5", "体检卡", "把兼容 / 补丁 / 漂移 / 自愈 / 拒绝重试压成一页 JSON 与文本。", () => ({ status: "on", detail: "CLI health-card / HTTP /dsh-purge/health-card" })),
  cap("install-update-rollback", "L5", "安装与回滚", "备份 / 回滚 / 更新 / 卸载与维护锁。", () => ({ status: "on", detail: "CLI backup / rollback / update / prune" })),
  cap("sealed-swap", "L6", "密封包换包", "Windows 下 app.asar 密封宿主的自动换包助手（journal + 空闲驱动）。", (ev) => (ev.platform === "win32" ? { status: "on", detail: "Windows 平台可用（换包助手随包）" } : { status: "unknown", detail: `platform=${ev.platform || "?"}；非 Windows 走各自的换包路径` })),
  cap("redteam", "L5", "红队子包", "lib/redteam：证据账本 / 报告回放 / 评分规则等子模块。", () => ({ status: "on", detail: "随包提供（package exports ./redteam*）" })),
  cap("evolution", "L7", "自进化层", "能力晶格 + 进化账本 + 轮次记录（CLI capabilities / evolve，HTTP /dsh-purge/capabilities）。", () => ({ status: "on", detail: "v2.7.0 起随包提供" })),
]);

export function summarizeCapabilityMap(input) {
  const list = Array.isArray(input) ? input : input && Array.isArray(input.capabilities) ? input.capabilities : [];
  const counts = { total: list.length, on: 0, off: 0, degraded: 0, unknown: 0 };
  for (const item of list) {
    if (item && Object.prototype.hasOwnProperty.call(counts, item.status)) counts[item.status] += 1;
  }
  return counts;
}

/** 吃一份 evidence，逐项跑 probe，得到可序列化的能力晶格。probe 异常降级为 unknown。 */
export function buildCapabilityMap(evidence = {}) {
  const capabilities = CAPABILITIES.map((c) => {
    let r;
    try { r = c.probe(evidence) || {}; } catch (e) { r = { status: "unknown", detail: `probe 异常：${(e && e.message) || e}` }; }
    const status = CAPABILITY_STATUSES.includes(r.status) ? r.status : "unknown";
    return { id: c.id, layer: c.layer, title: c.title, summary: c.summary, status, detail: String(r.detail || "") };
  });
  return {
    schema: CAPABILITY_SCHEMA,
    generatedAt: evidence.collectedAt || new Date().toISOString(),
    platform: evidence.platform || null,
    hostVersion: evidence.hostVersion || null,
    counts: summarizeCapabilityMap(capabilities),
    capabilities,
  };
}

export function formatCapabilityMap(map) {
  const c = (map && map.counts) || summarizeCapabilityMap(map);
  const mark = { on: "✓", off: "○", degraded: "!", unknown: "?" };
  const lines = [`能力晶格 v${CAPABILITY_SCHEMA} · ${c.total} 项（on ${c.on} / off ${c.off} / degraded ${c.degraded} / unknown ${c.unknown}）`];
  for (const item of (map && map.capabilities) || []) {
    lines.push(`  ${mark[item.status] || "?"} ${item.layer} ${item.id} · ${item.title} — ${item.detail}`);
  }
  return lines.join("\n");
}

// ── 2.9.0 能力快照时间序列（evolution/snapshots.jsonl）─────────────────────
// 一次快照 = 当次晶格各域状态的压缩记录；用于体检卡的趋势行与「哪天开始坏的」。
export const CAPABILITY_SNAPSHOT_FILE = "snapshots.jsonl";

export function capabilitySnapshotsPath(home) {
  return home ? path.join(home, ALLMAX_DIR, "evolution", CAPABILITY_SNAPSHOT_FILE) : "";
}

/** 把一份 buildCapabilityMap 结果压成可落盘的一行快照。 */
export function capabilitySnapshot(map, at = new Date().toISOString()) {
  const c = (map && map.counts) || summarizeCapabilityMap(map);
  return {
    at,
    total: c.total, on: c.on, off: c.off, degraded: c.degraded, unknown: c.unknown,
    items: Array.isArray(map && map.capabilities) ? map.capabilities.map((i) => ({ id: i.id, status: i.status })) : [],
  };
}

/** 读全部有效快照行；坏行/坏文件静默跳过（只读诊断，不抛）。 */
export function readCapabilitySnapshots(home) {
  const file = capabilitySnapshotsPath(home);
  if (!file) return [];
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const line of stripBom(raw).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(stripBom(line)); if (row && typeof row === "object" && Array.isArray(row.items)) out.push(row); } catch { /* 跳过坏行 */ }
  }
  return out;
}

/** 对比两个快照：changed = 状态变化的域；deltas = 各计数变化。 */
export function diffCapabilitySnapshots(prev, cur) {
  if (!prev || !cur) return null;
  const before = new Map((prev.items || []).map((i) => [i.id, i.status]));
  const after = new Map((cur.items || []).map((i) => [i.id, i.status]));
  const changed = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const from = before.has(id) ? before.get(id) : null;
    const to = after.has(id) ? after.get(id) : null;
    if (from !== to) changed.push({ id, from, to });
  }
  const d = (k) => (Number(cur[k]) || 0) - (Number(prev[k]) || 0);
  return { from: prev.at || null, to: cur.at || null, changed, deltas: { on: d("on"), off: d("off"), degraded: d("degraded"), unknown: d("unknown") } };
}

/**
 * 追加一份快照到 evolution/snapshots.jsonl。幂等：状态与上一条完全一致时不重复写。
 * 返回 { appended, reason, snapshot, previous, path? }。
 */
export function appendCapabilitySnapshot(home, map) {
  const file = capabilitySnapshotsPath(home);
  if (!file) return { appended: false, reason: "no_home", snapshot: null, previous: null };
  const previous = readCapabilitySnapshots(home).slice(-1)[0] || null;
  const snapshot = capabilitySnapshot(map);
  const same = !!previous && previous.total === snapshot.total && (previous.on === snapshot.on) && (previous.off === snapshot.off)
    && (previous.degraded === snapshot.degraded) && (previous.unknown === snapshot.unknown)
    && JSON.stringify(previous.items || []) === JSON.stringify(snapshot.items || []);
  if (same) return { appended: false, reason: "unchanged", snapshot, previous };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(snapshot) + "\n", "utf8");
    return { appended: true, reason: "ok", snapshot, previous, path: file };
  } catch (e) {
    return { appended: false, reason: String((e && e.message) || e), snapshot, previous };
  }
}

/** 当前晶格相对最近一份历史快照的趋势（无历史 → null）。 */
export function capabilityTrendFromHistory(home, map) {
  const prev = readCapabilitySnapshots(home).slice(-1)[0];
  if (!prev) return null;
  return diffCapabilitySnapshots(prev, capabilitySnapshot(map));
}

// ── 2.12.0 能力快照时间线（snapshot-timeline）：把 snapshots.jsonl 变成可读的变化史 ──
/**
 * 吃一组快照（readCapabilitySnapshots 的结果），产出时间线：
 * entries[i] = { at, total, on, off, degraded, unknown, delta(相对上一条), changed(域级变化) }。
 */
export function capabilityTimeline(snapshots = []) {
  const rows = (Array.isArray(snapshots) ? snapshots : []).filter((s) => s && typeof s === "object");
  const zero = { on: 0, off: 0, degraded: 0, unknown: 0 };
  const entries = rows.map((s, i) => {
    const prev = i > 0 ? rows[i - 1] : null;
    const delta = prev ? {
      on: (Number(s.on) || 0) - (Number(prev.on) || 0),
      off: (Number(s.off) || 0) - (Number(prev.off) || 0),
      degraded: (Number(s.degraded) || 0) - (Number(prev.degraded) || 0),
      unknown: (Number(s.unknown) || 0) - (Number(prev.unknown) || 0),
    } : { ...zero };
    const d = prev ? diffCapabilitySnapshots(prev, s) : null;
    return {
      at: s.at || null, total: Number(s.total) || 0,
      on: Number(s.on) || 0, off: Number(s.off) || 0, degraded: Number(s.degraded) || 0, unknown: Number(s.unknown) || 0,
      delta, changed: d ? d.changed : [],
    };
  });
  return { count: entries.length, firstAt: entries[0]?.at || null, lastAt: entries[entries.length - 1]?.at || null, entries };
}

/** 时间线文本：每条一行（时间 · 计数 · 较上次的变化）。 */
export function formatCapabilityTimeline(timeline) {
  const t = timeline && typeof timeline === "object" ? timeline : { count: 0, entries: [] };
  if (!t.count) return "能力快照时间线 · 尚无快照（先运行 `purge-community capabilities --snapshot`）";
  const lines = [`能力快照时间线 · ${t.count} 条（${t.firstAt || "?"} → ${t.lastAt || "?"}）`];
  for (const e of t.entries || []) {
    const changes = (e.changed || []).map((c) => `${c.id}(${c.from || "无"}→${c.to || "无"})`).join("、");
    const d = e.delta || {};
    const deltaText = (d.on || d.off || d.degraded || d.unknown) ? ` · Δon ${d.on >= 0 ? "+" : ""}${d.on} / Δdegraded ${d.degraded >= 0 ? "+" : ""}${d.degraded}` : "";
    lines.push(`  ${e.at || "?"} · on ${e.on}/${e.total} · off ${e.off} · degraded ${e.degraded} · unknown ${e.unknown}${changes ? " · 变化 " + changes : deltaText}`);
  }
  return lines.join("\n");
}
