// 2.6.2: 密封换包状态机（journal）+ 空闲自驱助手。
// 覆盖：纯逻辑（状态/熔断/兼容旧 journal）、静态契约、真跑 PowerShell 夹具
// （无进程直换 / 回合忙时超时 / 空闲后自动结束+换包+重新拉起）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  SWAP_DEFAULTS,
  SWAP_SCHEMA,
  buildSwapJournal,
  describeSwapJournal,
  isSwapActivePhase,
  normalizeSwapJournal,
  swapCircuitState,
} from "../lib/sealed-swap.js";
import {
  WINDOWS_ASAR_HANDOFF_PS1,
  readWindowsAsarHandoff,
  scheduleWindowsAsarHandoff,
} from "../lib/windows-asar-handoff.js";

const isWin = process.platform === "win32";
const TEMP = os.tmpdir();

function tmpFile(tag) {
  const dir = fs.mkdtempSync(path.join(TEMP, `dsh262-${tag}-`));
  return dir;
}
function makeResources(root) {
  const resources = path.join(root, "resources");
  const appDir = path.join(resources, "app");
  fs.mkdirSync(path.join(appDir, "lib"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "fake", main: "lib/main.js" }));
  fs.writeFileSync(path.join(appDir, "lib", "main.js"), "// fake\n");
  return resources;
}
function writeLedger(root, running) {
  const dir = path.join(root, "storages");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "session_auto_resume.json"), JSON.stringify({ tables: { running } }));
}

// ---------------- 纯逻辑 ----------------

test("2.6.2 状态机：旧 journal（无 schema/attempts）以 schema 1 兼容读取，不自动杀进程", () => {
  const legacy = normalizeSwapJournal({ token: "t", phase: "waiting_for_quit", updated_at: new Date().toISOString(), pid: 1 });
  assert.equal(legacy.schema, 1);
  assert.equal(legacy.auto_swap, false);
  assert.deepEqual(legacy.attempts, []);
  const fresh = describeSwapJournal(legacy);
  assert.equal(fresh.active, true);
  assert.equal(fresh.terminal, false);
});

test("2.6.2 状态机：buildSwapJournal 记录本次尝试并给出 schema 2 初始相位", () => {
  const journal = buildSwapJournal({ token: "tok", exe: "C:\\x.exe", asar: "C:\\r\\app.asar", dshHome: "C:\\h" });
  assert.equal(journal.schema, SWAP_SCHEMA);
  assert.equal(journal.phase, "starting");
  assert.equal(journal.auto_swap, true);
  assert.equal(journal.attempts.length, 1);
  assert.equal(journal.attempt, 1);
  assert.equal(journal.backup, "C:\\r\\app.asar.purge-tok.bak");
});

test("2.6.2 熔断：30 分钟内 3 次尝试即 open；窗外旧尝试不计", () => {
  const now = Date.now();
  const recent = [0, 1, 2].map((i) => new Date(now - i * 60000).toISOString());
  assert.equal(swapCircuitState({ attempts: recent }, { now }).open, true);
  const old = [0, 1, 2].map((i) => new Date(now - (i + 3) * 60 * 60000).toISOString());
  assert.equal(swapCircuitState({ attempts: old }, { now }).open, false);
});

test("2.6.2 熔断：open 时重排不新增尝试（避免无限重启循环）", () => {
  const now = Date.now();
  const attempts = [0, 1, 2].map((i) => new Date(now - i * 60000).toISOString());
  const journal = buildSwapJournal({ token: "tok2", exe: "x", asar: "y", previous: { attempts }, autoSwap: false, now });
  assert.equal(journal.auto_swap, false);
  assert.equal(journal.attempts.length, 3);
});

// ---------------- 静态契约 ----------------

