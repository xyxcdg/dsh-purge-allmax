<#
  scripts/usb-autosync.ps1 - USB resume guard: re-sync tracked dsh-purge-allmax files
  whenever the USB copy is missing/behind (pending state, version/commit drift, or
  source files newer than the last sync).

  Usage (no scheduled task is created; run manually, from a launcher, or -Watch):
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/usb-autosync.ps1
    powershell ... -File scripts/usb-autosync.ps1 -Force            # force one sync
    powershell ... -File scripts/usb-autosync.ps1 -Watch -IntervalSec 30
    powershell ... -File scripts/usb-autosync.ps1 -Root E:\path\to\dsh-purge-allmax

  Exit codes: 0 synced or up-to-date; 3 waiting (USB not present); 2 sync failed.
  State: <state dir>/usb-sync-last.json (written by sync-usb.ps1) + usb-autosync.log (append).
#>
param(
  [string]$Source = '',
  [string]$StateFile = '',
  [string]$SyncScript = '',
  [string]$Root = '',
  [int]$IntervalSec = 20,
  [int]$MaxLoops = 0,
  [switch]$Watch,
  [switch]$Force
)
$ErrorActionPreference = 'Continue'
if (-not $Source) { $Source = Split-Path -Parent $PSScriptRoot }
if (-not $StateFile) { $StateFile = Join-Path $env:USERPROFILE '.deepseekharness\state\usb-sync-last.json' }
if (-not $SyncScript) { $SyncScript = Join-Path $PSScriptRoot 'sync-usb.ps1' }
$logDir = Split-Path -Parent $StateFile
$logFile = Join-Path $logDir 'usb-autosync.log'

function Write-GuardLog([string]$line) {
  if ($logDir -and -not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
  try { Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('o') + ' ' + $line) -Encoding UTF8 } catch {}
  Write-Host $line
}

if (-not (Test-Path -LiteralPath (Join-Path $Source 'package.json'))) { Write-GuardLog '[FAIL] source repo not found'; exit 2 }
$version = 'unknown'
try { $version = (Get-Content -LiteralPath (Join-Path $Source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
$head = ''
try { $head = (& git -C $Source rev-parse --short HEAD 2>$null | Out-String).Trim() } catch {}

# newest mtime among tracked source files (falls back to all non-node_modules files)
$latest = $null
try {
  $files = @()
  try { $files = @(& git -C $Source ls-files 2>$null) } catch { $files = @() }
  if ($files.Count -gt 0) {
    $files = @($files | ForEach-Object { Join-Path $Source ($_ -replace '/', '\') })
  } else {
    $files = @(Get-ChildItem -LiteralPath $Source -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\(node_modules|\.git)\\' } | ForEach-Object { $_.FullName })
  }
  foreach ($f in $files) {
    if (Test-Path -LiteralPath $f) {
      $t = (Get-Item -LiteralPath $f).LastWriteTimeUtc
      if ($null -eq $latest -or $t -gt $latest) { $latest = $t }
    }
  }
} catch { $latest = $null }

function Get-NeedReason {
  if ($Force) { return 'force' }
  $state = $null
  if (Test-Path -LiteralPath $StateFile) {
    try { $state = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $state = $null }
  }
  if ($null -eq $state) { return 'no-state' }
  if ($state.status -ne 'ok') { return ('status=' + $state.status) }
  if ($state.version -ne $version) { return ('version ' + $state.version + ' -> ' + $version) }
  if ($head -and $state.commit -and ($state.commit -ne $head)) { return ('commit ' + $state.commit + ' -> ' + $head) }
  if ($latest) {
    $at = [datetime]::MinValue
    try { $at = [datetime]::Parse($state.at).ToUniversalTime() } catch {}
    if ($latest -gt $at.AddSeconds(1)) { return 'source-newer' }
  }
  return ''
}

function Invoke-SyncOnce {
  $syncArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $SyncScript, '-Source', $Source, '-StateFile', $StateFile)
  if ($Root -ne '') { $syncArgs += @('-Root', $Root) }
  # 从 PowerShell 7 嵌套启动 Windows PowerShell 5.1 时，继承的 PSModulePath 会让 5.1
  # 加载不到自己的 Microsoft.PowerShell.Utility（Get-FileHash 报 CommandNotFound）——
  # 子进程只保留 5.1 的系统模块目录，调用完恢复。
  $oldModulePath = $env:PSModulePath
  try {
    $env:PSModulePath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
    $global:LASTEXITCODE = 0
    & powershell @syncArgs | Out-Host
    $code = $LASTEXITCODE
  } finally {
    $env:PSModulePath = $oldModulePath
  }
  return $code
}

$max = 1
if ($Watch) { if ($MaxLoops -gt 0) { $max = $MaxLoops } else { $max = [int]::MaxValue } }
for ($i = 1; $i -le $max; $i++) {
  $reason = Get-NeedReason
  if (-not $reason) {
    if (-not $Watch) { Write-GuardLog "[UP-TO-DATE] version=$version commit=$head"; exit 0 }
    Start-Sleep -Seconds ([Math]::Max(1, $IntervalSec)); continue
  }
  Write-GuardLog "[SYNC] reason=$reason version=$version commit=$head"
  $code = Invoke-SyncOnce
  if ($code -eq 0) { Write-GuardLog '[OK] synced'; exit 0 }
  if ($code -eq 3) {
    Write-GuardLog '[WAITING] USB not present; state pending, will retry after insertion'
    if (-not $Watch) { exit 3 }
    Start-Sleep -Seconds ([Math]::Max(1, $IntervalSec)); continue
  }
  Write-GuardLog "[FAIL] sync exit=$code"
  if (-not $Watch) { exit 2 }
  Start-Sleep -Seconds ([Math]::Max(1, $IntervalSec))
}
exit 3
