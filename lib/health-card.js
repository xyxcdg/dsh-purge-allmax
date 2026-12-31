// 2.3.0 原创方向：只读「体检卡」。把兼容、补丁、漂移、自愈、拒绝重试压成一页，
// 所有结论都标出证据来源；不把未知/漂移说成健康，也不推算不存在的成功率。
import fs from "node:fs";
import path from "node:path";

const PATCH_BUCKETS = ["applied", "already", "pending", "skipped", "missing_file", "na", "disabled", "pattern_not_found", "drifted", "partial", "unmatched", "unknown"];

export function summarizePatchMap(patchStatus) {
  const counts = Object.fromEntries(PATCH_BUCKETS.map((k) => [k, 0]));
  let total = 0;
  let other = 0;
  for (const value of Object.values(patchStatus || {})) {
    total += 1;
    if (value in counts) counts[value] += 1;
    else other += 1;
  }
  return { total, other, ...counts };
}

/** 从审计行里取自愈相关的最新事实：只报审计真的写过的事件。 */
export function summarizeHealAudit(rows, { days = 7, now = Date.now() } = {}) {
  const since = now - (days > 0 ? days : 7) * 24 * 60 * 60 * 1000;
  const out = {
    lastApplyAt: null,
    lastRevertAt: null,
    lastAutoReanchorAt: null,
    lastCompatFollowupAt: null,
    autoReanchorInWindow: 0,
    autoRepairAppliedInWindow: 0,
    compatFollowupsInWindow: 0,
    compatFailedInWindow: 0,
    compatUnknownInWindow: 0,
    lastCompatFollowup: null,
  };
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.at !== "string") continue;
    const t = Date.parse(row.at);
    if (!Number.isFinite(t)) continue;
    const inWindow = t >= since && t <= now + 5 * 60 * 1000;
    if (row.event === "apply" && (!out.lastApplyAt || row.at > out.lastApplyAt)) out.lastApplyAt = row.at;
    else if (row.event === "revert" && (!out.lastRevertAt || row.at > out.lastRevertAt)) out.lastRevertAt = row.at;
    else if (row.event === "auto_reanchor") {
      if (!out.lastAutoReanchorAt || row.at > out.lastAutoReanchorAt) out.lastAutoReanchorAt = row.at;
      if (inWindow) out.autoReanchorInWindow += 1;
    } else if (row.event === "compat_followup") {
      if (!out.lastCompatFollowupAt || row.at > out.lastCompatFollowupAt) {
        out.lastCompatFollowupAt = row.at;
        out.lastCompatFollowup = {
          at: row.at,
          ok: row.ok === true,
          checked: row.checked ?? null,
          drifted: row.drifted ?? null,
          auto_repaired: row.auto_repaired ?? null,
        };
      }
      if (inWindow) {
        out.compatFollowupsInWindow += 1;
        if (row.ok === false) out.compatFailedInWindow += 1;
        else if (row.ok !== true) out.compatUnknownInWindow += 1;
        if (Number.isFinite(row.auto_repaired)) out.autoRepairAppliedInWindow += row.auto_repaired;
      }
    }
  }
  return out;
}

/**
 * 只读检查维护锁现场：不判断持有者是否存活（那是 acquire 的职责），只报告锁是否存在
 * 与最后写入的归属证据。维护操作被"未释放的锁"卡住时，体检卡要能先说出来。
 */
