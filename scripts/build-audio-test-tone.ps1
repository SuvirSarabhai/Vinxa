$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'initialize-native-build.ps1')
$output = Join-Path $repo 'build\meeting-audio'
New-Item -ItemType Directory -Force -Path $output | Out-Null
Push-Location $output
try {
    & cl.exe /nologo /std:c++17 /EHsc /W4 /O2 /MT (Join-Path $repo 'native\meeting-audio\test-tone.cpp') /Fe:test-tone.exe /link Winmm.lib
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic audio source compilation failed.' }
} finally { Pop-Location }
