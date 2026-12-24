param(
  [Parameter(Mandatory=$true)][string]$ArchivePath,
  [Parameter(Mandatory=$true)][string]$TargetDirectory
)
$ErrorActionPreference = 'Stop'
$stateRoot = Join-Path $env:LOCALAPPDATA 'BrawlReplayStudio\updates'
New-Item -ItemType Directory -Force -Path $stateRoot | Out-Null
$logPath = Join-Path $stateRoot 'update.log'
$stage = Join-Path $env:TEMP ("BRS-stage-" + [guid]::NewGuid().ToString('N'))
$backup = Join-Path $stateRoot ("rollback-" + [guid]::NewGuid().ToString('N'))
$backupReady = $false
function Log([string]$Message) {
  Add-Content -LiteralPath $logPath -Value "$(Get-Date -Format o) $Message"
}
function Copy-Tree([string]$Source, [string]$Destination) {
  & robocopy $Source $Destination /E /R:2 /W:1 /XD 'node_modules' '.git' 'release' /XF 'settings.json' | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Robocopy failed with code $LASTEXITCODE." }
}
function Start-OldOrUpdatedApp {
  $launch = Join-Path $TargetDirectory 'launch_windows.bat'
  if (Test-Path -LiteralPath $launch) {
    Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', "`"$launch`"") -WorkingDirectory $TargetDirectory
  }
}
try {
  Log "Updater started. Target=$TargetDirectory"
  Start-Sleep -Seconds 2
  if (!(Test-Path -LiteralPath $ArchivePath -PathType Leaf)) { throw 'Update archive not found.' }
  if (!(Test-Path -LiteralPath $TargetDirectory -PathType Container)) { throw 'Application directory not found.' }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  Expand-Archive -LiteralPath $ArchivePath -DestinationPath $stage -Force
  $source = $stage
  if (!(Test-Path -LiteralPath (Join-Path $source 'package.json'))) {
    $candidate = Get-ChildItem -LiteralPath $stage -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'package.json') } | Select-Object -First 1
    if ($candidate) { $source = $candidate.FullName }
  }
  $newPackagePath = Join-Path $source 'package.json'
  if (!(Test-Path -LiteralPath $newPackagePath -PathType Leaf)) { throw 'The downloaded archive does not contain the application package.' }
  $newPackage = Get-Content -LiteralPath $newPackagePath -Raw | ConvertFrom-Json
  if ($newPackage.name -ne 'brawl-replay-studio' -or $newPackage.version -notmatch '^\d+\.\d+\.\d+') { throw 'Update package identity or version is invalid.' }

  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Copy-Tree $TargetDirectory $backup
  $backupReady = $true
  Log "Rollback backup created at $backup"

  Copy-Tree $source $TargetDirectory
  Log "Files copied for version $($newPackage.version)."
  $npm = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
  if (!$npm) { throw 'npm.cmd was not found. Install Node.js 22 LTS before applying updates.' }
  Push-Location $TargetDirectory
  try {
    Log 'Synchronizing npm packages.'
    & $npm.Source install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE." }
  } finally { Pop-Location }

  Log 'Update completed. Removing temporary files and restarting.'
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $ArchivePath -Force -ErrorAction SilentlyContinue
  Start-OldOrUpdatedApp
  exit 0
} catch {
  Log "UPDATE FAILED: $($_.Exception.Message)"
  if ($backupReady -and (Test-Path -LiteralPath $backup)) {
    try {
      Log 'Restoring rollback backup.'
      Copy-Tree $backup $TargetDirectory
      Log 'Rollback restoration finished.'
    } catch { Log "ROLLBACK FAILED: $($_.Exception.Message)" }
  }
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Start-OldOrUpdatedApp
  exit 1
}
