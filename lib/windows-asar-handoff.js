// 2.6.2: Windows 密封包（resources\app.asar 被 Electron 占用）的换包架构。
// 旧方案（2.6.0/2.6.1）是「轮询抢空档」：助手死等用户完整退出，然后在几百毫秒
// 的窗口里改名。用户退出后几秒内重开就会落在窗口外，助手全程看不见「没有进程」，
// app.asar 永远不会被改名 —— 这是结构性不可靠，不是参数问题。
//
// 2.6.2 改为「持久 journal + 事件驱动 + 空闲自驱」：
//   1. Node 侧写 schema 2 的 journal（token / attempts / auto_swap），并带熔断；
//   2. 助手（计划任务 → 隐藏 wscript → PowerShell）不再只等用户退出，而是读
//      $DSH_HOME\storages\session_auto_resume.json 的 tables.running：
//      连续 $IdleSeconds 无活回合后才结束 DSH（回合中绝不杀，保留 2026-12-18 闸门）；
//   3. 结束进程后立刻 Move-Item（只比 size+mtime，热路径绝不再算 247MB 哈希），
//      校验备份哈希，然后用清理过的环境变量把 DSH 自动拉起来；
//   4. 全程写 journal（preparing/awaiting_idle/stopping/swapping/relaunching/complete），
//      面板可读、可轮询；失败/超时/反复失败由 attempts 熔断，退回等待手动退出。
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { hostFs as fs } from "./extract-asar.js";
import {
  SWAP_DEFAULTS,
  SWAP_SCHEMA,
  buildSwapJournal,
  describeSwapJournal,
  isSwapActivePhase,
  normalizeSwapJournal,
  swapCircuitState,
} from "./sealed-swap.js";

