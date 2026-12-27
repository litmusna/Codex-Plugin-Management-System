@echo off
setlocal
set "NoDefaultCurrentDirectoryInExePath=1"
echo Codex Plugin Management System 0.4.0
echo.
echo Close ChatGPT, including its system tray icon, before installing.
echo This installer creates shortcuts for the current Windows user.
echo.
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 or later is required. Install it from https://nodejs.org/
  echo Then close this window and run Install.cmd again.
  goto failed
)
node.exe "%~dp0install.cjs"
if errorlevel 1 goto failed
echo.
echo Installed. Launch Codex using the new desktop shortcut with parentheses.
echo Press Ctrl+Alt+M in the main window to open Plugin Management.
echo The initial Mods folder is empty on a new installation.
if not "%CODEX_MOD_NONINTERACTIVE%"=="1" pause
exit /b 0
:failed
echo.
echo Setup did not finish. Check the message above and the README.
if not "%CODEX_MOD_NONINTERACTIVE%"=="1" pause
exit /b 1