export function readLockState(home) {
  const out = { present: false, guard: false, legacy: false, owner: null, note: "" };
  if (!home) { out.note = "未定位 DSH_HOME"; return out; }
  const base = path.join(home, "dsh-purge-allmax");
  const guard = path.join(base, "maintenance.guard");
  const legacy = path.join(base, "maintenance.lock");
  try {
    const st = fs.lstatSync(guard);
    if (st.isDirectory()) {
      out.guard = true;
      const names = fs.readdirSync(guard).filter((n) => /^[a-f0-9]{32}\.json$/.test(n));
      if (names.length) {
        try {
          const owner = JSON.parse(fs.readFileSync(path.join(guard, names[0]), "utf8"));
          if (owner && typeof owner === "object") out.owner = { host: owner.host || "", pid: owner.pid ?? null, createdAt: owner.createdAt ?? null };
        } catch { out.note = "锁记录不可读"; }
      } else out.note = "维护目录为空（可能正在收尾）";
    }
  } catch (e) { if (e?.code !== "ENOENT") out.note = `读取维护目录失败：${e.code || e.message}`; }
  try {
    const st = fs.lstatSync(legacy);
    if (st.isFile()) {
      out.legacy = true;
      if (!out.owner) {
        try {
          const owner = JSON.parse(fs.readFileSync(legacy, "utf8"));
          if (owner && typeof owner === "object") out.owner = { host: owner.host || "", pid: owner.pid ?? null, createdAt: owner.createdAt ?? null };
        } catch { /* 旧版文本锁，无 JSON 归属 */ }
      }
    }
  } catch (e) { if (e?.code !== "ENOENT") out.note = out.note || `读取旧锁失败：${e.code || e.message}`; }
  out.present = out.guard || out.legacy;
  return out;
}

/**
 * 纯函数：输入已经读取好的证据，输出结构化体检卡。缺失输入按空处理并进 advisories。
 */