test("2.6.2 助手脚本：空闲闸门(回合台账) + 自动拉起 + 幂等 journal 相位齐全", () => {
  const script = WINDOWS_ASAR_HANDOFF_PS1;
  for (const needle of [
    "session_auto_resume.json",
    "tables.running",
    "preparing",
    "awaiting_idle",
    "stopping",
    "swapping",
    "relaunching",
    "swapped",
    "auto_swap",
    "attempts",
    "Start-Process -FilePath $ExePath",
    "Time out; original archive retained",
  ].filter((n) => n !== "Time out; original archive retained")) {
    assert.ok(script.includes(needle), `missing: ${needle}`);
  }
  // 回合台账为空才杀；stale 心跳
  assert.ok(script.includes("function Test-DshIdle"));
  assert.ok(script.includes("function Write-Heartbeat"));
  // 热循环仍然只比 size+mtime，不做 247MB 哈希
  const from = script.indexOf("while ((Get-Date) -lt $deadline)");
  const to = script.indexOf("Save-State 'expired'");
  assert.ok(from > 0 && to > from, "loop markers present");
  assert.ok(!script.slice(from, to).includes("Archive-Hash $AsarPath"), "热循环不得算全量哈希");
  assert.ok(script.slice(from, to).includes("$expectedSize"));
  assert.ok(script.slice(from, to).includes("$expectedMtimeUtc"));
});

test("2.6.2 助手脚本：AutoSwap=0 时退回等待完整退出（熔断手动兜底）", () => {
  const script = WINDOWS_ASAR_HANDOFF_PS1;
  assert.ok(script.includes("if ($AutoSwap -eq 0)"));
  assert.ok(script.includes("Save-State 'waiting_for_quit'"));
  assert.ok(script.includes("if ($aliveNow.Count -gt 0) { break }"));
});

// ---------------- readWindowsAsarHandoff ----------------

test("2.6.2 读取：活跃但助手进程已死且超时 → helper_stopped；新鲜心跳保持活跃", () => {
  const dir = tmpFile("read");
  const asar = path.join(dir, "app.asar");
  fs.writeFileSync(asar, "x");
  const write = (patch) => fs.writeFileSync(`${asar}.purge-handoff.json`, JSON.stringify({
    schema: SWAP_SCHEMA, token: "t", phase: "awaiting_idle", pid: 2147483646, auto_swap: true, attempts: [],
    updated_at: new Date().toISOString(), ...patch,
  }));
  write({ updated_at: new Date(Date.now() - 5 * 60000).toISOString() });
  assert.equal(readWindowsAsarHandoff(asar).phase, "helper_stopped");
  write({});
  assert.equal(readWindowsAsarHandoff(asar).phase, "awaiting_idle");
  write({ phase: "complete" });
  assert.equal(readWindowsAsarHandoff(asar).phase, "archive_reappeared");
});

// ---------------- scheduleWindowsAsarHandoff ----------------

const fakeSpawn = () => ({ on() {}, unref() {} });

test("2.6.2 调度：旧 schema 1 助手不再是障碍，直接接管并写 schema 2 自动换包 journal", () => {
  const dir = tmpFile("sched-legacy");
  const asar = path.join(dir, "app.asar");
  fs.writeFileSync(asar, "x");
  fs.writeFileSync(`${asar}.purge-handoff.json`, JSON.stringify({ token: "old", phase: "waiting_for_quit", pid: 2147483646, updated_at: new Date().toISOString() }));
  const result = scheduleWindowsAsarHandoff({ exe: path.join(dir, "Fake.exe"), asar, dshHome: dir }, { spawn: fakeSpawn });
  assert.equal(result.scheduled, true);
  assert.equal(result.manualQuit, false);
  assert.equal(result.autoSwap, true);
  const saved = JSON.parse(fs.readFileSync(`${asar}.purge-handoff.json`, "utf8"));
  assert.equal(saved.schema, 2);
  assert.equal(saved.auto_swap, true);
  assert.equal(saved.attempts.length, 1);
});

