// 版本自动跟进：宿主 DSH 版本变化时，自动跑一次逐条回归对齐，并把结果落盘。
// 「版本通过」由这里的逐条回归结果动态决定（不写死版本号、不靠手工白名单）：
// 必需项全绿 => 该宿主版本判为已回归验证；报告过期或任一必需项漂移/缺失 => 维持 unverified。
import fs from "node:fs";
import path from "node:path";
import { findDshHome, patchDrift, patchAppliesHere, ALL_PATCHES } from "./core.js";
import { compatibility } from "./community.js";
import { logAudit } from "./audit.js";
import { autoReanchor } from "./autoheal.js";

export const COMPAT_FILE = "compat-report.json";

let __pluginVersion = "";
function pluginVersion() {
  if (!__pluginVersion) {
    try {
      __pluginVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "";
    } catch (_) {
      __pluginVersion = "";
    }
  }
  return __pluginVersion;
}

// 与 tuning.js 同构：找 dsh home 下的 dsh-purge 目录；home 为空返回 ""。
export function reportPath(home) {
  const base = home || findDshHome();
  return base ? path.join(base, "dsh-purge", COMPAT_FILE) : "";
}

function readJson(file) {
  if (!file) return null;
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/^[\uFEFF\u200B]+/, "");
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

// 落盘用「写临时文件再 rename」，避免半截文件被读到。
function writeJsonAtomic(file, obj) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now();
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

// 读最近一次报告（面板/诊断用）；没有就返回 null。
export function readReport(home) {
  return readJson(reportPath(home));
}

// 跑一次版本回归对齐：比对当前宿主 version 与逐条 patch drift，落一份报告。
// aiBase = 宿主安装根（与 core.gatherState 的 state.ai_base 同义）。
export async function runFollowup(aiBase, options = {}) {
  if (!aiBase) {
    return { ok: false, error: "no_ai_base", host_version: "", checked: 0, drifted: [], optionalDrift: [], pass_rate: 0 };
  }
  const compat = compatibility(aiBase);
  const host_version = compat.host_version || "";
  const driftOptions = {
    surface: options.surface,
    dshHome: options.dshHome,
  };
  let drift = options.drift || (await patchDrift(aiBase, ALL_PATCHES, driftOptions));
  let autoRepair = null;
  if (!options.drift && options.autoRepair === true && compat.sealed_host !== true && compat.layout_found === true
    && (drift.drifted || []).some((row) => !row.optional)) {
    try {
      autoRepair = await autoReanchor(aiBase, { ...driftOptions, drift });
      if (autoRepair && autoRepair.attempted && autoRepair.ok) {
        drift = await patchDrift(aiBase, ALL_PATCHES, driftOptions);
      }
    } catch (error) {
      autoRepair = {
        attempted: true,
        ok: false,
        reason: String(error && error.message ? error.message : error),
        applied: [],
      };
    }
  }
  const pick = (row) => ({
    id: row.id,
    name: row.name,
    layer: row.layer || "",
    optional: !!row.optional,
    reason: row.reason || "",
  });
  const drifted = (drift.drifted || []).map(pick);
  const optionalDrift = (drift.optionalDrift || []).map(pick);
  // chained/missing 也必须进报告并参与 promotable 判定：前者=前置补丁还没落地，
  // 后者=必需补丁的目标文件不存在。旧实现只看 drifted，会把这两类未通过项漏掉。
  const chained = (drift.chained || []).map(pick);
  const missing = (drift.missing || []).map(pick);
  const checked = drift.checked || 0;
  const expected = ALL_PATCHES.filter((p) => patchAppliesHere(p, options.surface)).length;
  const pass_rate = checked > 0 ? (checked - drifted.length) / checked : 0;

  // promotable = 必需补丁逐条全绿（无 drifted/chained/missing）且 家族已授权 且 当前尚未 qualified。
  // 可选补丁的漂移不算回归失败：0.3.x 上 #91（cookie 名忽略端口）是旧宿主专用补丁，
  // #54/#76 是 silentWhenMissing 的软补丁——它们在新宿主上本来就锚不到。旧条件要求
  // optionalDrift === 0，导致 0.3.0-rc.1/rc.2/rc.3 实测 pass_rate=1 却永远 promotable=false，
  // 「版本自动跟进」的晋升信号永远发不出来。可选漂移仍如实写进报告供人查看，但不阻塞晋升。
  // 仅作「是否可以纳入白名单」的信号，绝不自动改白名单、绝不谎报 qualified。
  const promotable = !!(
    checked > 0 &&
    checked === expected &&
    drifted.length === 0 &&
    chained.length === 0 &&
    missing.length === 0 &&
    compat.runtime_supported === true &&
    compat.family_qualified === true &&
    compat.sealed_host === false &&
    compat.layout_found === true &&
    compat.qualified !== true
  );

  const report = {
    ok: true,
    host_version,
    ts: new Date().toISOString(),
    plugin_version: pluginVersion(),
    patch_total: ALL_PATCHES.length,
    expected,
    checked,
    drifted,
    optionalDrift,
    chained,
    missing,
    pass_rate,
    promotable,
    qualified: compat.qualified === true,
    level: compat.level || "",
  };
  if (autoRepair) {
    report.auto_repair = {
      attempted: autoRepair.attempted === true,
      ok: autoRepair.ok === true,
      reason: autoRepair.reason || "",
      applied: (autoRepair.applied || []).map((x) => ({ patch: x.patch, index: x.index, lines: x.lines || "" })),
      before: autoRepair.before || null,
      after: autoRepair.after || null,
    };
  }

  const file = reportPath(options.dshHome);
  if (file) {
    try {
      writeJsonAtomic(file, report);
    } catch (e) {
      report.write_error = String(e);
    }
  }
  try {
    logAudit("compat_followup", {
      host_version,
      // 2.6.0：体检卡按 ok 统计失败跟进；只有报告可晋升/已合格才算成功跟随。
      ok: report.ok === true && !report.write_error && (report.promotable === true || report.qualified === true),
      checked,
      drifted: drifted.length,
      optionalDrift: optionalDrift.length,
      chained: chained.length,
      missing: missing.length,
      pass_rate,
      promotable,
      auto_repaired: (autoRepair && autoRepair.applied ? autoRepair.applied.length : 0),
    }, options.dshHome);
  } catch (_) {}
  return report;
}

