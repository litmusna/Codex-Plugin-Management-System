@echo off
setlocal
set "NoDefaultCurrentDirectoryInExePath=1"
echo Codex Plugin Management System 1.0.1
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
if "%CODEX_MOD_NONINTERACTIVE%"=="1" (
  node.exe "%~dp0install.cjs"
) else (
  node.exe "%~dp0install.cjs" --interactive
)
if "%errorlevel%"=="2" goto cancelled
if errorlevel 1 goto failed
echo.
echo Installed. Launch Codex using the new desktop shortcut with parentheses.
echo Press Ctrl+Alt+M in the main window to open Plugin Management.
if not "%CODEX_MOD_NONINTERACTIVE%"=="1" pause
exit /b 0
:cancelled
echo Installation cancelled.
exit /b 2
:failed
echo.
echo Setup did not finish. Check the message above and the README.
if not "%CODEX_MOD_NONINTERACTIVE%"=="1" pause
exit /b 1
