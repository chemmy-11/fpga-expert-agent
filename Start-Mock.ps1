param([int]$Port = 4180)
$ErrorActionPreference = 'Stop'
$nodeRoot = Join-Path $PSScriptRoot '.tools\node-v24.24.0-win-x64'
$originalPath = $env:Path
$originalPort = $env:FPE_PORT
Push-Location -LiteralPath $PSScriptRoot
try {
  if (Test-Path -LiteralPath (Join-Path $nodeRoot 'node.exe')) { $env:Path = "$nodeRoot;$env:Path" }
  if ((node --version) -ne 'v24.24.0') { throw 'Node.js 24.24.0 required' }
  if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid port' }
  if (-not (Test-Path -LiteralPath 'node_modules\.bin\tsx.cmd')) {
    npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Installation failed' }
  }
  $env:FPE_PORT = "$Port"
  npm.cmd run dev:mock
  if ($LASTEXITCODE) { throw 'Mock startup failed' }
} finally {
  Pop-Location
  $env:Path = $originalPath
  $env:FPE_PORT = $originalPort
}
