# Mel's Workshop - updater. Runs on Windows PowerShell 5.1. Keep this file ASCII-only.
$ErrorActionPreference = 'Continue'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot
$TaskName = 'MelsWorkshop'
$Port = 8787

function Fail($msg) {
    Write-Host ''
    Write-Host ("PROBLEM: " + $msg) -ForegroundColor Red
    exit 1
}
function Test-App {
    try {
        $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/status" -f $Port) -UseBasicParsing -TimeoutSec 3
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}

Write-Host "=== Mel's Workshop updater ===" -ForegroundColor Cyan

Write-Host ''
Write-Host '[1/4] Getting the newest version' -ForegroundColor Cyan
$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) {
    Write-Host '      Git is not installed, so this step is skipped. (If you downloaded a ZIP, download a new ZIP and copy it over this folder, keeping the data folder and .env.)' -ForegroundColor Yellow
} elseif (-not (Test-Path (Join-Path $RepoRoot '.git'))) {
    Write-Host '      This folder was not downloaded with git, so this step is skipped.' -ForegroundColor Yellow
} else {
    & git pull --ff-only
    if ($LASTEXITCODE -ne 0) { Fail 'git pull failed (you may have local changes, or no internet). The app was not changed.' }
}

Write-Host ''
Write-Host '[2/4] Updating app files' -ForegroundColor Cyan
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) { Fail 'npm was not found. Run install.bat instead.' }
& $npmCmd.Source install --omit=dev
if ($LASTEXITCODE -ne 0) { Fail 'npm install failed. Check the internet connection and try again.' }

Write-Host ''
Write-Host '[3/4] Restarting the app' -ForegroundColor Cyan
if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    Fail 'The startup task was not found. Run install.bat first.'
}
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
# Make sure no old server is left holding the port.
$old = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*server\index.js*' }
foreach ($p in $old) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName $TaskName

Write-Host ''
Write-Host '[4/4] Checking the app answers' -ForegroundColor Cyan
$end = (Get-Date).AddSeconds(25)
$up = $false
while ((Get-Date) -lt $end) {
    if (Test-App) { $up = $true; break }
    Start-Sleep -Seconds 2
}
if (-not $up) { Fail 'The app did not answer. Look at data\server.log for the reason.' }
Write-Host ''
Write-Host 'Update complete. The app is running.' -ForegroundColor Green
exit 0
