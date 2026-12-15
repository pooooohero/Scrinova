# Pack both extensions into versioned zips under release/.
# Zip root = extension root (manifest.json at zip top level, no wrapper dir).
# Usage: powershell -File scripts\pack-extensions.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repo = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $repo 'release'
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$targets = @(
  @{ Src = 'extension-standalone'; Prefix = 'Scrinova_Extension_Standalone' },
  @{ Src = 'extension'; Prefix = 'Scrinova_Extension' }
)

foreach ($t in $targets) {
  $src = Join-Path $repo $t.Src
  $ver = (Get-Content (Join-Path $src 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  $zipPath = Join-Path $outDir ('{0}_{1}.zip' -f $t.Prefix, $ver)
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  Compress-Archive -Path (Join-Path $src '*') -DestinationPath $zipPath
  $z = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  $top = ($z.Entries | ForEach-Object { $_.FullName.Split('/')[0] } | Sort-Object -Unique) -join ', '
  $z.Dispose()
  Write-Output ('packed: ' + $zipPath + '  (top-level: ' + $top + ')')
}