// 面板用摘要：最近报告 + 是否需要重跑（宿主 version 与报告 version 不一致）。
export function followupSummary(home, currentHostVersion) {
  const r = readReport(home);
  if (!r) {
    return { ran: false, ok: false, host_version: currentHostVersion || "", stale: true, checked: 0, expected: 0, patch_total: 0, plugin_version: "", drifted: 0, optionalDrift: 0, chained: 0, missing: 0, pass_rate: 0, promotable: false, ts: "", level: "unverified", qualified: false };
  }
  const stale = !!currentHostVersion && r.host_version !== currentHostVersion;
  return {
    ran: true,
    ok: r.ok === true,
    host_version: r.host_version,
    ts: r.ts || "",
    checked: r.checked || 0,
    expected: r.expected ?? r.checked ?? 0,
    patch_total: r.patch_total || 0,
    plugin_version: r.plugin_version || "",
    drifted: (r.drifted || []).length,
    optionalDrift: (r.optionalDrift || []).length,
    chained: (r.chained || []).length,
    missing: (r.missing || []).length,
    pass_rate: r.pass_rate || 0,
    promotable: !!r.promotable,
    stale,
    level: r.level || "unverified",
    qualified: r.qualified === true,
  };
}

// 版本通过状态：报告 = 当前宿主版本 且 必需项逐条全绿（promotable）=> qualified。
// 不写死版本号、不靠手工白名单 —— 新版本（含大版本）第一次跑出全绿报告即自动转绿。
// 报告过期（host_version 对不上）或任一必需项不为空 => 原样返回，绝不虚报。
export function effectiveCompatibility(compat, home) {
  if (!compat || compat.qualified === true) return compat;
  if (
    compat.runtime_supported !== true ||
    compat.family_qualified !== true ||
    compat.sealed_host !== false ||
    compat.layout_found !== true
  ) return compat;
  let s;
  try { s = followupSummary(home, compat.host_version); } catch (_) { return compat; }
  const version = pluginVersion();
  const clean =
    s.ok === true &&
    s.checked > 0 &&
    s.expected === s.checked &&
    s.patch_total === ALL_PATCHES.length &&
    !!version &&
    s.plugin_version === version &&
    s.drifted === 0 &&
    s.chained === 0 &&
    s.missing === 0 &&
    s.pass_rate === 1 &&
    s.promotable === true;
  if (!s.ran || s.stale || !clean) return compat;
  return {
    ...compat,
    qualified: true,
    level: "qualified",
    auto_qualified: true,
    kernel: { ...(compat.kernel || {}), qualified: true },
    message: `DSH ${compat.host_version}：逐条补丁锚点自动回归通过（检查 ${s.checked} 项，必需漂移 0 项），可直接应用；写入前自动备份。`,
  };
}