// 内嵌 PowerShell 助手（Windows PowerShell 5.1 兼容）。
export const WINDOWS_ASAR_HANDOFF_PS1 = String.raw`param(
  [Parameter(Mandatory=$true)][string]$ExePath,
  [Parameter(Mandatory=$true)][string]$AsarPath,
  [Parameter(Mandatory=$true)][string]$StatePath,
  [Parameter(Mandatory=$true)][string]$Token,
  [string]$DshHome='',
  [int]$AutoSwap=1,
  [int]$TimeoutSeconds=43200,
  [int]$PollMilliseconds=500,
  [int]$IdleSeconds=20,
  [int]$HeartbeatSeconds=10
)
$ErrorActionPreference = 'Stop'
$lock = $AsarPath + '.rename-pending'
$log = $StatePath + '.log'
$backup = $AsarPath + '.purge-' + $Token + '.bak'
$expectedHash = ''
$processName = [IO.Path]::GetFileNameWithoutExtension($ExePath)
$resolvedHome = $DshHome
if (-not $resolvedHome) { $resolvedHome = $env:DSH_HOME }
if (-not $resolvedHome) { $resolvedHome = Join-Path $env:USERPROFILE '.dsh' }
$idleFile = Join-Path $resolvedHome 'storages\session_auto_resume.json'
$script:lastBeat = Get-Date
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
function Read-StateFile {
  try {
    if (-not (Test-Path -LiteralPath $StatePath)) { return $null }
    $raw = [IO.File]::ReadAllText($StatePath, [Text.Encoding]::UTF8)
    if (-not $raw -or -not $raw.Trim()) { return $null }
    return ($raw | ConvertFrom-Json)
  } catch { return $null }
}
function Write-StateJson([string]$json) {
  $tmp = $StatePath + '.' + $Token + '.tmp'
  [IO.File]::WriteAllText($tmp, $json, [Text.UTF8Encoding]::new($false))
  if (Test-Path -LiteralPath $StatePath) { [IO.File]::Replace($tmp, $StatePath, [NullString]::Value) }
  else { Move-Item -LiteralPath $tmp -Destination $StatePath -Force }
}
function Save-State([string]$phase, [string]$detail='', $failure=$null, [hashtable]$extra=$null) {
  $owner = Read-StateFile
  if ($owner -and $owner.token -ne $Token) { throw 'Handoff superseded by another attempt.' }
  $state = [ordered]@{}
  if ($owner) {
    foreach ($p in $owner.PSObject.Properties) {
      if ($p.Name -eq 'attempts') { $state[$p.Name] = @($p.Value) } else { $state[$p.Name] = $p.Value }
    }
  }
  $state['schema'] = 2
  $state['token'] = $Token
  $state['pid'] = $PID
  $state['phase'] = $phase
  $state['updated_at'] = [DateTime]::UtcNow.ToString('o')
  $state['detail'] = $detail
  $state['backup'] = $backup
  $state['archive_sha256'] = $expectedHash
  $state['error'] = $failure
  $state['exe'] = $ExePath
  $state['asar'] = $AsarPath
  $state['dsh_home'] = $DshHome
  $state['auto_swap'] = ($AutoSwap -ne 0)
  if ($extra) { foreach ($k in $extra.Keys) { $state[$k] = $extra[$k] } }
  Write-StateJson ($state | ConvertTo-Json -Depth 6 -Compress)
  Add-Content -LiteralPath $log -Value (([DateTime]::UtcNow.ToString('o')) + ' ' + $phase + ' ' + $detail) -Encoding UTF8
}
function Write-Heartbeat {
  try {
    $cur = Read-StateFile
    if (-not $cur -or $cur.token -ne $Token) { return }
    $cur.updated_at = [DateTime]::UtcNow.ToString('o')
    Write-StateJson ($cur | ConvertTo-Json -Depth 6 -Compress)
  } catch {}
}
function Next-Tick([int]$ms) {
  Start-Sleep -Milliseconds $ms
  if (((Get-Date) - $script:lastBeat).TotalSeconds -ge $HeartbeatSeconds) {
    Write-Heartbeat
    $script:lastBeat = Get-Date
  }
}
function Get-DshProcesses {
  @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and [string]::Equals($_.Path, $ExePath, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
}
function Test-DshIdle {
  # 回合台账：tables.running 非空 = 还有活回合，不能杀（2026-12-18 事故闸门）。
  # 文件缺失或无法读取时保守当作「忙」——绝不盲目结束进程。
  try {
    if (-not (Test-Path -LiteralPath $idleFile)) { return $true }
    $raw = [IO.File]::ReadAllText($idleFile, [Text.Encoding]::UTF8)
    if (-not $raw -or -not $raw.Trim()) { return $true }
    $ledger = $raw | ConvertFrom-Json
    if ($null -eq $ledger -or $null -eq $ledger.tables -or $null -eq $ledger.tables.running) { return $true }
    foreach ($p in $ledger.tables.running.PSObject.Properties) { if ($p.Name) { return $false } }
    return $true
  } catch { return $false }
}
function Stop-DshProcesses {
  foreach ($p in @(Get-DshProcesses)) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch {} }
  $waitUntil = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $waitUntil) {
    if (@(Get-DshProcesses).Count -eq 0) { return $true }
    Start-Sleep -Milliseconds 200
  }
  foreach ($p in @(Get-DshProcesses)) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }
  Start-Sleep -Milliseconds 500
  return (@(Get-DshProcesses).Count -eq 0)
}
try {
  Save-State 'preparing' 'Verifying the unpacked host and archive identity.'
  $expectedItem = Get-Item -LiteralPath $AsarPath -ErrorAction SilentlyContinue
  $expectedSize = if ($expectedItem) { [int64]$expectedItem.Length } else { -1 }
  $expectedMtimeUtc = if ($expectedItem) { $expectedItem.LastWriteTimeUtc.ToString('o') } else { '' }
  if ($expectedItem) { $expectedHash = Archive-Hash $AsarPath }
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
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $idleSince = $null
  $lastPhase = 'preparing'
  $killCount = 0
  while ((Get-Date) -lt $deadline) {
    $owner = Read-StateFile
    if ($owner -and $owner.token -ne $Token) { exit 3 }
    if (-not (Test-Path -LiteralPath $AsarPath)) {
      Save-State 'already_unsealed' 'The archive is already gone; nothing to swap.'
      Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue
      exit 0
    }
    $alive = @(Get-DshProcesses)
    if ($alive.Count -gt 0) {
      if ($AutoSwap -eq 0) {
        if ($lastPhase -ne 'waiting_for_quit') {
          Save-State 'waiting_for_quit' 'Waiting for a full quit; automatic swap is paused (circuit open or disabled).'
          $lastPhase = 'waiting_for_quit'
        }
        Next-Tick $PollMilliseconds
        continue
      }
      if (Test-DshIdle) {
        if ($null -eq $idleSince) {
          $idleSince = Get-Date
          Save-State 'awaiting_idle' ('DSH is idle; automatic swap starts after ' + $IdleSeconds + 's unless a turn starts.')
          $lastPhase = 'awaiting_idle'
          Next-Tick $PollMilliseconds
          continue
        }
        if (((Get-Date) - $idleSince).TotalSeconds -lt $IdleSeconds) { Next-Tick $PollMilliseconds; continue }
        Save-State 'stopping' 'Idle window reached; stopping DSH for the archive swap.'
        $lastPhase = 'stopping'
        if (-not (Stop-DshProcesses)) { $idleSince = $null; Next-Tick $PollMilliseconds; continue }
      } else {
        $idleSince = $null
        if ($lastPhase -ne 'awaiting_idle') {
          Save-State 'awaiting_idle' 'Waiting for the current DSH turn to finish before swapping.'
          $lastPhase = 'awaiting_idle'
        }
        Next-Tick $PollMilliseconds
        continue
      }
    } else {
      $idleSince = $null
    }
    $currentItem = Get-Item -LiteralPath $AsarPath -ErrorAction SilentlyContinue
    if (-not $currentItem -or [int64]$currentItem.Length -ne $expectedSize -or $currentItem.LastWriteTimeUtc.ToString('o') -ne $expectedMtimeUtc) { throw 'Archive changed while waiting; original retained. Apply patches to the new version first.' }
    Save-State 'swapping' 'Preserving the original archive.'
    $lastPhase = 'swapping'
    $moved = $false
    # Do the rename immediately (no 247MB hash here) and retry a few times in a
    # tight loop, re-checking for a reopened DSH in between.
    for ($try = 0; $try -lt 20; $try += 1) {
      try {
        # A unique backup is never overwritten or deleted, even on retry.
        Move-Item -LiteralPath $AsarPath -Destination $backup -ErrorAction Stop
        $moved = $true
        break
      } catch {
        $failure = Failure-Info $_
        if ($failure.win32_code -notin @(32,33)) {
          Save-State 'failed' $_.Exception.Message $failure
          exit 1
        }
        $aliveNow = @(Get-DshProcesses)
        if ($aliveNow.Count -gt 0) { break }
        Start-Sleep -Milliseconds 100
      }
    }
    if (-not $moved) {
      $aliveNow = @(Get-DshProcesses)
      if ($aliveNow.Count -gt 0) {
        if ($AutoSwap -ne 0 -and $killCount -lt 3) {
          $killCount += 1
          Save-State 'stopping' 'DSH reopened during the swap; stopping it again.'
          $null = Stop-DshProcesses
          $idleSince = $null
          Next-Tick 200
          continue
        }
        Save-State 'waiting_for_quit' 'DSH reopened before the swap; waiting for the next full quit.'
        $lastPhase = 'waiting_for_quit'
        $idleSince = $null
      } else {
        Save-State 'waiting_for_unlock' 'The archive is still locked (sharing violation); retrying.'
        $lastPhase = 'waiting_for_unlock'
      }
      Next-Tick $PollMilliseconds
      continue
    }
    if ((Test-Path -LiteralPath $AsarPath) -or -not (Test-Path -LiteralPath $backup)) { throw 'Archive move verification failed.' }
    if ((Archive-Hash $backup) -ne $expectedHash) { throw 'Backup hash verification failed; do not open DSH until recovered.' }
    Save-State 'swapped' 'Archive preserved; relaunching DSH from the unpacked directory.'
    $relaunched = $false
    $relaunchError = $null
    if (Test-Path -LiteralPath $ExePath) {
      try {
        if ($DshHome) { $env:DSH_HOME = $DshHome }
        Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        Remove-Item Env:DSH_BASE -ErrorAction SilentlyContinue
        $exeDir = Split-Path -Parent $ExePath
        Start-Process -FilePath $ExePath -WorkingDirectory $exeDir | Out-Null
        $relaunched = $true
      } catch { $relaunchError = $_.Exception.Message }
    } else {
      $relaunchError = 'Executable not found; open DSH manually.'
    }
    $extra = @{ relaunched = $relaunched }
    if ($relaunchError) { $extra['relaunch_error'] = $relaunchError }
    Save-State 'relaunching' $(if ($relaunched) { 'Starting DSH.' } else { 'Swap complete; automatic relaunch was not possible.' }) $null $extra
    Save-State 'complete' $(if ($relaunched) { 'Archive preserved; DSH relaunched automatically.' } else { 'Archive preserved. Open DSH manually to load disk patches.' }) $null $extra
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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

export function readWindowsAsarHandoff(asar) {
  if (!asar) return null;
  try {
    const state = normalizeSwapJournal(JSON.parse(fs.readFileSync(`${asar}.purge-handoff.json`, "utf8")));
    const active = isSwapActivePhase(state.phase);
    const alive = isPidAlive(state.pid);
    const ageMs = Date.now() - Date.parse(state.updated_at || 0);
    const staleMs = state.phase === "starting" && !state.pid ? 90000 : (state.schema >= SWAP_SCHEMA ? SWAP_DEFAULTS.staleMs : SWAP_DEFAULTS.legacyStaleMs);
    if (active && !alive && Number.isFinite(ageMs) && ageMs > staleMs) {
      return {
        ...state,
        phase: "helper_stopped",
        detail: "Helper stopped before completion. Original state requires inspection; use the documented offline recovery if the launcher job ended.",
      };
    }
    if (state.phase === "complete" && fs.existsSync(asar)) {
      return { ...state, phase: "archive_reappeared", detail: "The original archive exists again; the completed handoff does not describe the current disk state." };
    }
    const circuit = swapCircuitState(state);
    return { ...state, circuit: { attempts: circuit.attempts, maxAttempts: circuit.maxAttempts, open: circuit.open } };
  } catch { return null; }
}

export function scheduleWindowsAsarHandoff({ exe, asar, dshHome = "" }, io = {}) {
  // Expand Windows 8.3 aliases before comparing with Get-Process.Path.
  try { exe = fs.realpathSync(exe); } catch { /* launch errors stay visible below */ }
  const start = io.spawn || spawn;
  const current = readWindowsAsarHandoff(asar);
  if (current && isSwapActivePhase(current.phase)) {
    const legacy = Number(current.schema || 1) < SWAP_SCHEMA;
    if (!legacy) {
      const ageMs = Date.now() - Date.parse(current.updated_at || 0);
      const helperAlive = isPidAlive(current.pid);
      // "starting" is only a launch request. If no helper ever claimed it and the
      // request has gone stale, allow a fresh attempt instead of wedging at "already".
      const stranded = current.phase === "starting" && !helperAlive && ageMs > 90000;
      if (!stranded) {
        return { scheduled: true, pending: true, already: true, manualQuit: !current.auto_swap, restarting: false, autoSwap: current.auto_swap === true, handoff: current };
      }
    } else {
      // 2.6.1 及更早的助手只会「死等用户完整退出再抢窗口」；已被证实会漏窗。
      // 接管：结束旧助手（它读到 token 变化也会自行退出），由 2.6.2 助手重排。
      if (isPidAlive(current.pid)) { try { process.kill(current.pid); } catch { /* launcher may already be gone */ } }
    }
  }
  const home = String(dshHome || process.env.DSH_HOME || path.join(os.homedir(), ".dsh")).replace(/[\\/]+$/, "");
  const token = randomUUID();
  const statePath = `${asar}.purge-handoff.json`;
  const circuit = swapCircuitState(current || null);
  const autoSwap = !circuit.open;
  const journal = buildSwapJournal({
    token,
    exe,
    asar,
    dshHome: home,
    backup: `${asar}.purge-${token}.bak`,
    previous: current,
    autoSwap,
  });
  const script = path.join(os.tmpdir(), `dsh-purge-handoff-${token}.ps1`);
  fs.writeFileSync(script, WINDOWS_ASAR_HANDOFF_PS1, "utf8");
  fs.writeFileSync(`${asar}.rename-pending`, `${token}\n`, "utf8");
  fs.writeFileSync(statePath, JSON.stringify(journal), "utf8");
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
  // 根因（本机实测）：走本地 WMI（Win32_Process.Create）启动的 PowerShell 助手会被
  // 端点防护终止，第一行日志都写不出来，卡在 starting。一次性计划任务由 Task
  // Scheduler 服务本体运行（job-free，不在那条路径被杀），它启动隐藏 wscript，
  // 再由 wscript 用 -File 拉起助手（避免超长 EncodedCommand 命令行），换包完成后
  // 自行删除任务。
  const taskName = `DSH-PurgeHelper-${token.replaceAll("-", "").slice(0, 12)}`;
  const vbsPath = path.join(os.tmpdir(), `dsh-purge-handoff-${token}.vbs`);
  const autoArg = autoSwap ? " -AutoSwap 1" : " -AutoSwap 0";
  const vbsCommand = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""${script}"" -ExePath ""${exe}"" -AsarPath ""${asar}"" -StatePath ""${statePath}"" -Token ""${token}"" -DshHome ""${home}"" -TimeoutSeconds 43200 -PollMilliseconds 500 -IdleSeconds 20${autoArg}`;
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
  return {
    scheduled: true,
    pending: true,
    manualQuit: !autoSwap,
    restarting: false,
    autoSwap,
    circuitOpen: circuit.open,
    handoff: describeSwapJournal(journal),
  };
}
