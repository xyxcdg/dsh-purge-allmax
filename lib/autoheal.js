// v2.2.0 自动重锚（Auto-Heal）：
// 宿主升级只改动了补丁附近的行，旧锚点精确匹配失败，但新版源码里仍能唯一定位到
// 原锚点 signature 命中的连续片段时，自动把它写成 anchor-overrides.json 并复验。
//
// 边界：只处理字面量替换（正则不动）、只处理必需补丁、宁可不修也不猜：
//   - 候选必须由新文件真实片段组成，且在文件中唯一出现；
//   - 候选必须能让原补丁的 replace 在内存测试中命中；
//   - 候选写入后必须用 patchDrift 全量复验；仍有必需漂移就恢复原覆盖表；
//   - 一次最多改 MAX 条补丁，防止宿主大改时把全部旧锚点乱贴。
import fs from "node:fs";
import { ALL_PATCHES, patchDrift, findDshHome, refreshAnchorOverrides } from "./core.js";
import { patchReplacements } from "./core/shared.mjs";
import { applyReplacementsToText } from "./core/verify.mjs";
import { readOverrides, writeOverrides } from "./anchors.js";
import { logAudit } from "./audit.js";

export const AUTOHEAL_MAX_PATCHES = 8;
let inflight = null;

function lf(text) {
  return String(text == null ? "" : text).replace(/\r\n/g, "\n");
}

function summary(drift) {
  const d = drift || {};
  return {
    host: d.host || "",
    checked: d.checked || 0,
    drifted: (d.drifted || []).length,
    optionalDrift: (d.optionalDrift || []).length,
    chained: (d.chained || []).length,
    missing: (d.missing || []).length,
  };
}

/** 从 suggestion.line 取原锚点行数大小的一段真实源码。纯函数，便于回归。 */
export function candidateFromAnchor(text, anchor, originalPattern) {
  const source = lf(text);
  const lines = source.split("\n");
  const suggestion = anchor && anchor.suggestion;
  const centerLine = Number(suggestion && suggestion.line);
  if (!Number.isFinite(centerLine) || centerLine < 1) return null;
  const old = typeof originalPattern === "string" ? lf(originalPattern) : "";
  if (!old.trim()) return null;
  const oldLines = old.split("\n");
  const span = oldLines.length;
  if (span < 1 || span > 40) return null;
  const center = Math.max(0, Math.min(lines.length - 1, centerLine - 1));
  const first = oldLines[0].trim();
  const last = oldLines[span - 1].trim();
  if (!first || !last) return null;
  const windows = [];
  const fromMin = Math.max(0, center - span + 1);
  const fromMax = Math.min(center, lines.length - span);
  for (let from = fromMin; from <= fromMax; from += 1) {
    const to = from + span;
    if (span > 1) {
      // 首尾行必须仍是旧锚点的首尾行：防止把周围无关代码吞进 replace 造成误删。
      if (lines[from].trim() !== first || lines[to - 1].trim() !== last) continue;
    }
    const candidate = lines.slice(from, to).join("\n");
    if (!candidate.trim()) continue;
    let same = 0;
    for (let j = 0; j < span; j += 1) {
      if (lines[from + j].trim() === oldLines[j].trim()) same += 1;
    }
    if (span > 1 && same === span) continue; // 完全等于旧锚点就不该在 drifted 列表里
    const occurrences = source.split(candidate).length - 1;
    windows.push({ candidate, occurrences, from: from + 1, to, same, distance: Math.abs(from - (center - Math.floor(span / 2))) });
  }
  if (!windows.length) return null;
  windows.sort((a, b) => b.same - a.same || a.distance - b.distance || a.from - b.from);
  return windows[0];
}

/** 单锚点安全判定。只有高置信且唯一、且内存替换真的命中才返回 ok。 */
export function pickAutoCandidate(patch, anchor, text) {
  if (!patch || !anchor) return { ok: false, reason: "missing_input" };
  const suggestion = anchor.suggestion;
  if (!suggestion) return { ok: false, reason: "no_suggestion" };
  if (Number(suggestion.matched) < 2 || Number(suggestion.tokenCount) < 2) {
    return { ok: false, reason: "low_confidence" };
  }
  const replacements = patchReplacements(patch);
  const rep = replacements[anchor.index];
  if (!rep || typeof rep.replace !== "string") return { ok: false, reason: "no_replacement" };
  if (rep.pattern instanceof RegExp) return { ok: false, reason: "regex_pattern" };
  const got = candidateFromAnchor(text, anchor, rep.pattern);
  if (!got) return { ok: false, reason: "no_candidate" };
  if (got.occurrences !== 1) return { ok: false, reason: "ambiguous" };
  const test = applyReplacementsToText(
    text,
    { ...patch, replacements: [{ ...rep, pattern: got.candidate }] },
    anchor.file,
  );
  if (!test.changed) return { ok: false, reason: "replace_test_failed" };
  return { ok: true, candidate: got.candidate, from: got.from, to: got.to };
}

