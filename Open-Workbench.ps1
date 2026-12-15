param([int]$Port=4181)
$ErrorActionPreference='Stop'
$prevPort=$env:FPE_PORT
Push-Location -LiteralPath $PSScriptRoot
try {
  $env:FPE_PORT="$Port"
  $node=Join-Path $PSScriptRoot '.tools\node-v24.24.0-win-x64\node.exe'
  if (!(Test-Path -LiteralPath $node)) { $node=(Get-Command node.exe).Source }
  $url=& $node --import tsx scripts/launch.ts
  if ($LASTEXITCODE -or $url -notmatch '^http://127\.0\.0\.1:[0-9]+/#launch=[0-9a-f]{64}$') { throw 'Launch failed' }
  Start-Process -FilePath $url
} finally {
  $env:FPE_PORT=$prevPort
  Pop-Location
}
