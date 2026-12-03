# Select the desktop client JSON locally. This script never reads it into PowerShell.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$picker = New-Object System.Windows.Forms.OpenFileDialog
$picker.InitialDirectory = Join-Path $env:USERPROFILE 'Downloads'
$picker.Filter = 'Google OAuth client JSON (*.json)|*.json'
$picker.Title = 'Select DATA ATLAS Drive OAuth client JSON'
try {
  if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }
  & node (Join-Path $PSScriptRoot 'connect-atlas-drive.mjs') $picker.FileName
  if ($LASTEXITCODE -ne 0) { throw 'DATA ATLAS Drive setup did not complete.' }
} finally {
  $picker.Dispose()
}