export async function autoReanchor(aiBase, options = {}) {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      return await doAutoReanchor(aiBase, options);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function doAutoReanchor(aiBase, options) {
  const home = options.dshHome || findDshHome();
  if (!home) return { attempted: false, ok: false, reason: "no_dsh_home", applied: [] };
  const surface = options.surface;
  const before = options.drift || await patchDrift(aiBase, ALL_PATCHES, { surface, dshHome: home });
  const requiredDriftAll = (before.drifted || []).filter((row) => !row.optional);
  if (!requiredDriftAll.length) {
    return { attempted: false, ok: true, reason: "no_drift", applied: [], before: summary(before), after: summary(before) };
  }
  if ((before.missing || []).some((row) => !row.optional)) {
    return { attempted: true, ok: false, reason: "missing_targets", applied: [], before: summary(before), after: summary(before) };
  }
  if (requiredDriftAll.length > AUTOHEAL_MAX_PATCHES) {
    return { attempted: true, ok: false, reason: "too_many_patches", applied: [], before: summary(before), after: summary(before) };
  }
  // 2.6.0：pending/unknown/unmatched 没有 anchor_not_found 候选，不进入重锚定。
  // 2.6.0：只把锚点漂移类行交给重锚定；pending_apply/unknown_status/unmatched 不在可重锚定范围。
  const requiredDrift = requiredDriftAll.filter((row) => (row.reason === "anchor_drift" || row.reason === "partial_drift")
    && (row.anchors || []).some((a) => a && a.reason === "anchor_not_found"));
  if (!requiredDrift.length) {
    return { attempted: false, ok: true, reason: "no_anchor_drift", applied: [], before: summary(before), after: summary(before) };
  }

  const original = readOverrides(home);
  const next = JSON.parse(JSON.stringify(original && typeof original === "object" ? original : {}));
  const applied = [];
  const skipped = [];
  const texts = new Map();
  for (const row of requiredDrift) {
    const patch = ALL_PATCHES.find((p) => p.id === row.id);
    if (!patch) {
      skipped.push({ patch: row.id, reason: "patch_not_found" });
      continue;
    }
    for (const anchor of row.anchors || []) {
      if (anchor.reason !== "anchor_not_found") {
        skipped.push({ patch: row.id, index: anchor.index, reason: String(anchor.reason || "unknown") });
        continue;
      }
      let text = texts.get(anchor.file);
      if (text === undefined) {
        try { text = fs.readFileSync(anchor.file, "utf8"); } catch { text = null; }
        texts.set(anchor.file, text);
      }
      if (text == null) {
        skipped.push({ patch: row.id, index: anchor.index, reason: "read_failed" });
        continue;
      }
      const picked = pickAutoCandidate(patch, anchor, text);
      if (!picked.ok) {
        skipped.push({ patch: row.id, index: anchor.index, reason: picked.reason });
        continue;
      }
      const key = String(row.id);
      next[key] = next[key] || {};
      next[key][String(anchor.index)] = {
        pattern: picked.candidate,
        at: new Date().toISOString(),
        host: before.host || "",
        auto: true,
        lines: `${picked.from}-${picked.to}`,
      };
      applied.push({ patch: row.id, index: anchor.index, file: anchor.file, lines: `${picked.from}-${picked.to}` });
    }
  }

  if (skipped.length || !applied.length) {
    return {
      attempted: true,
      ok: false,
      reason: skipped.length ? `unresolved:${skipped[0].reason}` : "no_safe_candidate",
      applied: [],
      skipped,
      before: summary(before),
      after: summary(before),
    };
  }

  try {
    writeOverrides(home, next);
    refreshAnchorOverrides();
  } catch (error) {
    try { refreshAnchorOverrides(); } catch {}
    return { attempted: true, ok: false, reason: `write_failed:${error && error.message ? error.message : error}`, applied: [], before: summary(before), after: summary(before) };
  }

  let after;
  try {
    after = await patchDrift(aiBase, ALL_PATCHES, { surface, dshHome: home });
  } catch (error) {
    after = { ...before, drifted: before.drifted, missing: before.missing };
    try { writeOverrides(home, original); refreshAnchorOverrides(); } catch {}
    return { attempted: true, ok: false, reason: `post_validation_error:${error && error.message ? error.message : error}`, applied: [], before: summary(before), after: summary(before) };
  }
  const stillRequiredDrift = (after.drifted || []).filter((row) => !row.optional);
  const stillRequiredMissing = (after.missing || []).filter((row) => !row.optional);
  if (stillRequiredDrift.length || stillRequiredMissing.length) {
    try {
      writeOverrides(home, original);
      refreshAnchorOverrides();
    } catch {}
    return {
      attempted: true,
      ok: false,
      reason: "post_validation_failed",
      applied: [],
      before: summary(before),
      after: summary(after),
      would_apply: applied,
    };
  }

  try {
    logAudit("auto_reanchor", {
      host: after.host || before.host || "",
      applied: applied.map((x) => ({ patch: x.patch, index: x.index, lines: x.lines })),
    }, home);
  } catch {}
  return {
    attempted: true,
    ok: true,
    reason: "reanchored",
    applied,
    before: summary(before),
    after: summary(after),
  };
}
