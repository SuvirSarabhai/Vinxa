$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
& 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\Tools\Launch-VsDevShell.ps1' -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
$output = Join-Path $repo 'build\meeting-audio'
New-Item -ItemType Directory -Force -Path $output | Out-Null
Push-Location $output
try {
    & cl.exe /nologo /std:c++17 /EHsc /W4 /O2 /MT (Join-Path $repo 'native\meeting-audio\test-tone.cpp') /Fe:test-tone.exe /link Winmm.lib
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic audio source compilation failed.' }
} finally { Pop-Location }
