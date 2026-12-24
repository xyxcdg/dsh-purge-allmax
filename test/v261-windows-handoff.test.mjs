// v261-windows-handoff.test.mjs — 2.6.1: Windows 密封包换包助手「退出→重开」竞态回归。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { WINDOWS_ASAR_HANDOFF_PS1 } from "../lib/windows-asar-handoff.js";

const script = WINDOWS_ASAR_HANDOFF_PS1;

test("2.6.1 Windows 换包脚本：热循环里不再有 247MB 全量 Archive-Hash（竞态窗口）", () => {
  const from = script.indexOf("while ((Get-Date) -lt $deadline)");
  const to = script.indexOf("Save-State 'expired'");
  assert.ok(from > 0 && to > from);
  const loop = script.slice(from, to);
  assert.ok(!loop.includes("Archive-Hash $AsarPath"), "热循环里不得再算全量哈希");
  assert.ok(loop.includes("$expectedSize"));
  assert.ok(loop.includes("$expectedMtimeUtc"));
  assert.ok(loop.includes("for ($try = 0; $try -lt 20; $try += 1)"));
});

test("2.6.1 Windows 换包脚本：EBUSY 时看 DSH 有没有回来，回来就回 waiting_for_quit", () => {
  assert.ok(script.includes("Save-State 'waiting_for_quit' 'DSH reopened before the swap; waiting for the next full quit.'"));
  assert.ok(script.includes("$aliveNow"));
  assert.ok(script.includes("if ($aliveNow.Count -gt 0) { break }"));
});

if (process.platform === "win32") {
  test("2.6.1 Windows 换包脚本真跑夹具：无进程 → 秒级移动并 complete", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge261-handoff-"));
    try {
      fs.mkdirSync(path.join(root, "app", "lib"), { recursive: true });
      fs.mkdirSync(path.join(root, "app", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib"), { recursive: true });
      fs.writeFileSync(path.join(root, "app", "package.json"), '{"name":"fixture"}');
      fs.writeFileSync(path.join(root, "app", "lib", "main.js"), "// main");
      fs.writeFileSync(path.join(root, "app", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"), "// bin");
      const asar = path.join(root, "app.asar");
      fs.writeFileSync(asar, Buffer.alloc(1024 * 1024, 1));
      const state = asar + ".purge-handoff.json";
      const scriptFile = path.join(root, "handoff.ps1");
      fs.writeFileSync(scriptFile, script, "utf8");
      const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptFile,
        "-ExePath", path.join(root, "Fake Harness.exe"), "-AsarPath", asar, "-StatePath", state,
        "-Token", "t261", "-TimeoutSeconds", "30", "-PollMilliseconds", "100"], { timeout: 120000 });
      assert.equal(r.status, 0, String(r.stderr));
      const st = JSON.parse(fs.readFileSync(state, "utf8"));
      assert.equal(st.phase, "complete");
      assert.equal(fs.existsSync(asar), false);
      assert.equal(fs.existsSync(asar + ".purge-t261.bak"), true);
    } finally {
      try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
}
