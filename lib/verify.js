// 2.5.0 原创：一页 verdict（pass / warn / fail 三元证据判定）。
// 把宿主兼容、补丁漂移、自检状态、运行时护栏、维护锁合成一个可自动验收的结论；
// 只读、纯函数、缺证据按未知（warn）处理，不把未知说成通过。

export function evaluateVerify({
  compat = {},
  drift = {},
  patchCounts = {},
  selfcheck = null,
  runtime = null,
  tuning = {},
  lock = null,
} = {}) {
  const checks = [];
  const add = (id, title, status, detail, evidence = null) => checks.push({ id, title, status, detail, evidence });
  const hostVersion = compat && compat.host_version;
  if (!hostVersion) {
    add("host", "宿主定位", "fail", "未定位当前实例的宿主版本（可显式设置 DSH_BASE / PURGE_DSH_CLI）");
  } else if (compat.layout_found === false) {
    add("host", "宿主定位", "fail", `宿主布局未找到：${hostVersion}`);
  } else {
    add("host", "宿主定位", "pass", `DSH ${hostVersion}（prompt ${compat.prompt_version || "?"}）`, compat.host || null);
  }

  if (compat.qualified === true) {
    add("compatibility", "宿主兼容", "pass", `qualified（${compat.level || "qualified"}）`);
  } else if (compat.sealed_host === true) {
    add("compatibility", "宿主兼容", "warn", "密封 asar：补丁需应用并换包后才加载（运行时护栏仍可生效）");
  } else {
    add("compatibility", "宿主兼容", "warn", `level=${compat.level || "unknown"}（未 qualified：宿主未通过逐条回归，按逐条诊断与备份兜底）`);
  }

  const requiredDrift = Array.isArray(drift?.drifted) ? drift.drifted.length : 0;
  const optionalDrift = Array.isArray(drift?.optionalDrift) ? drift.optionalDrift.length : 0;
  const missing = Array.isArray(drift?.missing) ? drift.missing.length : 0;
  const pending = Number(patchCounts?.pending) || 0;
  if (requiredDrift > 0 || missing > 0) {
    add("patches", "宿主补丁", "fail", `必需漂移 ${requiredDrift} 条 · 目标缺失 ${missing} 条`, { requiredDrift, optionalDrift, missing, pending });
  } else if (pending > 0) {
    add("patches", "宿主补丁", "warn", `待应用 ${pending} 条（点一次「应用」并重开）`, { pending, optionalDrift });
  } else {
    add("patches", "宿主补丁", "pass", `applied ${patchCounts?.applied ?? 0} / 共 ${patchCounts?.total ?? "?"} · 必需漂移 0 · 可选漂移 ${optionalDrift}`, { optionalDrift });
  }

  if (selfcheck && typeof selfcheck.state === "string") {
    if (selfcheck.state === "broken") add("selfcheck", "自检层", "fail", "selfcheck state=broken（存在确认故障）", { layers: Array.isArray(selfcheck.layers) ? selfcheck.layers.length : null });
    else if (selfcheck.state === "ok") add("selfcheck", "自检层", "pass", "selfcheck state=ok");
    else add("selfcheck", "自检层", "warn", `selfcheck state=${selfcheck.state}（证据未固定/待应用，不等于故障）`);
  }

  const runtimeOn = tuning?.runtimeGuard !== false;
  if (!runtimeOn) {
    add("runtime", "运行时护栏", "pass", "已按设置关闭（tuning.runtimeGuard=false）");
  } else if (!runtime || typeof runtime !== "object" || runtime.source === "none") {
    add("runtime", "运行时护栏", "warn", "无运行时护栏记录（插件尚未在宿主进程中加载时属正常）");
  } else if (Number(runtime.attached) > 0) {
    add("runtime", "运行时护栏", "pass", `事件 ${runtime.attached}/${runtime.requested ?? "?"} 已挂载（来源 ${runtime.source || "?"}）`, runtime.counts || null);
  } else if (runtime.enabled === false) {
    add("runtime", "运行时护栏", "warn", "落盘记录显示关闭，且当前无存活实例");
  } else {
    const bad = (Array.isArray(runtime.events) ? runtime.events : []).filter((e) => e && !e.ok).map((e) => `${e.event}:${e.reason || "?"}`);
    add("runtime", "运行时护栏", "fail", `已启用但未挂上任何宿主事件${bad.length ? `（${bad.join("；")}）` : ""}`);
  }

  if (lock && typeof lock === "object") {
    if (lock.present === true) {
      const who = lock.owner ? ` pid=${lock.owner.pid ?? "?"} host=${lock.owner.host || "?"}` : "";
      add("lock", "维护锁", "warn", `存在未释放维护锁（guard=${lock.guard === true} legacy=${lock.legacy === true}${who}）`, lock.owner || null);
    } else {
      add("lock", "维护锁", "pass", "无未释放的维护锁");
    }
  }

  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const c of checks) summary[c.status] += 1;
  const verdict = summary.fail > 0 ? "broken" : summary.warn > 0 ? "degraded" : "ready";
  return {
    ok: summary.fail === 0,
    verdict,
    summary,
    checks,
    generatedAt: new Date().toISOString(),
  };
}

export function formatVerifyReport(report) {
  const r = report || {};
  const s = r.summary || { pass: 0, warn: 0, fail: 0 };
  const mark = (st) => (st === "pass" ? "✓" : st === "warn" ? "!" : "✗");
  const lines = [
    `dsh-purge-allmax verify · verdict=${r.verdict || "?"} · ${r.generatedAt || ""}`,
    `  汇总：pass ${s.pass} · warn ${s.warn} · fail ${s.fail}`,
    ...(Array.isArray(r.checks) ? r.checks : []).map((c) => `  ${mark(c.status)} [${c.id}] ${c.title}：${c.detail}`),
  ];
  return lines.join("\n");
}