export function buildHealthCard({
  version = "unknown",
  generatedAt = new Date().toISOString(),
  compat = {},
  drift = {},
  patchCounts = {},
  tuning = {},
  refusal = {},
  heal = {},
  lock = {},
  runtime = {},
  capability = null,
  capabilityTrend = null,
} = {}) {
  const driftRequired = (drift.drifted || []).length;
  const driftOptional = (drift.optionalDrift || []).length;
  const driftMissing = (drift.missing || []).length;
  const driftChained = (drift.chained || []).length;
  const pending = patchCounts.pending || 0;
  const advisories = [];
  // 2.9.0 能力晶格摘要（计数 + 需关注项 + 与上一份快照的趋势）；缺数据 → null，不编造。
  const cap = (() => {
    if (!capability || typeof capability !== "object") return null;
    const c = capability.counts || capability;
    const total = Number(c.total) || 0;
    if (!total) return null;
    const list = Array.isArray(capability.capabilities) ? capability.capabilities : Array.isArray(capability.items) ? capability.items : [];
    const attention = list.filter((i) => i && i.status && i.status !== "on").map((i) => ({ id: i.id, status: i.status }));
    return {
      total, on: Number(c.on) || 0, off: Number(c.off) || 0, degraded: Number(c.degraded) || 0, unknown: Number(c.unknown) || 0,
      attention,
      trend: capabilityTrend && typeof capabilityTrend === "object" ? capabilityTrend : null,
    };
  })();
  if (compat.qualified !== true) advisories.push(`兼容等级=${compat.level || "unknown"}（不是 qualified）`);
  if (driftRequired > 0) advisories.push(`必需补丁漂移 ${driftRequired} 条`);
  if (driftMissing > 0) advisories.push(`目标缺失 ${driftMissing} 条`);
  if (pending > 0) advisories.push(`待应用 ${pending} 条`);
  if ((patchCounts.unmatched || 0) > 0) advisories.push(`补丁 unmatched ${patchCounts.unmatched} 条（严格目标未匹配，不等于已生效）`);
  if ((patchCounts.unknown || 0) > 0) advisories.push(`补丁状态 unknown ${patchCounts.unknown} 条（无法确认已生效）`);
  if (tuning.refusalRetry === true && (refusal.counts?.refusal_retry_exhausted || 0) > 0) {
    advisories.push(`窗口内 refusal_retry_exhausted ${refusal.counts.refusal_retry_exhausted} 次（模型重试到上限仍拒绝，按原样放出）`);
  }
  if (tuning.refusalRetry !== true) advisories.push("refusalRetry 未开启（模型拒绝不会自动重试）");
  if ((heal.compatFailedInWindow || 0) > 0) advisories.push(`窗口内 compat_followup 未通过 ${heal.compatFailedInWindow} 次`);
  if ((heal.compatUnknownInWindow || 0) > 0) advisories.push(`窗口内 compat_followup 结果未知 ${heal.compatUnknownInWindow} 次（旧版审计未记录 ok）`);
  if (lock.present) {
    const who = lock.owner ? ` pid=${lock.owner.pid ?? "?"} host=${lock.owner.host || "?"}` : "";
    advisories.push(`存在未释放的维护锁（guard=${lock.guard === true} legacy=${lock.legacy === true}${who}）：backup/rollback/prune 可能被阻断，确认对应维护进程已退出后再重试`);
  }
  if (lock.note && (lock.present || !/未定位/.test(lock.note))) advisories.push(`维护锁状态：${lock.note}`);
  const runtimeSource = runtime && typeof runtime === "object" ? String(runtime.source || "") : "";
  if (tuning.runtimeGuard !== false && runtimeSource && runtimeSource !== "none") {
    const attached = Number(runtime.attached) || 0;
    const requested = Number(runtime.requested) || 0;
    const errors = Number(runtime.counts?.errors) || 0;
    if (attached === 0) {
      advisories.push(`运行时护栏已启用但未挂上宿主事件（attached=0，来源 ${runtimeSource}）`);
    } else if (requested > 0 && attached < requested) {
      advisories.push(`运行时护栏只挂上 ${attached}/${requested} 个宿主事件（来源 ${runtimeSource}）`);
    }
    if (errors > 0) advisories.push(`运行时护栏累计错误 ${errors} 次（来源 ${runtimeSource}）`);
  }
  if (cap && cap.degraded > 0) {
    advisories.push(`能力晶格 degraded ${cap.degraded} 项：${cap.attention.filter((x) => x.status === "degraded").map((x) => x.id).join("、")}`);
  }
  return {
    generatedAt,
    version,
    host: {
      version: compat.host_version || "unknown",
      prompt_version: compat.prompt_version || "unknown",
      level: compat.level || "unknown",
      qualified: compat.qualified === true,
      sealed_host: compat.sealed_host === true,
      runtime_supported: compat.runtime_supported === true,
    },
    patches: patchCounts,
    capability: cap,
    drift: { required: driftRequired, optional: driftOptional, missing: driftMissing, chained: driftChained },
    tuning: {
      boost: tuning.boost === true,
      refusalRetry: tuning.refusalRetry === true,
      injectPosition: tuning.injectPosition || "head",
    },
    refusal: {
      days: refusal.days ?? null,
      counts: refusal.counts || {},
      exhaustionShare: refusal.exhaustionShare ?? 0,
      recoveredAfterRetry: refusal.recoveredAfterRetry || 0,
      replayAfterRetry: refusal.replayAfterRetry || 0,
      failedAfterRetry: refusal.failedAfterRetry || 0,
      lastRetryAt: refusal.lastRetryAt || null,
      lastExhaustedAt: refusal.lastExhaustedAt || null,
    },
    heal: {
      lastApplyAt: heal.lastApplyAt || null,
      lastRevertAt: heal.lastRevertAt || null,
      lastAutoReanchorAt: heal.lastAutoReanchorAt || null,
      autoReanchorInWindow: heal.autoReanchorInWindow || 0,
      autoRepairAppliedInWindow: heal.autoRepairAppliedInWindow || 0,
      lastCompatFollowup: heal.lastCompatFollowup || null,
    },
    lock: {
      present: lock.present === true,
      guard: lock.guard === true,
      legacy: lock.legacy === true,
      owner: lock.owner || null,
      note: lock.note || "",
    },
    runtime: {
      source: runtime.source || "none",
      enabled: runtime.enabled === true,
      attached: Number(runtime.attached) || 0,
      requested: Number(runtime.requested) || 0,
      stale: runtime.stale === true,
      counts: runtime.counts || {},
    },
    advisories,
  };
}

