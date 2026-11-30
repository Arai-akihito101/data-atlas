param(
  [Parameter(Mandatory=$true)][ValidateSet("1", "2")][string]$Stage,
  [Parameter(Mandatory=$true)][string]$Repository,
  [Parameter(Mandatory=$true)][string]$DataRoot,
  [string]$BackupTarget
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path -LiteralPath $Repository).Path
$root = (Resolve-Path -LiteralPath $DataRoot).Path
$env:ATLAS_DELIVERY_DIR = Join-Path $root "delivery"
$env:ATLAS_ARCHIVE_DIR = Join-Path $root "archive"
if (-not (Test-Path -LiteralPath (Join-Path $repo ".atlas-collection-last-run") -PathType Leaf)) {
  throw "The original collection ledger must be restored before starting WDI."
}
if (-not (Test-Path -LiteralPath (Join-Path $env:ATLAS_DELIVERY_DIR "current.json") -PathType Leaf)) {
  throw "The persistent delivery store must be restored before starting WDI."
}
if ($BackupTarget) {
  $BackupTarget = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupTarget)
  if (Test-Path -LiteralPath $BackupTarget) {
    throw "Use a new backup target directory."
  }
}
Push-Location -LiteralPath $repo
try {
  & npm.cmd run collect:wdi:stage -- $Stage
  if ($LASTEXITCODE -ne 0) { throw "DATA ATLAS stage stopped with exit code $LASTEXITCODE" }
  if ($BackupTarget) {
    & npm.cmd run backup -- export $BackupTarget
    if ($LASTEXITCODE -ne 0) { throw "DATA ATLAS backup stopped with exit code $LASTEXITCODE" }
  }
} finally {
  Pop-Location
}
