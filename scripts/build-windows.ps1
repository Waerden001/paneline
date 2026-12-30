# Build both native x64 installers from the same release executable.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$version = node scripts/version.mjs
if ($LASTEXITCODE -ne 0) { throw 'Version check failed' }
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target.noindex'
$target = 'x86_64-pc-windows-msvc'
npm.cmd run tauri -- build --target $target --bundles 'nsis,msi'
if ($LASTEXITCODE -ne 0) { throw 'Windows build failed' }
$bundle = Join-Path $env:CARGO_TARGET_DIR "$target/release/bundle"
New-Item -Path 'dist' -ItemType Directory -Force | Out-Null
foreach ($format in @('nsis','msi')) {
    $extension = if ($format -eq 'nsis') { 'exe' } else { 'msi' }
    $files = @(Get-ChildItem -Path "$bundle/$format" -Filter "*.$extension" -File)
    if ($files.Count -ne 1 -or $files[0].Length -lt 100000) { throw "Invalid $format bundle" }
    $suffix = if ($format -eq 'nsis') { '-setup.exe' } else { '.msi' }
    $destination = "dist/PaneLine-Chat-$version-Windows-x64$suffix"
    Copy-Item -LiteralPath $files[0].FullName -Destination $destination
    Get-FileHash -Path $destination -Algorithm SHA256
}
