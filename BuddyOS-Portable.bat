@echo off
setlocal
set "ROOT=%~dp0"
set "EXE="

if exist "%ROOT%buddyos.exe" set "EXE=%ROOT%buddyos.exe"
if not defined EXE if exist "%ROOT%showcase\tauri\src-tauri\target\release\buddyos.exe" set "EXE=%ROOT%showcase\tauri\src-tauri\target\release\buddyos.exe"
if not defined EXE if exist "%ROOT%showcase\tauri\src-tauri\target\debug\buddyos.exe" set "EXE=%ROOT%showcase\tauri\src-tauri\target\debug\buddyos.exe"

if not defined EXE (
  echo [BuddyOS Portable] ERROR: buddyos.exe not found relative to "%ROOT%".
  echo Build the release binary first or place this launcher beside buddyos.exe.
  exit /b 1
)

if not defined BUDDYOS_DATA_DIR set "BUDDYOS_DATA_DIR=%USERPROFILE%\BuddyOS\Data"
echo [BuddyOS Portable] Launching "%EXE%"
echo [BuddyOS Portable] User data: "%BUDDYOS_DATA_DIR%"
start "" /D "%ROOT%" "%EXE%" %*
endlocal
