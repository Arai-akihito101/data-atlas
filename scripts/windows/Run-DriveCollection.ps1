[CmdletBinding(DefaultParameterSetName="Wdi")]
param(
  [Parameter(Mandatory=$true, ParameterSetName="Wdi")][ValidateSet("1", "2")][string]$Stage,
  [Parameter(Mandatory=$true, ParameterSetName="Eurostat")][ValidatePattern("^[a-z0-9-]{1,64}$")][string]$EurostatRun,
  [Parameter(ParameterSetName="Eurostat")][ValidateSet("eurostat-renewable-share", "eurostat-population-jan1", "eurostat-gdp-current-eur")][string]$EurostatProfile = "eurostat-renewable-share",
  [Parameter(Mandatory=$true)][string]$Repository,
  [Parameter(Mandatory=$true)][string]$DataRoot,
  [Parameter(Mandatory=$true)][string]$DriveFolder
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path -LiteralPath $Repository).Path
$root = (Resolve-Path -LiteralPath $DataRoot).Path
$drive = (Resolve-Path -LiteralPath $DriveFolder).Path
$env:ATLAS_DELIVERY_DIR = Join-Path $root "delivery"
$env:ATLAS_ARCHIVE_DIR = Join-Path $root "archive"
foreach ($ledger in @(".atlas-collection-last-run", ".atlas-eurostat-last-run")) {
  if ($ledger -eq ".atlas-eurostat-last-run" -and -not $EurostatRun) { continue }
  $path = Join-Path $repo $ledger
  if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or [IO.File]::ReadAllText($path) -notmatch "^[1-9][0-9]{0,15}$") {
    throw "Restore the collection ledger $ledger before starting."
  }
}
if (-not (Test-Path -LiteralPath (Join-Path $env:ATLAS_DELIVERY_DIR "current.json") -PathType Leaf)) {
  throw "Restore the persistent delivery store before starting."
}
$pending = Join-Path $root ".atlas-drive-backup-pending"
$gate = [IO.File]::Open((Join-Path $root ".atlas-drive-run.lock"), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try {
  Push-Location -LiteralPath $repo
  try {
    if (Test-Path -LiteralPath $pending) {
      & npm.cmd run backup -- export-drive $drive
      if ($LASTEXITCODE -ne 0) { throw "Previous Drive backup is still pending." }
      Remove-Item -LiteralPath $pending
      return
    }
    [IO.File]::WriteAllText($pending, [DateTimeOffset]::UtcNow.ToString("o"))
    if ($EurostatRun) {
      & npm.cmd run collect:eurostat -- $EurostatRun $EurostatProfile
    } else {
      & npm.cmd run collect:wdi:stage -- $Stage
    }
    $collectionStatus = $LASTEXITCODE
    # A failed collection can still advance the ledger before contacting the source.
    & npm.cmd run backup -- export-drive $drive
    if ($LASTEXITCODE -ne 0) {
      throw "Collection status $collectionStatus. Drive backup failed with exit code $LASTEXITCODE."
    }
    Remove-Item -LiteralPath $pending
    if ($collectionStatus -ne 0) { throw "Collection stopped with exit code $collectionStatus." }
  } finally {
    Pop-Location
  }
} finally {
  $gate.Dispose()
}
