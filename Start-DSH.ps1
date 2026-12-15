param([int]$Port = 4181,[switch]$Offline)
$ErrorActionPreference = 'Stop'
$oldPath = $env:Path
$oldPort = $env:FPE_PORT
Push-Location -LiteralPath $PSScriptRoot
try {
  $env:Path = "$PSScriptRoot\.tools\node-v24.24.0-win-x64;$oldPath"
  if ((node --version) -ne 'v24.24.0') { throw 'Node.js 24.24.0 required' }
  if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid port' }
  if (!(Test-Path -LiteralPath 'node_modules\.bin\tsx.cmd')) {
    npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Installation failed' }
  }
  if (!(Test-Path -LiteralPath 'runtime\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js')) {
    npm.cmd ci --prefix runtime/dsh --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'DSH installation failed' }
  }
  $env:FPE_PORT = "$Port"
  npm.cmd run build
  if ($LASTEXITCODE) { throw 'Build failed' }
  if ($Offline) { node --import tsx apps/server/src/dsh.ts --offline }
  else { node --import tsx apps/server/src/dsh.ts }
} finally {
  Pop-Location
  $env:Path = $oldPath
  $env:FPE_PORT = $oldPort
}
