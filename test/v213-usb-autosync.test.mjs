// v2.13.0 — USB 自动续传守护（scripts/usb-autosync.ps1）：状态缺失/版本变化/源文件更新 → 自动调 sync-usb.ps1；无 U 盘 → exit 3。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const guard = path.join(repo, "scripts", "usb-autosync.ps1");
const realSync = path.join(repo, "scripts", "sync-usb.ps1");
const winOnly = { skip: process.platform !== "win32" };

function runPs(script, args) {
  return spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args], { encoding: "utf8", timeout: 90000 });
}
function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "purge-v213-"));
  const src = path.join(base, "src");
  const target = path.join(base, "usb-target");
  fs.mkdirSync(path.join(src, "lib"), { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ name: "fixture", version: "9.9.9" }), "utf8");
  fs.writeFileSync(path.join(src, "README.md"), "readme-v1", "utf8");
  fs.writeFileSync(path.join(src, "lib", "a.js"), "v1", "utf8");
  return { base, src, target, state: path.join(base, "state", "usb-sync-last.json") };
}

test("v2.13 usb-autosync：状态缺失→同步；已同步→UP-TO-DATE；源更新→重传；版本变化→重传", winOnly, () => {
  const { base, src, target, state } = setup();
  try {
    const args = ["-Source", src, "-StateFile", state, "-SyncScript", realSync, "-Root", target];
    const r1 = runPs(guard, args);
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /\[SYNC\] reason=no-state/);
    assert.match(r1.stdout, /\[OK\] synced/);
    assert.equal(fs.readFileSync(path.join(target, "lib", "a.js"), "utf8"), "v1");
    const readState = (f) => JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
    let st = readState(state);
    assert.equal(st.status, "ok"); assert.equal(st.version, "9.9.9");
    const logPath = path.join(path.dirname(state), "usb-autosync.log");
    assert.ok(fs.existsSync(logPath)); assert.match(fs.readFileSync(logPath, "utf8"), /\[OK\] synced/);
    // 无改动 → 不调同步脚本，直接 UP-TO-DATE（即使目标被删也不碰 U 盘）
    fs.rmSync(target, { recursive: true, force: true });
    const r2 = runPs(guard, args);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /\[UP-TO-DATE\]/);
    fs.mkdirSync(target, { recursive: true });
    // 源文件更新（mtime 晚于 state.at）→ 重新同步
    fs.writeFileSync(path.join(src, "lib", "a.js"), "v2", "utf8");
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(src, "lib", "a.js"), future, future);
    const r3 = runPs(guard, args);
    assert.equal(r3.status, 0, r3.stdout + r3.stderr);
    assert.match(r3.stdout, /\[SYNC\] reason=source-newer/);
    assert.equal(fs.readFileSync(path.join(target, "lib", "a.js"), "utf8"), "v2");
    // 版本变化 → 重新同步并写入新 version
    fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ name: "fixture", version: "9.9.10" }), "utf8");
    const t2 = new Date(Date.now() + 8000);
    fs.utimesSync(path.join(src, "package.json"), t2, t2);
    const r4 = runPs(guard, args);
    assert.equal(r4.status, 0, r4.stdout + r4.stderr);
    assert.match(r4.stdout, /version 9\.9\.9 -> 9\.9\.10/);
    st = readState(state);
    assert.equal(st.version, "9.9.10");
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("v2.13 usb-autosync：同步脚本报 pending(exit 3) → WAITING 且 exit 3；-Force 才强制同步", winOnly, () => {
  const { base, src, state } = setup();
  try {
    const fake = path.join(base, "fake-sync.ps1");
    fs.writeFileSync(fake, [
      "param([string]$Source='',[string]$StateFile='',[string]$Root='')",
      "$dir = Split-Path -Parent $StateFile",
      "if(-not (Test-Path -LiteralPath $dir)){ New-Item -ItemType Directory -Force -Path $dir | Out-Null }",
      "@{ status='pending'; reason='usb-not-present'; at=(Get-Date).ToString('o'); version='9.9.9'; commit=''; target=''; files=0; mismatches=0 } | ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding UTF8",
      "Write-Host '[PENDING] fake';",
      "exit 3",
    ].join("\n"), "utf8");
    const r1 = runPs(guard, ["-Source", src, "-StateFile", state, "-SyncScript", fake]);
    assert.equal(r1.status, 3, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /\[WAITING\] USB not present/);
    const st = JSON.parse(fs.readFileSync(state, "utf8").replace(/^\uFEFF/, ""));
    assert.equal(st.status, "pending");
    // pending 状态下再次运行 → 仍会尝试同步（并再次 WAITING）
    const r2 = runPs(guard, ["-Source", src, "-StateFile", state, "-SyncScript", fake]);
    assert.equal(r2.status, 3);
    assert.match(r2.stdout, /\[SYNC\] reason=status=pending/);
    // -Force 让 UP-TO-DATE 也走同步（用会成功的真实 sync + Root）
    const okState = path.join(base, "ok", "usb-sync-last.json");
    const target = path.join(base, "usb-target");
    const r3 = runPs(guard, ["-Source", src, "-StateFile", okState, "-SyncScript", realSync, "-Root", target]);
    assert.equal(r3.status, 0, r3.stdout + r3.stderr);
    const r4 = runPs(guard, ["-Source", src, "-StateFile", okState, "-SyncScript", realSync, "-Root", target]);
    assert.match(r4.stdout, /\[UP-TO-DATE\]/);
    const r5 = runPs(guard, ["-Source", src, "-StateFile", okState, "-SyncScript", realSync, "-Root", target, "-Force"]);
    assert.equal(r5.status, 0, r5.stdout + r5.stderr);
    assert.match(r5.stdout, /\[SYNC\] reason=force/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
