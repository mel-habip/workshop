# Mel's Workshop - one-click installer. Safe to run again at any time.
# Runs on stock Windows PowerShell 5.1. Keep this file ASCII-only.
$ErrorActionPreference = 'Continue'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot
$TaskName = 'MelsWorkshop'
$Port = 8787
$Total = 7

function Step($n, $msg) { Write-Host ''; Write-Host ("[{0}/{1}] {2}" -f $n, $Total, $msg) -ForegroundColor Cyan }
function Ok($msg)   { Write-Host ("      OK: " + $msg) -ForegroundColor Green }
function Info($msg) { Write-Host ("      " + $msg) }
function Warn2($msg){ Write-Host ("      NOTE: " + $msg) -ForegroundColor Yellow }
function Fail($msg) {
    Write-Host ''
    Write-Host ("PROBLEM: " + $msg) -ForegroundColor Red
    Write-Host 'The installer stopped. Fix the problem above, then double-click install.bat again.' -ForegroundColor Red
    exit 1
}
function Refresh-Path {
    $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $u = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = $m + ';' + $u
}
function Get-NodeMajor {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { return 0 }
    $v = (& node -v 2>$null)
    if ($v -match '^v(\d+)\.') { return [int]$Matches[1] }
    return 0
}
function Have-Winget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }
function Need-Winget {
    if (-not (Have-Winget)) {
        Fail ("Windows Package Manager (winget) was not found. Open the Microsoft Store, search for 'App Installer' (made by Microsoft), install or update it, then run install.bat again.")
    }
}
function Test-App {
    try {
        $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/status" -f $Port) -UseBasicParsing -TimeoutSec 3
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}
function Wait-App($seconds) {
    $end = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $end) {
        if (Test-App) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

Write-Host "=== Mel's Workshop installer ===" -ForegroundColor Cyan
Write-Host 'This sets everything up. It may take several minutes. Please leave the window open.'

# ---- 1. Node.js ----
Step 1 'Checking Node.js (the engine the app runs on)'
if ((Get-NodeMajor) -lt 24) {
    Need-Winget
    Info 'Installing Node.js (this can take a few minutes)...'
    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    Refresh-Path
    if ((Get-NodeMajor) -lt 24) {
        Info 'The LTS version is older than needed; trying the current Node.js release instead...'
        & winget install --id OpenJS.NodeJS -e --accept-source-agreements --accept-package-agreements
        Refresh-Path
    }
    if ((Get-NodeMajor) -lt 24) {
        Fail 'Could not get Node.js 24 or newer installed. Install it by hand from https://nodejs.org (choose the newest version), then run install.bat again.'
    }
}
$NodeExe = (Get-Command node).Source
Ok ("Node.js " + (& node -v) + " at " + $NodeExe)

# ---- 2. npm install ----
Step 2 'Installing the app files (npm install)'
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) { Fail 'npm was not found next to Node.js. Re-run install.bat; if it persists, reinstall Node.js from https://nodejs.org.' }
& $npmCmd.Source install --omit=dev
if ($LASTEXITCODE -ne 0) { Fail 'npm install failed. Check that this laptop is connected to the internet, then run install.bat again.' }
Ok 'App files installed'

# ---- 3. .env ----
Step 3 'Setting up your settings file (.env)'
$EnvFile = Join-Path $RepoRoot '.env'
if (-not (Test-Path $EnvFile)) {
    $example = Join-Path $RepoRoot '.env.example'
    if (-not (Test-Path $example)) { Fail '.env.example is missing from the app folder. Re-download the app and try again.' }
    Copy-Item $example $EnvFile
    Ok 'Created .env'
} else {
    Ok '.env already exists (kept as is)'
}
$envLines = [System.IO.File]::ReadAllLines($EnvFile)
$hasKey = $false
foreach ($l in $envLines) { if ($l -match '^\s*ANTHROPIC_API_KEY\s*=\s*\S') { $hasKey = $true } }
if ($hasKey) {
    Ok 'Anthropic API key is already set'
} else {
    Info 'The AI food logging needs an Anthropic API key. To make one: go to'
    Info 'console.anthropic.com -> API keys -> Create key, then paste it below.'
    Info 'You can press Enter to skip; everything works except AI food logging.'
    $secure = Read-Host -Prompt '      Paste your API key (hidden) or press Enter to skip' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    $plain = $plain.Trim()
    if ($plain.Length -gt 0) {
        $out = New-Object System.Collections.Generic.List[string]
        $done = $false
        foreach ($l in $envLines) {
            if ($l -match '^\s*ANTHROPIC_API_KEY\s*=') {
                if (-not $done) { $out.Add('ANTHROPIC_API_KEY=' + $plain); $done = $true }
            } else { $out.Add($l) }
        }
        if (-not $done) { $out.Insert(0, 'ANTHROPIC_API_KEY=' + $plain) }
        [System.IO.File]::WriteAllLines($EnvFile, $out.ToArray(), (New-Object System.Text.UTF8Encoding($false)))
        $plain = $null
        Ok 'API key saved'
    } else {
        Warn2 'Skipped. AI food logging is off until a key is added. Re-run install.bat any time to add it.'
    }
}

# ---- 4. Autostart ----
Step 4 'Making the app start by itself whenever the laptop turns on'
$DataDir = Join-Path $RepoRoot 'data'
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
[System.IO.File]::WriteAllText((Join-Path $DataDir 'node-path.txt'), $NodeExe, (New-Object System.Text.UTF8Encoding($false)))
$RunCmd = Join-Path $RepoRoot 'scripts\run-server.cmd'
if (-not (Test-Path $RunCmd)) { Fail 'scripts\run-server.cmd is missing. Re-download the app and try again.' }
try {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
    }
    # Stopping the task can leave the old node process holding the port with the old settings
    # (for example, without a newly added API key). End it so the fresh start is the one answering.
    $old = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*server\index.js*' }
    foreach ($p in $old) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1
    $action    = New-ScheduledTaskAction -Execute $RunCmd -WorkingDirectory $RepoRoot
    $trigger   = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description "Mel's Workshop web app" -ErrorAction Stop | Out-Null
    Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
} catch {
    Fail ("Could not set up the startup task: " + $_.Exception.Message)
}
Info 'Starting the app and waiting for it to answer...'
if (Wait-App 25) {
    Ok ("The app is running on this laptop (http://127.0.0.1:{0})" -f $Port)
} else {
    Fail ("The app did not answer within 25 seconds. Open the file data\server.log in the app folder to see why, then run install.bat again.")
}

