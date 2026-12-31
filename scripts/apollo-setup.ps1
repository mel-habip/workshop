# Run once from this computer to give Claude read-only access to the laptop. You type the laptop's password
# into the sudo prompt; it is not saved anywhere. Undo with -Undo.
#   .\scripts\apollo-setup.ps1 -Laptop mel@<laptop address>
param(
  [Parameter(Mandatory)][string]$Laptop,   # your own sign-in on the laptop, as user@address
  [switch]$Undo
)
$ErrorActionPreference = 'Stop'
$ssh = Join-Path $HOME '.ssh'
$key = Join-Path $ssh 'id_ed25519_apollo_reader'
$config = Join-Path $ssh 'config'
$begin = '# >>> apollo-reader (Mel''s Workshop)'
$end = '# <<< apollo-reader'
$address = $Laptop.Split('@')[-1]

# Sign in as yourself: use the existing apollo key if there is one, otherwise ssh asks for the password.
$mine = Join-Path $ssh 'id_ed25519_apollo'
$auth = @()
if (Test-Path $mine) { $auth = @('-i', $mine) }

if (-not $Undo -and -not (Test-Path $key)) {
  New-Item -ItemType Directory -Force $ssh | Out-Null
  cmd /c "ssh-keygen -q -t ed25519 -N `"`" -C claude-reader -f `"$key`""
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the key.' }
}

# Copy the laptop-side files into a private temporary folder there, run them with sudo, remove the folder.
$remote = (ssh @auth $Laptop 'mktemp -d /tmp/reader-setup.XXXXXX').Trim()
if ($LASTEXITCODE -ne 0 -or $remote -notmatch '^/tmp/reader-setup\.\w+$') { throw 'Could not sign in to the laptop.' }
$files = @('setup.sh', 'client.mjs', 'export.mjs') | ForEach-Object { Join-Path $PSScriptRoot "reader\$_" }
if (-not $Undo) { $files += "$key.pub" }
scp -q @auth @files "${Laptop}:$remote/"
if ($LASTEXITCODE -ne 0) { throw 'Could not copy the files to the laptop.' }
$arg = if ($Undo) { '--undo' } else { "$remote/id_ed25519_apollo_reader.pub" }
ssh -t @auth $Laptop "sed -i 's/\r$//' $remote/setup.sh; sudo bash $remote/setup.sh $arg; code=`$?; rm -rf $remote; exit `$code"
if ($LASTEXITCODE -ne 0) { throw 'The laptop part did not finish. The messages above say why.' }

# This computer: add or remove the "apollo-reader" shortcut in the SSH settings.
$text = if (Test-Path $config) { [IO.File]::ReadAllText($config) } else { '' }
$text = [regex]::Replace($text, "(?s)$([regex]::Escape($begin)).*?$([regex]::Escape($end))\r?\n?", '')
if ($Undo) {
  Remove-Item -Force -ErrorAction SilentlyContinue $key, "$key.pub"
} else {
  if ($text -and -not $text.EndsWith("`n")) { $text += "`n" }
  $text += @($begin, 'Host apollo-reader', "  HostName $address", '  User workshop-reader',
    '  IdentityFile ~/.ssh/id_ed25519_apollo_reader', '  IdentitiesOnly yes', '  BatchMode yes', $end, '') -join "`n"
}
[IO.File]::WriteAllText($config, $text)
if ($Undo) { Write-Host 'Undone on both computers.' } else { Write-Host 'Done. Test it with: ssh apollo-reader status' }
