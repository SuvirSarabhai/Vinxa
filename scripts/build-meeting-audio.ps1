$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$vsRoot = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools'
$devShell = Join-Path $vsRoot 'Common7\Tools\Launch-VsDevShell.ps1'
if (!(Test-Path -LiteralPath $devShell)) { throw 'Install Visual Studio 2022 C++ Build Tools and Windows SDK 10.0.26100.0.' }
& $devShell -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
$sdk = '10.0.26100.0'
$kit = 'C:\Program Files (x86)\Windows Kits\10'
$env:INCLUDE = "$kit\Include\$sdk\ucrt;$kit\Include\$sdk\shared;$kit\Include\$sdk\um;$env:INCLUDE"
$env:LIB = "$kit\Lib\$sdk\ucrt\x64;$kit\Lib\$sdk\um\x64;$env:LIB"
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
