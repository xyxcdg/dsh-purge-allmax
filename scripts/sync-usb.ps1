<#
  scripts/sync-usb.ps1 - sync tracked dsh-purge-allmax files from this repo to the USB copy.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/sync-usb.ps1
    powershell ... -File scripts/sync-usb.ps1 -Root <D:\path\to\dsh-purge-allmax>
    powershell ... -File scripts/sync-usb.ps1 -StateFile <json>

  Behaviour:
    - looks for a ready removable drive containing
        DSH\2-...\.dsh\profiles\desktop\node_modules\dsh-purge-allmax
        (any profile under DSH\2-...\.dsh\profiles\*\node_modules\dsh-purge-allmax)
    - copies every git-tracked file (backup: <dest>.bak-sync-<stamp>), then re-hashes both sides
    - writes state JSON (status ok|pending|failed); exit 0 ok, 3 pending (no USB), 2 failed
  Read-only when no USB is present (only the state file is written).
#>
param(
  [string]$Source = '',
  [string]$Root = '',
  [string]$StateFile = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Source) { $Source = Split-Path -Parent $PSScriptRoot }
if (-not $StateFile) { $StateFile = Join-Path $env:USERPROFILE '.deepseekharness\state\usb-sync-last.json' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$version = 'unknown'
try { $version = (Get-Content (Join-Path $Source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
$head = ''
try { $head = (& git -C $Source rev-parse --short HEAD 2>$null | Out-String).Trim() } catch {}

function Write-State([string]$status, [string]$reason, [string]$target, [int]$files, [int]$mismatch) {
  $dir = Split-Path -Parent $StateFile
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $obj = [ordered]@{ status=$status; reason=$reason; at=(Get-Date).ToString('o'); version=$version; commit=$head; target=$target; files=$files; mismatches=$mismatch }
  $obj | ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding UTF8
}

if (-not (Test-Path -LiteralPath (Join-Path $Source 'package.json'))) { Write-Host '[FAIL] source repo not found'; exit 2 }

$candidates = @()
if ($Root -ne '') {
  if (-not (Test-Path -LiteralPath $Root)) { Write-State 'failed' 'root-missing' $Root 0 0; Write-Host '[FAIL] -Root not found'; exit 2 }
  $candidates = @($Root)
} else {
  $rel = @(
    'DSH\2-*\ .dsh\profiles\desktop\node_modules\dsh-purge-allmax',
    'DSH\2-*.dsh\profiles\desktop\node_modules\dsh-purge-allmax'
  )
  foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
    try {
      if ($d.DriveType -ne 'Removable' -or -not $d.IsReady) { continue }
      $base = $d.Name
      $p1 = Join-Path $base 'DSH\2-数据\.dsh\profiles\desktop\node_modules\dsh-purge-allmax'
      if (Test-Path -LiteralPath $p1) { $candidates += $p1 }
      $prof = Join-Path $base 'DSH\2-数据\.dsh\profiles'
      if (Test-Path -LiteralPath $prof) {
        foreach ($pf in Get-ChildItem -LiteralPath $prof -Directory -ErrorAction SilentlyContinue) {
          $hit = Join-Path $pf.FullName 'node_modules\dsh-purge-allmax'
          if ((Test-Path -LiteralPath $hit) -and ($candidates -notcontains $hit)) { $candidates += $hit }
        }
      }
    } catch {}
  }
}

if ($candidates.Count -eq 0) {
  Write-State 'pending' 'usb-not-present' '' 0 0
  Write-Host '[PENDING] no USB copy found; state written, re-run after inserting the USB drive.'
  exit 3
}
$target = $candidates[0]
Write-Host "[SYNC] source=$Source target=$target"

$tracked = @()
try { $tracked = @(& git -C $Source ls-files) } catch {}
if ($tracked.Count -eq 0) {
  # git unavailable: fall back to a minimal file list
  $tracked = @('package.json','README.md','README.zh-CN.md','client.js','cordis.patch.yml')
  Get-ChildItem -LiteralPath (Join-Path $Source 'lib') -File | ForEach-Object { $tracked += ('lib/' + $_.Name) }
}

$copied = 0; $mismatch = 0
foreach ($relRaw in $tracked) {
  $rel = ($relRaw -replace '/', '\')
  $src = Join-Path $Source $rel
  if (-not (Test-Path -LiteralPath $src)) { continue }
  $dst = Join-Path $target $rel
  $dstDir = Split-Path -Parent $dst
  if (-not (Test-Path -LiteralPath $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
  if (Test-Path -LiteralPath $dst) { Copy-Item -LiteralPath $dst -Destination ("$dst.bak-sync-$stamp") -Force -ErrorAction SilentlyContinue }
  Copy-Item -LiteralPath $src -Destination $dst -Force
  $h1 = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash
  $h2 = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash
  if ($h1 -ne $h2) { $mismatch += 1; Write-Host "[MISMATCH] $rel" } else { $copied += 1 }
}
if ($mismatch -gt 0) { Write-State 'failed' 'hash-mismatch' $target $copied $mismatch; exit 2 }
Write-State 'ok' '' $target $copied 0
Write-Host "[OK] synced $copied files to $target (version $version, commit $head)"
exit 0