# ---- 5. Keep awake ----
Step 5 'Keeping the laptop awake (also with the lid closed, while plugged in)'
& powercfg /change standby-timeout-ac 0
& powercfg /change hibernate-timeout-ac 0
& powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
& powercfg /setactive SCHEME_CURRENT
Ok 'While plugged in: never sleep, never hibernate, and closing the lid does nothing.'
Info 'Keep the laptop plugged in. The screen may still turn off to save power; that is fine.'

# ---- 6. Tailscale ----
Step 6 'Setting up Tailscale (the private link from your phone)'
function Find-Tailscale {
    $c = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $p = 'C:\Program Files\Tailscale\tailscale.exe'
    if (Test-Path $p) { return $p }
    return $null
}
$ts = Find-Tailscale
if (-not $ts) {
    Need-Winget
    Info 'Installing Tailscale...'
    & winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements
    Refresh-Path
    $ts = Find-Tailscale
    if (-not $ts) { Fail 'Tailscale did not install. Get it from https://tailscale.com/download/windows, install it, then run install.bat again.' }
}
Ok ("Tailscale found at " + $ts)

function Get-TsState {
    try {
        $raw = (& $ts status --json 2>$null) | Out-String
        $j = $raw | ConvertFrom-Json
        return $j
    } catch { return $null }
}
$st = Get-TsState
if (-not $st -or $st.BackendState -ne 'Running') {
    Write-Host ''
    Write-Host '      Tailscale needs you to sign in. A web address will appear below (a browser' -ForegroundColor Yellow
    Write-Host '      window may open too). Sign in there with a Tailscale account (free; you can' -ForegroundColor Yellow
    Write-Host '      use Google or Microsoft). Remember which account - you need it on your phone.' -ForegroundColor Yellow
    Write-Host ''
    & $ts up
    $end = (Get-Date).AddSeconds(180)
    while ((Get-Date) -lt $end) {
        $st = Get-TsState
        if ($st -and $st.BackendState -eq 'Running') { break }
        Start-Sleep -Seconds 3
    }
    if (-not $st -or $st.BackendState -ne 'Running') {
        Fail 'Tailscale is not signed in yet. Run install.bat again and finish the sign-in in the browser.'
    }
}
Ok 'Tailscale is connected'

Info 'Publishing the app privately to your Tailscale network...'
$serveOut = (& $ts serve --bg $Port 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
    Write-Host $serveOut
    Write-Host ''
    Write-Host 'Tailscale could not publish the app. This usually means HTTPS has not been' -ForegroundColor Yellow
    Write-Host 'enabled for your Tailscale network yet. Follow the link printed above (or go to' -ForegroundColor Yellow
    Write-Host 'https://login.tailscale.com/admin/dns, turn on "MagicDNS" and "HTTPS Certificates"),' -ForegroundColor Yellow
    Write-Host 'then double-click install.bat again.' -ForegroundColor Yellow
    Fail 'Tailscale Serve is not enabled yet.'
}
if ($serveOut.Trim().Length -gt 0) { Info $serveOut.Trim() }
Ok 'Published'

# ---- 7. Finish ----
Step 7 'All done'
$st = Get-TsState
$addr = $null
if ($st -and $st.Self -and $st.Self.DNSName) { $addr = 'https://' + $st.Self.DNSName.TrimEnd('.') }
Write-Host ''
Write-Host '=====================================================' -ForegroundColor Green
if ($addr) {
    Write-Host ("  Your app address:  " + $addr) -ForegroundColor Green
} else {
    Write-Host '  Your app address: run "tailscale status" to find this laptop''s name;' -ForegroundColor Green
    Write-Host '  the address is https:// followed by that full name.' -ForegroundColor Green
}
Write-Host '=====================================================' -ForegroundColor Green
Write-Host ''
Write-Host 'On your Android phone:'
Write-Host '  1. Install the Tailscale app from the Play Store and sign in with the SAME account.'
Write-Host '  2. Make sure Tailscale is switched on.'
Write-Host '  3. Open the address above in Chrome.'
Write-Host '  4. Chrome menu (three dots) -> "Add to Home screen" / "Install app".'
Write-Host ''
Write-Host 'Your data lives in the  data  folder (copy that whole folder to back it up).'
Write-Host 'To update the app later, double-click update.bat.'
exit 0
