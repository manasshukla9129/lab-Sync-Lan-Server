@echo off
setlocal
title LabSync LAN - Windows 10 Uninstaller

echo ========================================================
echo   LabSync LAN - Uninstall Lab PC Agent
echo ========================================================
echo.

set "INSTALL_DIR=%LOCALAPPDATA%\LabSyncAgent"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT_PATH=%STARTUP_DIR%\LabSyncAgent.lnk"

echo [1/3] Stopping running LabSync Agent processes...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*lab_agent.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo [2/3] Removing Windows Startup shortcut...
if exist "%SHORTCUT_PATH%" del /F /Q "%SHORTCUT_PATH%"

echo [3/3] Removing installed files...
if exist "%INSTALL_DIR%" rmdir /S /Q "%INSTALL_DIR%"

echo.
echo LabSync Agent has been cleanly uninstalled from this PC.
pause
