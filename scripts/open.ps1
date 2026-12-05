$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $project
$port = if ($env:PROOFROOM_PORT) { [int]$env:PROOFROOM_PORT } else { 4317 }
$url = "http://127.0.0.1:$port"
function Ready {
  try {
    $index = Invoke-RestMethod -TimeoutSec 2 -Uri "$url/api/runs"
    return ($null -ne $index.workerOnline -and $index.workerOnline)
  } catch { return $false }
}
if (-not (Ready)) {
  $node = (Get-Command node.exe).Source
  if (-not (Test-Path -LiteralPath 'node_modules/next')) {
    & npm.cmd ci
    if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
  }
  if (-not (Test-Path -LiteralPath '.next/BUILD_ID')) {
    & npm.cmd run build
    if ($LASTEXITCODE) { throw 'Dashboard build failed.' }
  }
  $state = if ($env:PROOFROOM_DATA) { $env:PROOFROOM_DATA } else { Join-Path $project '.proofroom' }
  New-Item -ItemType Directory -Path $state -Force | Out-Null
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $app = Start-Process -FilePath $node -ArgumentList @('scripts/launch.mjs') -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput (Join-Path $state "web-$stamp.log") -RedirectStandardError (Join-Path $state "web-$stamp-error.log") -PassThru
  $deadline = (Get-Date).AddSeconds(45)
  while (-not (Ready)) {
    if ($app.HasExited -or (Get-Date) -gt $deadline) { throw "Proofroom could not start. Check the web logs in $state." }
    Start-Sleep -Milliseconds 450
  }
}
Start-Process $url

