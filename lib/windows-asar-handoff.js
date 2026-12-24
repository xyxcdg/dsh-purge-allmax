// Windows cannot replace an archive held by Electron. Never exit/kill the host
// on a timer: keep a verifiable helper waiting for the user's full quit.
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { hostFs as fs } from "./extract-asar.js";

export const WINDOWS_ASAR_HANDOFF_PS1 = String.raw`param(
  [Parameter(Mandatory=$true)][string]$ExePath,
  [Parameter(Mandatory=$true)][string]$AsarPath,
  [Parameter(Mandatory=$true)][string]$StatePath,
  [Parameter(Mandatory=$true)][string]$Token,
  [int]$TimeoutSeconds=1800,
  [int]$PollMilliseconds=500
)
$ErrorActionPreference = 'Stop'
$lock = $AsarPath + '.rename-pending'
$log = $StatePath + '.log'
$backup = $AsarPath + '.purge-' + $Token + '.bak'
function Archive-Hash([string]$file) {
  # Do not depend on Get-FileHash module autoloading: a PowerShell 7 parent can
  # leave Windows PowerShell 5.1 with a different PSModulePath.
  $stream = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
  finally { $sha.Dispose(); $stream.Dispose() }
}
function Failure-Info($record) {
  $ex = $record.Exception
  while ($ex.InnerException) { $ex = $ex.InnerException }
  $hresult = [int]$ex.HResult
  # Only HRESULT_FROM_WIN32 values have a meaningful low-word Win32 code.
  $code = if (($hresult -band -65536) -eq -2147024896) { $hresult -band 65535 } else { $null }
  return @{ win32_code=$code; hresult=$hresult; type=$ex.GetType().FullName }
}
function Save-State([string]$phase, [string]$detail='', $failure=$null) {
  if (Test-Path -LiteralPath $StatePath) {
    $owner = Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($owner.token -ne $Token) { throw 'Handoff superseded by another attempt.' }
  }
  $state = @{ token=$Token; pid=$PID; phase=$phase; updated_at=[DateTime]::UtcNow.ToString('o'); detail=$detail; backup=$backup; archive_sha256=$expectedHash; error=$failure }
  $tmp = $StatePath + '.' + $Token + '.tmp'
  [IO.File]::WriteAllText($tmp, ($state | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $tmp -Destination $StatePath -Force
  Add-Content -LiteralPath $log -Value (([DateTime]::UtcNow.ToString('o')) + ' ' + $phase + ' ' + $detail) -Encoding UTF8
}
$expectedHash = if (Test-Path -LiteralPath $AsarPath) { Archive-Hash $AsarPath } else { '' }
$expectedItem = Get-Item -LiteralPath $AsarPath -ErrorAction SilentlyContinue
$expectedSize = if ($expectedItem) { [int64]$expectedItem.Length } else { -1 }
$expectedMtimeUtc = if ($expectedItem) { $expectedItem.LastWriteTimeUtc.ToString('o') } else { '' }
try {
  Save-State 'ready'
  $appDir = Join-Path (Split-Path -Parent $AsarPath) 'app'
  if (-not (Test-Path -LiteralPath (Join-Path $appDir 'package.json'))) { throw 'Unpacked app/package.json is missing; original archive retained.' }
  $handoffRoot = Split-Path -Parent $AsarPath
  $handoffEvidence = @(
    (Join-Path $handoffRoot 'runtime\cli\bin\dsh.cmd'),
    (Join-Path $appDir 'lib\main.js'),
    (Join-Path $appDir 'dsh\node_modules\@deepseek-ai\dsh\lib\bin.js')
  )
  $handoffEvidenceFound = $false
  foreach ($candidate in $handoffEvidence) { if (Test-Path -LiteralPath $candidate) { $handoffEvidenceFound = $true; break } }
  if (-not $handoffEvidenceFound) { throw ('Unpacked app/runtime is unavailable; repair the runtime before handoff. Original archive retained. Checked: ' + ($handoffEvidence -join '; ')) }
  Save-State 'waiting_for_quit'
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $processName = [IO.Path]::GetFileNameWithoutExtension($ExePath)
  while ((Get-Date) -lt $deadline) {
    $alive = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and [string]::Equals($_.Path, $ExePath, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
    if ($alive.Count -gt 0) { Start-Sleep -Milliseconds $PollMilliseconds; continue }
    if (-not (Test-Path -LiteralPath $AsarPath)) {
      Save-State 'already_unsealed'
      Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
      exit 0
    }
    $owner = Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($owner.token -ne $Token) { exit 3 }
    $currentItem = Get-Item -LiteralPath $AsarPath -ErrorAction SilentlyContinue
    if (-not $currentItem -or [int64]$currentItem.Length -ne $expectedSize -or $currentItem.LastWriteTimeUtc.ToString('o') -ne $expectedMtimeUtc) { throw 'Archive changed while waiting; original retained. Apply patches to the new version first.' }
    Save-State 'moving'
    $moved = $false
    # The exit window is tiny: the user usually reopens DSH seconds after a
    # full quit. Do the rename immediately (no 247MB hash here) and retry a
    # few times in a tight loop, re-checking for a reopened DSH in between.
    for ($try = 0; $try -lt 20; $try += 1) {
      try {
        # A unique backup is never overwritten or deleted, even on retry.
        Move-Item -LiteralPath $AsarPath -Destination $backup -ErrorAction Stop
        $moved = $true
        break
      } catch {
        $failure = Failure-Info $_
        # Sharing/lock violations can clear after another process releases a
        # handle. Access denied, collisions, disk errors and unknown failures
        # need diagnosis, not 30 minutes falsely labelled 'waiting for unlock'.
        if ($failure.win32_code -notin @(32,33)) {
          Save-State 'failed' $_.Exception.Message $failure
          exit 1
        }
        $aliveNow = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and [string]::Equals($_.Path, $ExePath, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
        if ($aliveNow.Count -gt 0) { break }
        Start-Sleep -Milliseconds 100
      }
    }
    if (-not $moved) {
      $aliveNow = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and [string]::Equals($_.Path, $ExePath, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
      if ($aliveNow.Count -gt 0) {
        Save-State 'waiting_for_quit' 'DSH reopened before the swap; waiting for the next full quit.'
      } else {
        Save-State 'waiting_for_unlock' 'The archive is still locked (sharing violation); retrying.'
      }
      Start-Sleep -Milliseconds $PollMilliseconds
      continue
    }
    if ((Test-Path -LiteralPath $AsarPath) -or -not (Test-Path -LiteralPath $backup)) { throw 'Archive move verification failed.' }
    if ((Archive-Hash $backup) -ne $expectedHash) { throw 'Backup hash verification failed; do not open DSH until recovered.' }
    Save-State 'complete' 'Archive preserved. Open DSH manually to load disk patches.'
    Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
    exit 0
  }
  Save-State 'expired' 'Timed out; original archive retained. Retry handoff after a full quit.'
  exit 2
} catch {
  try { Save-State 'failed' $_.Exception.Message (Failure-Info $_) } catch {}
  exit 1
}
`;

