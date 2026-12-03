@echo off
setlocal
if not exist "%~dp0Uninstall Vinxa Desktop.exe" (
  echo The installed Vinxa uninstaller was not found beside this launcher.
  echo Run this file from the installed application directory.
  pause
  exit /b 1
)
echo This uninstalls Vinxa and removes its default local profile data.
echo Meetings, recordings, notes, saved keys and settings in that profile are removed.
echo Exported copies and separately downloaded model caches are not removed.
echo This cannot be undone. Choose N to keep everything.
choice /C YN /N /M "Uninstall and delete local profile data? [Y/N] "
if errorlevel 2 exit /b 0
if not errorlevel 1 exit /b 0
start "" /wait "%~dp0Uninstall Vinxa Desktop.exe" --delete-app-data
endlocal
