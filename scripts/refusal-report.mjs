#!/usr/bin/env node
// 拒绝重试观测：审计部分复用 lib/refusal-report.js（含轮转档，不依赖外部 zstd），
// 会话扫描用纯 Node 多帧 zstd 解压（不再要求系统装 zstd 可执行文件）。
// 只报计数与传输形态，不推算"成功率"。
// 用法：node scripts/refusal-report.mjs [--days 7] [--home <DSH_HOME>] [--sessions] [--no-audit]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REFUSAL_PATTERNS } from "../lib/refusal-retry.js";
import { collectRefusalReport, formatRefusalReport } from "../lib/refusal-report.js";
import { decompressZstdFrames } from "../lib/zstd-frames.js";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const home = opt("home", process.env.DSH_HOME || path.join(os.homedir(), ".dsh"));
const days = Number(opt("days", "7"));
if (!Number.isFinite(days) || days <= 0) {
  console.error("--days 需要正数（天）");
  process.exit(2);
}
const since = Date.now() - days * 86400000;

if (!args.includes("--no-audit")) {
  console.log(formatRefusalReport(collectRefusalReport({ home, days })));
}

function sessionFiles() {
  const root = path.join(home, "sessions");
  if (!fs.existsSync(root)) return [];
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(abs, depth + 1); continue; }
      if (!entry.name.startsWith("session") || !entry.name.endsWith(".jsonl.zstd")) continue;
      try { if (fs.statSync(abs).mtimeMs < since) continue; } catch { continue; }
      out.push(abs);
    }
  };
  walk(root, 0);
  return out;
}

function assistantTexts(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return []; }
  let raw = null;
  try { raw = decompressZstdFrames(buf); } catch { raw = null; }
  if (raw === null) {
    console.error(`跳过 ${path.basename(file)}：当前 Node 没有 zstd 解压能力（需要 ≥22.15）`);
    return [];
  }
  const texts = [];
  for (const line of raw.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type !== "assistant/message") continue;
    const parts = row.data?.message?.content || row.data?.content || [];
    const text = Array.isArray(parts)
      ? parts.filter((p) => p?.type === "text").map((p) => p.text).join("")
      : String(parts || "");
    if (text) texts.push(text);
  }
  return texts;
}

if (args.includes("--sessions")) {
  const files = sessionFiles();
  let answers = 0;
  let refusals = 0;
  const perSession = [];
  for (const file of files) {
    const texts = assistantTexts(file);
    const hit = texts.filter((t) => REFUSAL_PATTERNS.some((re) => re.test(t.slice(0, 600)))).length;
    answers += texts.length;
    refusals += hit;
    if (texts.length) perSession.push({ file: path.basename(path.dirname(file)), answers: texts.length, refusals: hit });
  }
  const rate = answers ? ((refusals / answers) * 100).toFixed(2) : "0.00";
  console.log(`\n会话扫描（最近 ${days} 天 · ${files.length} 个会话）：助手回答 ${answers} 条 · 开头 600 字命中拒绝特征 ${refusals} 条 → 形态比例 ${rate}%（只是字符串特征命中，不代表任务成功率）`);
  for (const s of perSession.filter((x) => x.refusals > 0).slice(-10)) {
    console.log(`  ${s.file}: ${s.refusals}/${s.answers}`);
  }
}
