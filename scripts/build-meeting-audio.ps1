$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'initialize-native-build.ps1')
$output = Join-Path $repo 'build\meeting-audio'
New-Item -ItemType Directory -Force -Path $output | Out-Null
Push-Location $output
try {
    & cl.exe /nologo /std:c++17 /EHsc /W4 /O2 /MT /DUNICODE /D_UNICODE /guard:cf (Join-Path $repo 'native\meeting-audio\main.cpp') /Fe:vinxa-meeting-audio.exe /link /DYNAMICBASE /NXCOMPAT /guard:cf Ole32.lib Mmdevapi.lib User32.lib
    if ($LASTEXITCODE -ne 0) { throw 'Meeting audio helper compilation failed.' }
    Copy-Item -LiteralPath (Join-Path $repo 'native\meeting-audio\THIRD_PARTY_LICENSE.txt') -Destination $output
    & .\vinxa-meeting-audio.exe --version
    if ($LASTEXITCODE -ne 0) { throw 'Meeting audio helper smoke check failed.' }
} finally { Pop-Location }
