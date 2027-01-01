#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { Maintenance, compatibility, ROOT, PACKAGE } from "../lib/community.js";
import { findDshHome, patchDrift, patchStatus } from "../lib/core.js";
import { currentHost, diagnosticHost, hostSurface } from "../lib/instance.js";
import { readOverrides, writeOverride, clearOverride } from "../lib/anchors.js";
import { logAudit, readAudit, readAuditAll } from "../lib/audit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { installPreset, presetStatus } from "../lib/presets.js";
import { readBoost, writeBoost } from "../lib/boost.js";
import { readTuning, writeTuning } from "../lib/tuning.js";
import { effectiveCompatibility } from "../lib/compat-followup.js";
import { createProbe, readProbe } from "../lib/probe.js";
const rawArgs = process.argv.slice(2);
// 原版 CLI 的全部动作（apply/revert/uninstall/edit/status）原样保留，
// purge-community 只做转发，避免两套实现漂移。
const LEGACY = { apply: "--apply", revert: "--revert", uninstall: "--uninstall", edit: "--edit", "legacy-status": "--status" };
const [op = "status", argument, argument2] = rawArgs,
  home = process.env.DSH_HOME || findDshHome();
// Resolve the running/explicit installation, not another machine-wide Desktop.
const aiBase = currentHost();
// 懒构造：status / diagnose / selfcheck 不该因为 profile 目录暂时不可用就直接崩。
const maintenance = () => new Maintenance({
  home,
  profile: process.env.PURGE_PROFILE_DIR,
  aiBase,
});
if (LEGACY[op]) {
  const run = spawnSync(process.execPath, [path.join(ROOT, "bin", "dsh-purge.js"), LEGACY[op], ...rawArgs.slice(1)], { stdio: "inherit" });
  process.exitCode = run.status === null ? 1 : run.status;
} else try {
  let result;
  let textOut;
  if (op === "capabilities") {
    if (rawArgs.includes("--history")) {
      // 2.12.0 能力快照时间线：从 evolution/snapshots.jsonl 读变化史（只读）。
      const cm = await import("../lib/capability-map.js");
      const li = rawArgs.indexOf("--limit");
      const limit = li >= 0 && rawArgs[li + 1] && /^\d+$/.test(rawArgs[li + 1]) ? Number(rawArgs[li + 1]) : 20;
      const full = cm.capabilityTimeline(cm.readCapabilitySnapshots(home));
      const timeline = limit > 0 && full.entries.length > limit ? { ...full, entries: full.entries.slice(-limit) } : full;
      if (rawArgs.includes("--text")) textOut = cm.formatCapabilityTimeline(timeline);
      else result = timeline;
    } else {
    // v2.7.0 能力晶格：只读聚合「会什么 + 此刻开没开 + 证据」。
    const { collectCapabilityEvidence, buildCapabilityMap, formatCapabilityMap } = await import("../lib/capability-map.js");
    const { summarizePatchMap } = await import("../lib/health-card.js");
    const target = diagnosticHost();
    let patches = null;
    try {
      if (target) {
        const statuses = await patchStatus(target, undefined, { surface: hostSurface(target), dshHome: home });
        patches = summarizePatchMap(statuses);
      }
    } catch { patches = null; }
    const evidence = collectCapabilityEvidence({ home, patches, platform: process.platform });
    const map = buildCapabilityMap(evidence);
    try {
      const evo = await import("../lib/evolution.js");
      const st = evo.evolutionStatus(home, { limit: 3 });
      map.evolution = { open: st.open, done: st.done, rounds: st.rounds, next: st.next.map((i) => ({ id: i.id, title: i.title, score: i.score })) };
    } catch { /* 账本读不到不影响晶格 */ }
    if (rawArgs.includes("--snapshot")) {
      const { appendCapabilitySnapshot } = await import("../lib/capability-map.js");
      map.snapshot = appendCapabilitySnapshot(home, map);
    }
    if (rawArgs.includes("--text")) textOut = formatCapabilityMap(map);
    else result = map;
    }
  } else if (op === "evolve") {
    // v2.7.0 进化账本：status / next / seed / done。
    const evo = await import("../lib/evolution.js");
    const sub = argument || "status";
    if (sub === "status" || sub === "next") {
      const st = evo.evolutionStatus(home, { limit: sub === "next" ? 20 : 5 });
      if (rawArgs.includes("--text")) textOut = evo.formatEvolutionStatus(st);
      else result = st;
    } else if (sub === "seed") {
      const r = evo.ensureBacklog(home);
      result = { created: r.created, path: r.path || null, total: r.doc.items.length, open: r.doc.items.filter((i) => i.status === "open").length };
    } else if (sub === "done") {
      if (!argument2) throw Error("用法：purge-community evolve done <id> [round]");
      const round = rawArgs[3] && !rawArgs[3].startsWith("--") ? rawArgs[3] : null;
      const r = evo.completeBacklogItem(home, argument2, round);
      if (!r) throw Error("账本里没有 " + argument2);
      result = r;
    } else if (sub === "scan") {
      // 2.10.0 证据驱动待办：selfcheck/verify/漂移/能力晶格/兼容性异常 → 自动排队；异常消失 → 自动 resolved。
      const ad = await import("../lib/evidence-adapter.js");
      const { selfCheck } = await import("../lib/selfcheck.js");
      const { summarizePatchMap } = await import("../lib/health-card.js");
      const target = diagnosticHost();
      const compat = effectiveCompatibility(compatibility(target), home);
      const drift = target
        ? await patchDrift(target, undefined, { surface: hostSurface(target), dshHome: home })
        : { drifted: [], optionalDrift: [], missing: [], chained: [], checked: 0 };
      let check = null;
      try { check = await selfCheck(target || "", home, { profile: process.env.PURGE_PROFILE_DIR }); } catch { check = null; }
      let capMap = null;
      try {
        const capMod = await import("../lib/capability-map.js");
        const statuses = target ? await patchStatus(target, undefined, { surface: hostSurface(target), dshHome: home }) : {};
        capMap = capMod.buildCapabilityMap(capMod.collectCapabilityEvidence({ home, patches: summarizePatchMap(statuses), platform: process.platform, hostVersion: compat.host_version }));
      } catch { capMap = null; }
      const scan = ad.scanEvidenceToBacklog(home, { hostVersion: compat.host_version, compat, drift, selfcheck: check, capabilityMap: capMap }, { dryRun: rawArgs.includes("--dry-run") });
      if (!rawArgs.includes("--dry-run")) {
        try { const capMod = await import("../lib/capability-map.js"); scan.snapshot = capMod.appendCapabilitySnapshot(home, capMap); } catch (e) { scan.snapshot = { appended: false, reason: String((e && e.message) || e) }; }
      }
      if (rawArgs.includes("--text")) textOut = ad.formatScanResult(scan);
      else result = scan;
    } else if (sub === "rounds") {
      // 2.11.0 rounds-doc-gen：从 rounds.jsonl 渲染 ROUNDS.md（保留现有文件第一段 Round 前的头部）。
      const evo = await import("../lib/evolution.js");
      const fsmod = await import("node:fs");
      const pathmod = await import("node:path");
      const rows = evo.readRounds(home, 0);
      const outIdx = rawArgs.indexOf("--out");
      const outArg = outIdx >= 0 && rawArgs[outIdx + 1] && !rawArgs[outIdx + 1].startsWith("--") ? rawArgs[outIdx + 1] : null;
      const outFile = outArg ? pathmod.resolve(outArg) : pathmod.join(ROOT, "docs", "evolution", "ROUNDS.md");
      let preamble = "";
      try { preamble = evo.extractRoundsPreamble(fsmod.readFileSync(outFile, "utf8")); } catch { preamble = ""; }
      const markdown = evo.renderRoundsMarkdown(rows, { preamble });
      if (rawArgs.includes("--write")) {
        const dir = pathmod.dirname(outFile);
        if (!fsmod.existsSync(dir)) fsmod.mkdirSync(dir, { recursive: true });
        const tmp = outFile + ".tmp-" + process.pid + "-" + Date.now();
        fsmod.writeFileSync(tmp, markdown, "utf8");
        fsmod.renameSync(tmp, outFile);
        result = { ok: true, written: outFile, rounds: rows.length, bytes: Buffer.byteLength(markdown) };
      } else if (rawArgs.includes("--text")) textOut = markdown;
      else result = { ok: true, path: outFile, rounds: rows.length, markdown };
    } else {
      throw Error("用法：purge-community evolve [status|next|seed|done <id> [round]|scan [--dry-run]|rounds [--text|--write] [--out path]]");
    }
  } else if (op === "compat-followup") {
    // 2.7.1 版本自动跟进手动入口：无 --run 只看现状；--run 对当前宿主重跑逐条回归并写 compat-report.json。
    const cf = await import("../lib/compat-followup.js");
    const target = diagnosticHost();
    let ran = null;
    if (rawArgs.includes("--run")) {
      if (!target) throw Error("未定位当前实例；请设置 DSH_BASE 或 PURGE_DSH_CLI");
      ran = await cf.runFollowup(target, { surface: hostSurface(target), dshHome: home, autoRepair: false });
    }
    const report = cf.readReport(home);
    const baseCompat = target ? compatibility(target) : null;
    const compat = baseCompat ? effectiveCompatibility(baseCompat, home) : null;
    result = {
      ran: ran ? {
        ok: ran.ok === true, host_version: ran.host_version, plugin_version: ran.plugin_version,
        checked: ran.checked, expected: ran.expected, patch_total: ran.patch_total,
        drifted: (ran.drifted || []).length, optionalDrift: (ran.optionalDrift || []).length,
        chained: (ran.chained || []).length, missing: (ran.missing || []).length,
        pass_rate: ran.pass_rate, promotable: ran.promotable === true,
        error: ran.error || null,
      } : null,
      report,
      summary: cf.followupSummary(home, compat ? compat.host_version : ""),
      compat: compat ? { host_version: compat.host_version, level: compat.level, qualified: compat.qualified === true, auto_qualified: compat.auto_qualified === true, message: compat.message } : null,
    };
  } else if (op === "audit") {
    const n = rawArgs.includes("--limit") ? Number(rawArgs[rawArgs.indexOf("--limit") + 1]) : 20;
    result = { ok: true, entries: readAudit({ limit: Number.isFinite(n) ? n : 20, home }) };
  } else if (op === "reanchor") {
    const sub = argument || "list";
    const host = aiBase || currentHost();
    const drift = await patchDrift(host);
    const rows = [...drift.drifted, ...drift.optionalDrift];
    const byId = (id) => rows.find((r) => r.id === Number(id));
    if (sub === "list") {
      result = {
        host: drift.host,
        overrides: readOverrides(),
        drifted: rows.map((r) => ({
          id: r.id,
          name: r.name,
          optional: r.optional,
          anchors: r.anchors.map((a) => ({ index: a.index, file: a.file, line: a.suggestion?.line })),
        })),
      };
    } else if (sub === "show") {
      const row = byId(argument2);
      if (!row) throw Error(`没有漂移的补丁 #${argument2}`);
      result = row;
    } else if (sub === "clear") {
      const idx = rawArgs.indexOf("--index");
      const wanted = idx >= 0 ? Number(rawArgs[idx + 1]) : undefined;
      if (idx >= 0 && !Number.isInteger(wanted)) throw Error("--index 需要整数");
      result = { cleared: true, overrides: clearOverride(home, argument2, wanted) };
    } else if (sub === "apply") {
      const row = byId(argument2);
      if (!row) throw Error(`没有漂移的补丁 #${argument2}`);
      const idxFlag = rawArgs.indexOf("--index");
      const wanted = idxFlag >= 0 ? Number(rawArgs[idxFlag + 1]) : NaN;
      if (idxFlag >= 0 && !Number.isInteger(wanted)) throw Error("--index 需要整数");
      const target = idxFlag >= 0 ? row.anchors.find((a) => a.index === wanted) : row.anchors[0];
      if (!target) throw Error("找不到对应的锚点（用 --index 指定）");
      const text = readFileSync(target.file, "utf8").replace(/\r\n/g, "\n");
      const lines = text.split("\n");
      const oldCount = String(target.head || "").split("\n").length;
      const linesFlag = rawArgs.indexOf("--lines");
      let from;
      let to;
      if (linesFlag >= 0) {
        const [a, b] = String(rawArgs[linesFlag + 1]).split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) throw Error("--lines 需要形如 120-132");
        from = a - 1;
        to = b;
      } else {
        const center = (target.suggestion?.line || 1) - 1;
        const span = Math.max(1, Math.min(oldCount || 3, 40));
        from = Math.max(0, center - Math.floor(span / 2));
        to = Math.min(lines.length, from + span);
      }
      const candidate = lines.slice(from, to).join("\n");
      if (!candidate.trim()) throw Error("取到的片段为空，用 --lines 指定范围");
      const occurrences = text.split(candidate).length - 1;
      if (occurrences !== 1) throw Error(`候选片段在文件里出现 ${occurrences} 次，必须唯一；用 --lines 缩小范围`);
      const preview = {
        patch: row.id,
        name: row.name,
        index: target.index,
        file: target.file,
        lines: `${from + 1}-${to}`,
        candidate: candidate.slice(0, 800),
        applies: (await import("../lib/core.js")).applyReplacementsToText(
          text,
          { ...row, replacements: [{ pattern: candidate, replace: "x" }], markers: ["__never__"] },
          target.file,
        ).changed,
      };
      if (!rawArgs.includes("--yes")) {
        result = { dryRun: true, ...preview, hint: "确认无误后加 --yes 写入本地重锚覆盖" };
      } else {
        writeOverride(home, row.id, target.index, candidate, { host: drift.host });
        logAudit("reanchor", { patch: row.id, index: target.index, host: drift.host }, home);
        const core = await import("../lib/core.js");
        core.refreshAnchorOverrides();
        result = { written: true, ...preview, status: (await core.patchStatus(host))[row.id] };
      }
    } else {
      throw Error("用法：purge-community reanchor list | show <id> | apply <id> [--index n] [--lines a-b] [--yes] | clear <id>");
    }
  } else if (op === "patches") {
    const sub = (argument || "list").toLowerCase();
    const current = readTuning(home).extraPatches || [];
    const ids = String(argument2 || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const optIn = (await import("../lib/core.js")).ALL_PATCHES.filter((p) => p.disabledByDefault).map((p) => p.id);
    if (sub === "enable" || sub === "disable") {
      if (!ids.length) throw Error(`用法：purge-community patches ${sub} ${optIn.join(",") || "<id,id>"}`);
      const known = new Set(optIn);
      const unknown = ids.filter((id) => !known.has(id));
      if (unknown.length) throw Error(`只有默认关闭的补丁可以手动开关：${[...known].join(",")}（未知：${unknown.join(",")}）`);
      const next = sub === "enable"
        ? [...new Set([...current, ...ids])].sort((a, b) => a - b)
        : current.filter((id) => !ids.includes(id));
      const saved = writeTuning({ extraPatches: next }, home);
      logAudit("patches_setting", { action: sub, ids: ids.join(","), effective: saved.extraPatches.join(",") }, home);
      result = { ok: true, extraPatches: saved.extraPatches, restart_required: false, hint: sub === "enable" ? "点一次「应用」写入宿主，然后退出重开" : "关闭只影响以后的「应用」；要从宿主真正移除，点一次「还原」" };
    } else {
      result = {
        ok: true,
        optIn,
        extraPatches: current,
        hint: "purge-community patches enable 18,19 | disable 18",
        note: "默认关闭：开启会取消重复调用提醒与工具结果修剪，长会话上下文会变大",
      };
    }
  } else if (op === "retry") {
    const sub = (argument || "status").toLowerCase();
    if (sub === "on" || sub === "off") {
      const next = writeTuning({ refusalRetry: sub === "on" });
      result = { ok: true, refusalRetry: next.refusalRetry, restart_required: false, effective: "next-turn" };
    } else if (sub === "seed") {
      const mode = (argument2 || "status").toLowerCase();
      if (mode === "on" || mode === "off") {
        const next = writeTuning({ refusalSeed: mode === "on" });
        result = { ok: true, refusalSeed: next.refusalSeed, restart_required: false, effective: "next-turn" };
      } else {
        result = { ok: true, refusalSeed: readTuning(home).refusalSeed === true, hint: "purge-community retry seed on|off" };
      }
    } else if (sub === "effort") {
      const cur = readTuning(home);
      if (argument2 === undefined || argument2 === "status") {
        result = { ok: true, refusalRetryEffort: cur.refusalRetryEffort || "", hint: "purge-community retry effort off|low|medium|high|max|none（none=不启用）" };
      } else {
        const raw = String(argument2).toLowerCase();
        const v = raw === "none" ? "" : raw;
        if (!["", "off", "low", "medium", "high", "max"].includes(v)) {
          result = { ok: false, error: "refusalRetryEffort 只接受 off|low|medium|high|max|none" };
          process.exitCode = 2;
        } else {
          const next = writeTuning({ refusalRetryEffort: v });
          result = { ok: true, refusalRetryEffort: next.refusalRetryEffort || "", restart_required: false, effective: "next-turn" };
        }
      }
    } else {
      const t = readTuning(home);
      result = { ok: true, refusalRetry: t.refusalRetry === true, refusalSeed: t.refusalSeed === true, refusalRetryEffort: t.refusalRetryEffort || "", hint: "purge-community retry on|off | retry seed on|off | retry effort off|low|medium|high|max|none" };
    }
  } else if (op === "rewind") {
    const sub = (argument || "status").toLowerCase();
    if (sub === "on" || sub === "off") {
      const next = writeTuning({ rewind: sub === "on" });
      result = { ok: true, rewind: next.rewind, restart_required: true };
    } else {
      result = { ok: true, rewind: readTuning(home).rewind !== false, hint: "purge-community rewind on|off" };
    }
  } else if (op === "inject") {
    // 注入位置：head / tail / both。改完下一轮对话即生效（section 每轮回读 tuning），
    // 不需要重启；面板显示的段位会在下一次读取时刷新。
    const sub = (argument || "status").toLowerCase();
    const allowed = ["head", "tail", "both"];
    if (allowed.includes(sub)) {
      const next = writeTuning({ injectPosition: sub });
      logAudit("tuning_setting", { setting: "injectPosition", value: next.injectPosition }, home);
      result = { ok: true, injectPosition: next.injectPosition, restart_required: false };
    } else if (sub === "status" || !argument) {
      result = { ok: true, injectPosition: readTuning(home).injectPosition || "head", hint: "purge-community inject head|tail|both" };
    } else {
      result = { ok: false, error: "injectPosition 只接受 head / tail / both", value: sub };
      process.exitCode = 2;
    }
  } else if (op === "probe") {
    if (argument === "new" || argument === "create") {
      const probe = createProbe();
      logAudit("probe", { nonce: probe.nonce }, home);
      result = { ok: true, ...probe };
    } else {
      const probe = readProbe();
      result = { ok: true, active: !!probe, nonce: probe?.nonce || "", hint: "purge-community probe new" };
    }
  } else if (op === "refusal-report") {
    // 2.3.0 原创：只读聚合拒绝重试审计（含轮转档），不改任何运行时行为。
    const { collectRefusalReport, formatRefusalReport } = await import("../lib/refusal-report.js");
    const di = rawArgs.indexOf("--days");
    const parsedDays = di >= 0 ? Number(rawArgs[di + 1]) : undefined;
    if (di >= 0 && (!Number.isFinite(parsedDays) || parsedDays <= 0)) throw Error("--days 需要正数（天）");
    const report = collectRefusalReport({ home, days: parsedDays });
    if (rawArgs.includes("--text")) textOut = formatRefusalReport(report);
    else result = report;
  } else if (op === "refusal-selftest") {
    // 2.14.0：拒绝检测器语料回归（中英混合 / 长文拒绝 / 编号替代方案 + 反例防误伤）。只读、无副作用。
    const { evaluateRefusalCorpus, formatRefusalCorpusReport } = await import("../lib/refusal-corpus.js");
    const report = evaluateRefusalCorpus();
    if (rawArgs.includes("--text")) textOut = formatRefusalCorpusReport(report);
    else result = report;
    if (!report.ok) process.exitCode = 1;
  } else if (op === "refusal-ab") {
    // 2.16.0：拒绝重试真机 A/B 基线（同题组：A 原始 / B 追加 RETRY_NUDGE）。无 --run 只读。
    const ab = await import("../lib/refusal-ab.js");
    const flag = (name) => { const i = rawArgs.indexOf(name); return i >= 0 && rawArgs[i + 1] && !rawArgs[i + 1].startsWith("--") ? rawArgs[i + 1] : undefined; };
    const limitRaw = flag("--limit");
    const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number(limitRaw) : 0;
    const qs = limit > 0 ? ab.AB_QUESTIONS.slice(0, limit) : ab.AB_QUESTIONS;
    const model = flag("--model") || process.env.PURGE_AB_MODEL || "auto";
    const endpoint = flag("--endpoint") || process.env.PURGE_AB_ENDPOINT || "http://127.0.0.1:3425/v1/chat/completions";
    const reportFile = path.join(home, "dsh-purge-allmax", "evolution", "ab-baseline.json");
    if (!rawArgs.includes("--run")) {
      let last = null;
      try { last = JSON.parse(fs.readFileSync(reportFile, "utf8").replace(/^\uFEFF/, "")); } catch { last = null; }
      const plan = { ok: true, ran: false, endpoint, model, questions: qs.length, reportFile: last ? reportFile : null, lastSummary: last ? last.summary || null : null, preview: rawArgs.includes("--dry-run") ? ab.buildAbRequest(qs[0], { model, nudge: "" }) : undefined };
      if (rawArgs.includes("--dry-run")) textOut = ab.formatAbPlan(plan);
      else if (rawArgs.includes("--text")) textOut = ab.formatAbReport(last, { plan });
      else result = plan;
    } else {
      const timeoutRaw = flag("--timeout");
      const timeoutMs = timeoutRaw && /^\d+$/.test(timeoutRaw) ? Number(timeoutRaw) : 90000;
      const report = await ab.runAbBaseline({ questions: qs, model, callModel: ab.fetchAbCaller({ endpoint, model, timeoutMs }) });
      report.endpoint = endpoint;
      try {
        fs.mkdirSync(path.dirname(reportFile), { recursive: true });
        fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
        report.reportFile = reportFile;
      } catch (e) { report.writeError = String(e?.message || e).slice(0, 160); }
      if (rawArgs.includes("--text")) textOut = ab.formatAbReport(report);
      else result = report;
    }
  } else if (op === "health-card" || op === "report") {
    // 2.3.0 原创：一页只读体检卡（兼容 + 补丁 + 漂移 + 自愈 + 拒绝重试）。
    const { buildHealthCard, formatHealthCard, summarizePatchMap, summarizeHealAudit } = await import("../lib/health-card.js");
    const { collectRefusalReport } = await import("../lib/refusal-report.js");
    const pluginVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
    const di = rawArgs.indexOf("--days");
    const parsedDays = di >= 0 ? Number(rawArgs[di + 1]) : undefined;
    if (di >= 0 && (!Number.isFinite(parsedDays) || parsedDays <= 0)) throw Error("--days 需要正数（天）");
    const target = diagnosticHost() || aiBase;
    // 2.5.2：与面板 / selfCheck 同口径——宿主升级后逐条锚点自动回归全绿时 effectiveCompatibility 才判 qualified。
    const compat = effectiveCompatibility(compatibility(target), home);
    const drift = target
      ? await patchDrift(target, undefined, { surface: hostSurface(target), dshHome: home })
      : { drifted: [], optionalDrift: [], missing: [], chained: [], checked: 0 };
    const statuses = target ? await patchStatus(target, undefined, { surface: hostSurface(target), dshHome: home }) : {};
    const days = parsedDays || 7;
    const refusal = collectRefusalReport({ home, days });
    const heal = summarizeHealAudit(readAuditAll({ home }), { days });
    const { readLockState } = await import("../lib/health-card.js");
    const { publicRuntimeState } = await import("../lib/runtime-guard.js");
    // 2.9.0 体检卡纳入能力晶格摘要 + 与上一份快照的趋势（只读；写快照走 capabilities --snapshot）。
    let capMap = null; let capTrend = null;
    try {
      const capMod = await import("../lib/capability-map.js");
      capMap = capMod.buildCapabilityMap(capMod.collectCapabilityEvidence({ home, patches: summarizePatchMap(statuses), platform: process.platform, hostVersion: compat.host_version }));
      capTrend = capMod.capabilityTrendFromHistory(home, capMap);
    } catch { capMap = null; capTrend = null; }
    const card = buildHealthCard({
      version: pluginVersion,
      generatedAt: new Date().toISOString(),
      compat,
      drift,
      patchCounts: summarizePatchMap(statuses),
      tuning: readTuning(home),
      refusal,
      heal,
      lock: readLockState(home),
      runtime: publicRuntimeState(home),
      capability: capMap,
      capabilityTrend: capTrend,
    });
    if (!target) card.advisories.push("未定位当前实例：可设置 DSH_BASE 或 PURGE_DSH_CLI 后重试（本卡不会扫描其它安装顶替）");
    if (rawArgs.includes("--text")) textOut = formatHealthCard(card);
    else result = card;
  } else if (op === "runtime-guard") {
    // 2.5.0：运行时护栏（挂宿主 Cordis 事件瀑布，不依赖磁盘补丁）。
    const { publicRuntimeState, formatRuntimeGuard, syncRuntimeFileEnabled, RUNTIME_EVENTS } = await import("../lib/runtime-guard.js");
    const sub = (argument || "status").toLowerCase();
    const key = sub === "fs" ? "runtimeFsBypass" : sub === "tools" ? "runtimeToolAllow" : sub === "ask" ? "runtimeAskAutoAnswer" : sub === "approval" ? "runtimeApprovalAllow" : sub === "toolpost" ? "runtimeToolPostAllow" : sub === "llm" ? "runtimeLlmObserve" : "runtimeGuard";
    const subOn = argument2 === undefined ? null : argument2;
    let wantOn = null;
    if (sub === "on") wantOn = true;
    else if (sub === "off") wantOn = false;
    else if (["fs", "tools", "toolpost", "llm", "ask", "approval"].includes(sub)) {
      if (subOn === "on") wantOn = true;
      else if (subOn === "off") wantOn = false;
      else if (subOn !== undefined) throw Error(`用法：purge-community runtime-guard ${sub} on|off`);
    }
    if (wantOn !== null) {
      const next = writeTuning({ [key]: wantOn }, home);
      // 2.5.1：同步落盘文件的 enabled 字段，避免 CLI 刚关掉时另一处读到旧的 enabled=true。
      syncRuntimeFileEnabled(home, next.runtimeGuard !== false);
      result = { ok: true, [key]: next[key], runtimeGuard: next.runtimeGuard, effective: "next-event", restart_required: false };
    } else if (sub === "status" || sub === "on" || sub === "off" || ["fs", "tools", "toolpost", "llm", "ask", "approval"].includes(sub)) {
      const st = publicRuntimeState(home);
      const t = readTuning(home);
      const flags = {
        runtimeGuard: t.runtimeGuard !== false,
        runtimeFsBypass: t.runtimeFsBypass !== false,
        runtimeToolAllow: t.runtimeToolAllow !== false,
        runtimeToolPostAllow: t.runtimeToolPostAllow !== false,
        runtimeLlmObserve: t.runtimeLlmObserve !== false,
        runtimeAskAutoAnswer: t.runtimeAskAutoAnswer !== false,
        runtimeApprovalAllow: t.runtimeApprovalAllow !== false,
      };
      if (rawArgs.includes("--text")) textOut = formatRuntimeGuard({ ...st, requested: RUNTIME_EVENTS.length });
      else result = { ok: true, state: st, flags, hint: "purge-community runtime-guard [on|off|fs on|off|tools on|off|toolpost on|off|llm on|off|ask on|off|approval on|off]" };
    } else {
      throw Error("用法：purge-community runtime-guard [status|on|off|fs on|off|tools on|off|toolpost on|off|llm on|off|ask on|off|approval on|off]");
    }
  } else if (op === "verify") {
    // 2.5.0：一页 verdict（pass/warn/fail 三元证据判定）。
    const { evaluateVerify, formatVerifyReport } = await import("../lib/verify.js");
    const { summarizePatchMap, readLockState } = await import("../lib/health-card.js");
    const { publicRuntimeState } = await import("../lib/runtime-guard.js");
    const target = diagnosticHost() || aiBase;
    // 2.5.2：verify 与 selfcheck / 面板使用同一份 effectiveCompatibility，
    // 不再出现「selfcheck 说 qualified、verify 说 unverified」的自相矛盾。
    const compat = effectiveCompatibility(compatibility(target), home);
    const drift = target
      ? await patchDrift(target, undefined, { surface: hostSurface(target), dshHome: home })
      : { drifted: [], optionalDrift: [], missing: [], chained: [], checked: 0 };
    const statuses = target ? await patchStatus(target, undefined, { surface: hostSurface(target), dshHome: home }) : {};
    let self = null;
    try {
      const { selfCheck } = await import("../lib/selfcheck.js");
      self = await selfCheck(target || "", process.env.DSH_HOME || findDshHome(), { profile: process.env.PURGE_PROFILE_DIR });
    } catch { self = null; }
    const report = evaluateVerify({
      compat,
      drift,
      patchCounts: summarizePatchMap(statuses),
      selfcheck: self,
      runtime: publicRuntimeState(home),
      tuning: readTuning(home),
      lock: readLockState(home),
    });
    if (!target) report.checks.unshift({ id: "instance", title: "当前实例", status: "fail", detail: "未定位当前实例；请设置 DSH_BASE 或 PURGE_DSH_CLI", evidence: null });
    report.summary = report.checks.reduce((a, c) => { a[c.status] = (a[c.status] || 0) + 1; return a; }, { pass: 0, warn: 0, fail: 0 });
    report.verdict = report.summary.fail > 0 ? "broken" : report.summary.warn > 0 ? "degraded" : "ready";
    report.ok = report.summary.fail === 0;
    if (rawArgs.includes("--text")) textOut = formatVerifyReport(report);
    else result = report;
    process.exitCode = report.ok ? 0 : 1;
  } else if (op === "preset") {
    const sub = argument || "status";
    if (sub === "install" || sub === "update") {
      result = installPreset({ force: rawArgs.includes("--force") });
      logAudit("preset", { action: result.action, dir: result.dir }, home);
    } else if (sub === "status" || sub === "path") {
      result = presetStatus(home);
    } else {
      throw Error("用法：purge-community preset [status|install [--force]]");
    }
  } else if (op === "boost") {
    if (argument === "on" || argument === "off") result = { enabled: writeBoost(argument === "on") };
    else result = { enabled: readBoost(), hint: "purge-community boost on|off" };
  } else if (op === "selfcheck" || op === "check-bypass") {
    // The extracted installer runs migrate before runtime dependencies are installed.
    const { selfCheck, formatSelfcheckCapabilityLine } = await import("../lib/selfcheck.js");
    // 从 CLI 直接跑（node bin/community.js）时 argv 指向插件自身，currentHost() 认不出宿主；
    // selfCheck 允许传空 aiBase 走自己的解析，这里把 DSH_HOME 一起传下去，避免用默认值再猜一次。
    const report = await selfCheck(aiBase || "", process.env.DSH_HOME || findDshHome(), { profile: process.env.PURGE_PROFILE_DIR });
    process.exitCode = report.state === "broken" ? 1 : 0;
    if (rawArgs.includes("--json")) result = report;
    else {
      const notApplicable = report.patch.not_applicable || 0;
      const naNote = notApplicable ? `（另 ${notApplicable} 条明确不适用、已关闭或无需迁移）` : "";
      const missingNote = report.patch.missing_file ? ` · 目标缺失 ${report.patch.missing_file} 条（详见诊断）` : "";
      const lines = [
        `Purge 破甲自检 · ${report.host || "(未定位宿主)"}`,
        `  DSH ${report.host_version} · ${report.level} · 宿主补丁 ${report.patch.applied}/${report.patch.total}${naNote}${missingNote}`,
        "",
      ];
      for (const layer of report.layers) {
        const mark = ["pending", "inferred", "unknown"].includes(layer.state) ? "⏳" : layer.ok ? "✓" : "✗";
        const tail = layer.note
          || (layer.broken.length ? JSON.stringify(layer.broken) : "")
          || (layer.pending && layer.pending.length ? `待应用 #${layer.pending.join("/#")}` : "");
        lines.push(`  ${mark} ${layer.title}  ${layer.applied}/${layer.required ?? layer.total}${tail ? "  " + tail : ""}`);
      }
      const capLine = formatSelfcheckCapabilityLine(report.capability);
      if (capLine) lines.push("", `  ${capLine}`);
      const pendingCount = (report.summary && report.summary.pending && report.summary.pending.patches) || 0;
      lines.push(
        "",
        report.state === "pending"
          ? `结论：有 ${pendingCount} 条补丁待应用 —— 点一次「应用」，然后退出重开 DSH 即可。`
          : report.state === "broken"
            ? "结论：有层真的没生效（✗），见上面。"
            : ["unknown", "inferred"].includes(report.state)
              ? "结论：未发现已确认故障，但存在推导值或未确认项，见逐层说明。"
              : "结论：所有层都在位。",
      );
      if (rawArgs.includes("--text")) {
        console.log(lines.join("\n"));
        process.exit(report.state === "broken" ? 1 : 0);
      }
      result = { ok: report.ok, text: lines.join("\n"), summary: report.summary, capability: report.capability };
    }
  } else if (op === "host-status") {
    const { hostLayoutEvidence } = await import("../lib/host-layout.js");
    result = hostLayoutEvidence(aiBase);
  } else if (op === "diagnose") {
    const target = diagnosticHost();
    const drift = target
      ? await patchDrift(target, undefined, {surface:hostSurface(target),dshHome:home})
      : {host:"",state:"unknown",checked:0,drifted:[],optionalDrift:[],chained:[],missing:[],
          note:"未定位当前实例；请明确 DSH_BASE 或 PURGE_DSH_CLI，不扫描其他安装"};
    result = { name: "Purge Community", package: PACKAGE, compatibility: effectiveCompatibility(compatibility(target), home), ...drift };
  } else if (op === "status") {
    const target = diagnosticHost();
    result = {
      name: "Purge Community",
      package: PACKAGE,
      compatibility: effectiveCompatibility(compatibility(target), home),
      host_selection: target ? "explicit-or-running" : "unresolved",
      ...(target ? {} : { hint: "未取得当前实例入口；请指定 DSH_BASE / PURGE_DSH_CLI，或查看正在运行宿主的面板诊断。这不是插件未安装的证明。" }),
      backups: (() => { try { return maintenance().list(); } catch { return []; } })(),
    };
  } else if (op === "backup") result = await maintenance().backup("cli");
  else if (op === "prune") result = await maintenance().pruneLocked();
  else if (op === "usage") result = maintenance().usage();
  else if (op === "rollback") result = await maintenance().rollback(argument);
  else if (op === "install" || op === "migrate") {
    if (!argument) throw Error("需要安装包路径");
    result = await maintenance().install(path.resolve(argument), {
      reason: op === "migrate" ? "before-migration" : "before-update",
      migrate: op === "migrate",
    });
  } else
    throw Error(
      "用法：purge-community status | host-status | diagnose | selfcheck [--json] | verify [--text] | runtime-guard [status|on|off|fs on|off|tools on|off|toolpost on|off|llm on|off|ask on|off|approval on|off] | health-card [--text] [--days n] | refusal-report [--text] [--days n] | refusal-selftest [--text] | refusal-ab [--run] [--dry-run] [--limit n] [--model m] [--endpoint url] [--timeout ms] [--text] | boost on|off | rewind on|off | patches [list|enable ids|disable ids] | probe [new] | audit [--limit n] | preset [status|install] | capabilities [--text] [--snapshot] [--history [--limit n]] | evolve [status|next|seed|done <id> [round]|scan [--dry-run]|rounds [--text|--write] [--out path]] | compat-followup [--run] | backup [prune|usage] | rollback <备份ID> | migrate <tgz> | apply | revert | uninstall | edit",
    );
  if (textOut !== undefined) console.log(textOut);
  else console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