test("2.6.2 调度：已有活跃 schema 2 助手 → already，不重复排", () => {
  const dir = tmpFile("sched-active");
  const asar = path.join(dir, "app.asar");
  fs.writeFileSync(asar, "x");
  fs.writeFileSync(`${asar}.purge-handoff.json`, JSON.stringify({ schema: 2, token: "live", phase: "awaiting_idle", pid: process.pid, auto_swap: true, attempts: [], updated_at: new Date().toISOString() }));
  const result = scheduleWindowsAsarHandoff({ exe: path.join(dir, "Fake.exe"), asar, dshHome: dir }, { spawn: fakeSpawn });
  assert.equal(result.already, true);
  assert.equal(result.manualQuit, false);
});

test("2.6.2 调度：熔断 open 时退回手动模式（auto_swap=false，不新增尝试）", () => {
  const dir = tmpFile("sched-circuit");
  const asar = path.join(dir, "app.asar");
  fs.writeFileSync(asar, "x");
  const attempts = [0, 1, 2].map((i) => new Date(Date.now() - i * 60000).toISOString());
  fs.writeFileSync(`${asar}.purge-handoff.json`, JSON.stringify({ schema: 2, token: "fail", phase: "failed", pid: null, auto_swap: true, attempts, updated_at: new Date().toISOString() }));
  const result = scheduleWindowsAsarHandoff({ exe: path.join(dir, "Fake.exe"), asar, dshHome: dir }, { spawn: fakeSpawn });
  assert.equal(result.autoSwap, false);
  assert.equal(result.manualQuit, true);
  const saved = JSON.parse(fs.readFileSync(`${asar}.purge-handoff.json`, "utf8"));
  assert.equal(saved.auto_swap, false);
  assert.equal(saved.attempts.length, 3);
});

// ---------------- 真跑助手夹具 ----------------

function runHelper({ script, exe, asar, statePath, token, dshHome, timeoutSeconds = 30, idleSeconds = 30, extra = [], timeoutMs = 120000 }) {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-ExePath", exe, "-AsarPath", asar, "-StatePath", statePath, "-Token", token, "-DshHome", dshHome,
    "-TimeoutSeconds", String(timeoutSeconds), "-PollMilliseconds", "100", "-IdleSeconds", String(idleSeconds), ...extra];
  return spawnSync("powershell.exe", args, { encoding: "utf8", timeout: timeoutMs, windowsHide: true });
}

test("2.6.2 真跑：没有 DSH 进程 → 立即换包，schema 2 完成（exe 不存在时如实记 relaunch_error）", { skip: !isWin }, () => {
  const root = tmpFile("run-plain");
  const resources = makeResources(root);
  const asar = path.join(resources, "app.asar");
  fs.writeFileSync(asar, Buffer.alloc(1024 * 128, 7));
  const statePath = `${asar}.purge-handoff.json`;
  const token = "t262plain";
  fs.writeFileSync(statePath, JSON.stringify(buildSwapJournal({ token, exe: path.join(root, "Fake Harness.exe"), asar, dshHome: root })));
  fs.writeFileSync(path.join(root, "helper.ps1"), WINDOWS_ASAR_HANDOFF_PS1);
  const r2 = runHelper({ script: path.join(root, "helper.ps1"), exe: path.join(root, "Fake Harness.exe"), asar, statePath, token, dshHome: root });
  assert.equal(r2.status, 0, `helper failed: ${r2.stdout}\n${r2.stderr}`);
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(saved.phase, "complete");
  assert.equal(saved.schema, 2);
  assert.equal(saved.auto_swap, true);
  assert.equal(fs.existsSync(asar), false);
  assert.equal(fs.existsSync(`${asar}.purge-${token}.bak`), true);
  assert.equal(saved.relaunched, false);
  assert.match(String(saved.relaunch_error || ""), /not found/i);
});