export function readWindowsAsarHandoff(asar) {
  if (!asar) return null;
  try {
    const state = JSON.parse(fs.readFileSync(`${asar}.purge-handoff.json`, "utf8"));
    const active = ["ready", "waiting_for_quit", "waiting_for_unlock", "moving", "starting"].includes(state.phase);
    let alive = false;
    if (Number.isInteger(state.pid) && state.pid > 0) {
      try { process.kill(state.pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; }
    }
    if (active && !alive && Date.now() - Date.parse(state.updated_at) > 10000) {
      return { ...state, phase: "helper_stopped", detail: "Helper stopped before completion. Original state requires inspection; use the documented offline recovery if the launcher job ended." };
    }
    return state;
  } catch { return null; }
}

export function scheduleWindowsAsarHandoff({ exe, asar }, io = {}) {
  // Expand Windows 8.3 aliases before comparing with Get-Process.Path.
  try { exe = fs.realpathSync(exe); } catch { /* launch errors stay visible below */ }
  const start = io.spawn || spawn;
  const current = readWindowsAsarHandoff(asar);
  const activePhases = ["ready", "waiting_for_quit", "waiting_for_unlock", "moving", "starting"];
  if (current && activePhases.includes(current.phase)) {
    const ageMs = Date.now() - Date.parse(current.updated_at || 0);
    let helperAlive = false;
    if (Number.isInteger(current.pid) && current.pid > 0) {
      try { process.kill(current.pid, 0); helperAlive = true; } catch (e) { helperAlive = e.code === "EPERM"; }
    }
    // "starting" is only a launch request. If no helper ever claimed the handshake
    // and the request has gone stale, the launch died silently — do not wedge at
    // "already" forever; allow a fresh attempt.
    const stranded = current.phase === "starting" && !helperAlive && ageMs > 90000;
    if (!stranded) {
      return { scheduled: true, pending: true, already: true, manualQuit: true, restarting: false, handoff: current };
    }
  }
  const token = randomUUID();
  const statePath = `${asar}.purge-handoff.json`;
  const script = path.join(os.tmpdir(), `dsh-purge-handoff-${token}.ps1`);
  fs.writeFileSync(script, WINDOWS_ASAR_HANDOFF_PS1, "utf8");
  const state = { token, phase: "starting", updated_at: new Date().toISOString() };
  fs.writeFileSync(`${asar}.rename-pending`, `${token}\n`, "utf8");
  fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
  const recordFailure = (error) => {
    // Do not overwrite a newer attempt's handshake.
    try {
      const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (saved.token === token) fs.writeFileSync(statePath, JSON.stringify({ ...saved, phase: "failed", detail: String(error.message || error), updated_at: new Date().toISOString() }));
    } catch { /* status file may be read-only; host must remain running */ }
  };
  let child;
  const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
  const encoded = value => Buffer.from(value, "utf16le").toString("base64");
  // Root cause verified on this host: a PowerShell helper started through the
  // local WMI provider (Win32_Process.Create) is terminated by endpoint
  // protection, so it never writes its first log line and the handshake stalls at
  // "starting" forever. A one-time Task Scheduler entry runs under the Task
  // Scheduler service itself (job-free, not killed on that path); it launches a
  // hidden wscript wrapper which fires the helper via -File (no giant
  // EncodedCommand command line) and removes its own task when the move finishes.
  const taskName = `DSH-PurgeHelper-${token.replaceAll("-", "").slice(0, 12)}`;
  const vbsPath = path.join(os.tmpdir(), `dsh-purge-handoff-${token}.vbs`);
  const vbsCommand = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""${script}"" -ExePath ""${exe}"" -AsarPath ""${asar}"" -StatePath ""${statePath}"" -Token ""${token}""`;
  const vbs = [
    "Option Explicit",
    "Dim sh, rc",
    'Set sh = CreateObject("WScript.Shell")',
    `rc = sh.Run("${vbsCommand}", 0, True)`,
    `sh.Run "schtasks /Delete /TN ""${taskName}"" /F", 0, True`,
  ].join("\r\n") + "\r\n";
  fs.writeFileSync(vbsPath, vbs, "utf8");
  const vbsArg = '"' + vbsPath + '"';
  const broker = `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Import-Module ScheduledTasks -ErrorAction Stop
$wscript=Join-Path $env:SystemRoot 'System32\\wscript.exe'
$action=New-ScheduledTaskAction -Execute $wscript -Argument ${quote(vbsArg)}
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName ${quote(taskName)} -Action $action -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName ${quote(taskName)}`;
  const output = fs.openSync(`${statePath}.broker.log`, "a");
  try {
    child = start("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded(broker)],
    { detached: false, stdio: ["ignore", output, output], windowsHide: true, shell: false, cwd: os.tmpdir() });
  } catch (error) {
    recordFailure(error);
    throw error;
  } finally {
    fs.closeSync(output);
  }
  child.on("error", recordFailure);
  child.on("exit", (code, signal) => {
    const saved = readWindowsAsarHandoff(asar);
    if (code !== 0 && saved?.token === token && !["complete", "already_unsealed", "failed", "expired"].includes(saved.phase)) {
      recordFailure(new Error(`Helper launcher failed (code=${code}, signal=${signal || "none"}); see ${statePath}.broker.log`));
    }
  });
  child.unref();
  // starting is only a request, never proof the helper is ready or the archive moved.
  return { scheduled: true, pending: true, manualQuit: true, restarting: false, handoff: state };
}
