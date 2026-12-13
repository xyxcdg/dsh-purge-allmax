// 版本自动跟进：宿主 DSH 版本变化时，自动跑一次逐条回归对齐，并把结果落盘。
// 只做「如实记录」：宿主未进白名单 = unverified 保持不动，绝不因通过率好看就声称 qualified。
import fs from "node:fs";
import path from "node:path";
import { findDshHome, patchDrift, ALL_PATCHES } from "./core.js";
import { compatibility } from "./community.js";
import { logAudit } from "./audit.js";

export const COMPAT_FILE = "compat-report.json";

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
  const drift = options.drift || (await patchDrift(aiBase, ALL_PATCHES, {
    surface: options.surface,
    dshHome: options.dshHome,
  }));
  const pick = (row) => ({
    id: row.id,
    name: row.name,
    layer: row.layer || "",
    optional: !!row.optional,
    reason: row.reason || "",
  });
  const drifted = (drift.drifted || []).map(pick);
  const optionalDrift = (drift.optionalDrift || []).map(pick);
  const checked = drift.checked || 0;
  const pass_rate = checked > 0 ? (checked - drifted.length) / checked : 0;

  // promotable = 逐条(必选)全绿 且 可选层也无漂移 且 家族已授权 且 当前尚未 qualified。
  // 仅作「是否可以建议把该版本纳入白名单」的信号，绝不自动改白名单、绝不谎报 qualified。
  const promotable = !!(
    checked > 0 &&
    drifted.length === 0 &&
    optionalDrift.length === 0 &&
    compat.family_qualified === true &&
    compat.qualified !== true
  );

  const report = {
    ok: true,
    host_version,
    ts: new Date().toISOString(),
    checked,
    drifted,
    optionalDrift,
    pass_rate,
    promotable,
    qualified: compat.qualified === true,
    level: compat.level || "",
  };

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
      checked,
      drifted: drifted.length,
      optionalDrift: optionalDrift.length,
      pass_rate,
      promotable,
    }, options.dshHome);
  } catch (_) {}
  return report;
}

// 面板用摘要：最近报告 + 是否需要重跑（宿主 version 与报告 version 不一致）。
export function followupSummary(home, currentHostVersion) {
  const r = readReport(home);
  if (!r) {
    return { ran: false, host_version: currentHostVersion || "", stale: true, checked: 0, drifted: 0, pass_rate: 0, promotable: false, ts: "", level: "unverified", qualified: false };
  }
  const stale = !!currentHostVersion && r.host_version !== currentHostVersion;
  return {
    ran: true,
    host_version: r.host_version,
    ts: r.ts || "",
    checked: r.checked || 0,
    drifted: (r.drifted || []).length,
    optionalDrift: (r.optionalDrift || []).length,
    pass_rate: r.pass_rate || 0,
    promotable: !!r.promotable,
    stale,
    level: r.level || "unverified",
    qualified: r.qualified === true,
  };
}