export function formatHealthCard(card) {
  const c = card;
  const p = c.patches || {};
  const lines = [
    `dsh-purge-allmax ${c.version} 体检卡 · ${c.generatedAt}`,
    `  宿主：DSH ${c.host.version}（prompt ${c.host.prompt_version}） · 等级 ${c.host.level} · qualified=${c.host.qualified} · sealed=${c.host.sealed_host}`,
    `  补丁：共 ${p.total ?? "?"} · applied ${p.applied ?? 0} · already ${p.already ?? 0} · pending ${p.pending ?? 0} · skipped ${p.skipped ?? 0} · na ${p.na ?? 0} · disabled ${p.disabled ?? 0} · missing_file ${p.missing_file ?? 0} · drifted ${p.drifted ?? 0} · pattern_not_found ${p.pattern_not_found ?? 0} · partial ${p.partial ?? 0} · 其它 ${p.other ?? 0}`,
    `  漂移：必需 ${c.drift.required} · 可选 ${c.drift.optional} · 目标缺失 ${c.drift.missing} · 链式 ${c.drift.chained}`,
    `  开关：boost=${c.tuning.boost} · refusalRetry=${c.tuning.refusalRetry} · injectPosition=${c.tuning.injectPosition}`,
    `  拒绝重试（最近 ${c.refusal.days ?? "?"} 天）：触发 ${c.refusal.counts?.refusal_retry ?? 0} · 耗尽 ${c.refusal.counts?.refusal_retry_exhausted ?? 0} · 空流 ${c.refusal.counts?.empty_retry ?? 0} · 重试后恢复 ${c.refusal.recoveredAfterRetry ?? 0}`,
    `  维护锁：${c.lock?.present ? `存在（guard=${c.lock.guard} · legacy=${c.lock.legacy}${c.lock.owner ? ` · pid=${c.lock.owner.pid} host=${c.lock.owner.host}` : ""}）` : "无"}${c.lock?.note ? " · " + c.lock.note : ""}`,
    `  运行时护栏：来源 ${c.runtime?.source || "none"} · 事件 ${c.runtime?.attached ?? 0}/${c.runtime?.requested ?? 0} · 工具拦截 ${c.runtime?.counts?.toolSeen ?? 0}（改写 allow ${c.runtime?.counts?.toolOverride ?? 0}） · 提问自动答 ${c.runtime?.counts?.questionAnswered ?? 0}`,
    `  自愈：auto_reanchor ${c.heal.autoReanchorInWindow} 次（窗口内） · compat自动修复补丁 ${c.heal.autoRepairAppliedInWindow} 条 · 最近 apply ${c.heal.lastApplyAt || "（无）"}`,
    c.advisories.length ? `  注意：\n    - ${c.advisories.join("\n    - ")}` : "  注意：无",
  ];
  if (c.capability) {
    const cap = c.capability;
    const att = (cap.attention || []).map((x) => `${x.id}(${x.status})`).join("、");
    let trend = "";
    if (cap.trend) {
      const t = cap.trend;
      const changes = (t.changed || []).map((x) => `${x.id}(${x.from || "无"}→${x.to || "无"})`).join("、");
      trend = ` · 趋势：较 ${t.from || "上次"} ${changes ? "变化 " + changes : "无变化"}`;
    }
    lines.splice(4, 0, `  能力晶格：${cap.total} 项 · on ${cap.on} · off ${cap.off} · degraded ${cap.degraded} · unknown ${cap.unknown}${att ? " · 需关注 " + att : ""}${trend}`);
  }
  return lines.join("\n");
}
