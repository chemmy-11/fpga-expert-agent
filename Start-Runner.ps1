$ErrorActionPreference = 'Stop'
$oldPath = $env:Path
Push-Location -LiteralPath $PSScriptRoot
try {
  $env:Path = "$PSScriptRoot\.tools\node-v24.24.0-win-x64;$oldPath"
  if ((node --version) -ne 'v24.24.0') { throw 'Node.js 24.24.0 required' }
  if (!(Test-Path -LiteralPath 'node_modules\.bin\tsx.cmd')) {
    npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Installation failed' }
  }
  node --import tsx packages/runner/src/worker.ts
  if ($LASTEXITCODE) { throw 'Runner stopped. Check the host lock and ledger.' }
} finally {
  Pop-Location
  $env:Path = $oldPath
}