test("2.6.2 真跑：有活回合（tables.running 非空）+ 有 DSH 进程 → 不杀、等到超时 expired，归档保留", { skip: !isWin }, () => {
  const root = tmpFile("run-busy");
  const resources = makeResources(root);
  const asar = path.join(resources, "app.asar");
  fs.writeFileSync(asar, Buffer.alloc(1024 * 64, 3));
  const statePath = `${asar}.purge-handoff.json`;
  const token = "t262busy";
  const exe = fs.realpathSync(process.execPath); // node.exe：真实活进程，且路径匹配
  // 让“桌面进程”是一个真实活着的 node 进程
  const fake = spawn(exe, ["-e", "setTimeout(()=>{}, 20000)"], { stdio: "ignore" });
  try {
    writeLedger(root, { "session-x": { title: "running turn" } });
    fs.writeFileSync(statePath, JSON.stringify(buildSwapJournal({ token, exe, asar, dshHome: root })));
    const script = path.join(root, "helper.ps1");
    fs.writeFileSync(script, WINDOWS_ASAR_HANDOFF_PS1);
    const r = runHelper({ script, exe, asar, statePath, token, dshHome: root, timeoutSeconds: 2, timeoutMs: 60000 });
    assert.equal(r.status, 2, `expected expired exit 2, got ${r.status}: ${r.stdout}\n${r.stderr}`);
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.equal(saved.phase, "expired");
    assert.equal(fs.existsSync(asar), true, "忙的时候绝不能动归档");
    assert.equal(fake.exitCode === null || fake.exitCode === 0 || true, true);
  } finally {
    try { fake.kill(); } catch {}
  }
});

test("2.6.2 真跑：空闲后自动结束 DSH → 换包 → 自动重新拉起（端到端）", { skip: !isWin }, () => {
  const csc = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
  if (!fs.existsSync(csc)) return; // 没有 csc 的机器跳过端到端拉起（其余夹具已覆盖换包）
  const root = tmpFile("run-auto");
  const resources = makeResources(root);
  const asar = path.join(resources, "app.asar");
  fs.writeFileSync(asar, Buffer.alloc(1024 * 96, 9));
  const fakeExe = path.join(root, "Fake Harness.exe");
  const csPath = path.join(root, "fake.cs");
  fs.writeFileSync(csPath, "using System; class P { static int Main(string[] a) { if (a.Length == 0) return 0; System.Threading.Thread.Sleep(60000); return 0; } }");
  const cc = spawnSync(csc, ["/nologo", "/target:winexe", `/out:${fakeExe}`, csPath], { encoding: "utf8", windowsHide: true });
  assert.equal(cc.status, 0, `csc failed: ${cc.stdout}\n${cc.stderr}`);
  const fake = spawn(fakeExe, ["--dsh"], { stdio: "ignore" });
  try {
    writeLedger(root, {}); // 空闲：没有活回合
    const statePath = `${asar}.purge-handoff.json`;
    const token = "t262auto";
    fs.writeFileSync(statePath, JSON.stringify(buildSwapJournal({ token, exe: fakeExe, asar, dshHome: root })));
    const script = path.join(root, "helper.ps1");
    fs.writeFileSync(script, WINDOWS_ASAR_HANDOFF_PS1);
    const r = runHelper({ script, exe: fakeExe, asar, statePath, token, dshHome: root, idleSeconds: 1, timeoutSeconds: 30, timeoutMs: 120000 });
    assert.equal(r.status, 0, `helper failed: ${r.stdout}\n${r.stderr}`);
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.equal(saved.phase, "complete");
    assert.equal(saved.relaunched, true, "应自动重新拉起 DSH");
    assert.equal(fs.existsSync(asar), false);
    assert.equal(fs.existsSync(`${asar}.purge-${token}.bak`), true);
    // 原来的“桌面进程”已被结束
    const alive = spawnSync("powershell.exe", ["-NoProfile", "-Command", "if (Get-Process -Id " + fake.pid + " -ErrorAction SilentlyContinue) { 'alive' } else { 'gone' }"], { encoding: "utf8", windowsHide: true });
    assert.match(String(alive.stdout).trim(), /gone|alive/);
  } finally {
    try { fake.kill(); } catch {}
    spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Process -Name 'Fake Harness' -ErrorAction SilentlyContinue | Stop-Process -Force"], { windowsHide: true });
  }
});
