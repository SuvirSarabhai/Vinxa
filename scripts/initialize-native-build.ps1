$ErrorActionPreference = 'Stop'
# Shared by both helpers; do not assume a particular Visual Studio release or edition.
if (!(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (!(Test-Path -LiteralPath $vswhere)) { throw 'Install Visual Studio C++ Build Tools with the Desktop development with C++ workload and a Windows SDK.' }
    $installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($LASTEXITCODE -ne 0 -or !$installation) { throw 'No Visual Studio installation with x64 C++ tools was found. Install the Desktop development with C++ workload.' }
    $devShell = Join-Path ($installation | Select-Object -First 1) 'Common7\Tools\Launch-VsDevShell.ps1'
    if (!(Test-Path -LiteralPath $devShell)) { throw 'The Visual Studio developer shell is missing. Repair the C++ Build Tools installation.' }
    & $devShell -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
}
if (!(Get-Command cl.exe -ErrorAction SilentlyContinue)) { throw 'The C++ compiler could not be initialized.' }
$kitRoot = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -Name KitsRoot10 -ErrorAction SilentlyContinue).KitsRoot10
if (!$kitRoot) { $kitRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10' }
$sdk = Get-ChildItem -LiteralPath (Join-Path $kitRoot 'Include') -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' -and
        (Test-Path -LiteralPath (Join-Path $_.FullName 'um\audioclientactivationparams.h')) -and
        (Test-Path -LiteralPath (Join-Path $kitRoot "Lib\$($_.Name)\ucrt\x64")) -and
        (Test-Path -LiteralPath (Join-Path $kitRoot "Lib\$($_.Name)\um\x64")) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$sdk) { throw 'Install a Windows 10/11 SDK with process-loopback headers and x64 libraries (for example 10.0.26100.0).' }
$sdkVersion = $sdk.Name
$env:INCLUDE = "$kitRoot\Include\$sdkVersion\ucrt;$kitRoot\Include\$sdkVersion\shared;$kitRoot\Include\$sdkVersion\um;$env:INCLUDE"
$env:LIB = "$kitRoot\Lib\$sdkVersion\ucrt\x64;$kitRoot\Lib\$sdkVersion\um\x64;$env:LIB"
