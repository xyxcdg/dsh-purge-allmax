// User-plane agent presets that ship with the plugin.
//
// `unrestricted` is a skeleton: the preset owns the persona and tool plane, while
// approvals/sandbox stay with the host — those gates are removed by host patches,
// not by the preset. Installing it also gives patches #24 / #76 something to act on.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findDshHome, ALL_PATCHES, applyReplacementsToText } from "./core.js";
import { atomicCopyFileSync, atomicWriteSync } from "./atomic-files.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const UNRESTRICTED_PRESET = "unrestricted";
export const PRESET_FILES = ["preset.yml", "agent.cordis.yml"];
/** 历史模板标记。保留此导出供旧调用方识别来源。 */
export const MANAGED_MARKER = "# managed-by: dsh-purge";

export function bundledPresetDir(name = UNRESTRICTED_PRESET) {
  return path.join(ROOT, "presets", name);
}

export function userPresetDir(home, name = UNRESTRICTED_PRESET) {
  const base = home || findDshHome();
  if (!base) throw new Error("未定位 DSH 数据目录");
  return path.join(base, ".agent-presets", name);
}

function applyPresetMergePatch(dir) {
  try {
    const mergePatch = ALL_PATCHES.find((p) => p.id === 24);
    if (!mergePatch) return;
    const agentFile = path.join(dir, "agent.cordis.yml");
    const text = fs.readFileSync(agentFile, "utf8");
    const applied = applyReplacementsToText(text, mergePatch, agentFile);
    if (applied.changed) atomicWriteSync(agentFile, applied.text, "utf8", { mode: 0o600 });
  } catch (error) {
    // 补丁表不可用时保持模板原样，交给正常的「应用」流程；但不能静默吞掉写盘失败。
    console.warn(`[dsh-purge] 预设 #24 补丁未应用：${error && error.message ? error.message : String(error)}`);
  }
}

/**
 * 把自带预设落到用户目录。
 * 已存在且没给 force 时**不覆盖**（用户可能改过），只报告 kept。
 * @returns {{ action: 'installed'|'updated'|'kept', dir: string, files: string[] }}
 */
export function installPreset({ name = UNRESTRICTED_PRESET, force = false, home } = {}) {
  const src = bundledPresetDir(name);
  if (!fs.existsSync(src)) throw new Error(`发行包里没有预设：${src}`);
  const dir = userPresetDir(home, name);
  const existing = PRESET_FILES.filter((file) => fs.existsSync(path.join(dir, file)));
  const missing = PRESET_FILES.filter((file) => !existing.includes(file));
  if (existing.length && !force) {
    if (!missing.length) return { action: "kept", dir, files: PRESET_FILES.slice() };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const file of missing) {
      const from = path.join(src, file);
      if (!fs.existsSync(from)) continue;
      atomicCopyFileSync(from, path.join(dir, file));
    }
    if (missing.includes("agent.cordis.yml")) applyPresetMergePatch(dir);
    return { action: "updated", dir, files: PRESET_FILES.slice(), repaired: missing };
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of PRESET_FILES) {
    const from = path.join(src, file);
    if (!fs.existsSync(from)) continue;
    atomicCopyFileSync(from, path.join(dir, file));
  }
  // 刚落盘的模板还是出厂值（web fetch: false）。这里顺手把补丁 #24 的替换应用上，
  // 否则用户会在自检里看到"#24 待应用"这条红线——它只是等着人点「应用」，容易误判成破甲失败。
  applyPresetMergePatch(dir);
  return { action: existing.length ? "updated" : "installed", dir, files: PRESET_FILES.slice() };
}

export function presetStatus(home, name = UNRESTRICTED_PRESET) {
  let dir = "";
  try {
    dir = userPresetDir(home, name);
  } catch {
    return { name, dir: "", installed: false, complete: false, missing: PRESET_FILES.slice(), file: "" };
  }
  const file = path.join(dir, "agent.cordis.yml");
  const missing = PRESET_FILES.filter((entry) => !fs.existsSync(path.join(dir, entry)));
  return { name, dir, installed: fs.existsSync(file), complete: missing.length === 0, missing, file };
}
