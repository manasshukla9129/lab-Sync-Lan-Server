@echo off
setlocal
title LabSync LAN — Build Single Windows EXE Installer

echo ============================================================
echo   LabSync LAN — Building LabSync-Setup-Windows.exe
echo   (Run this once on any Windows 10/11 PC)
echo ============================================================
echo.

cd /d "%~dp0.."

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js 20+ is required on the build PC.
    pause
    exit /b 1
)

where python >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Python 3.10+ is required on the build PC.
    pause
    exit /b 1
)

if not exist dist-win mkdir dist-win

echo [1/4] Installing Node dependencies and building LabSyncServer.exe...
call npm install
call npx --yes @yao-pkg/pkg package.json --targets node20-win-x64 --output dist-win\LabSyncServer.exe
if %errorlevel% neq 0 (
    echo [ERROR] Failed to build LabSyncServer.exe
    pause
    exit /b 1
)

echo [2/4] Installing Python dependencies and PyInstaller...
python -m pip install --upgrade pip >nul 2>nul
python -m pip install -r agent\requirements.txt pyinstaller

echo [3/4] Building LabSyncAgent.exe and LabSyncServerLauncher.exe...
python -m PyInstaller --onefile --noconsole --hidden-import engineio.async_drivers.threading --hidden-import socketio --name LabSyncAgent --distpath dist-win agent\lab_agent.py
python -m PyInstaller --onefile --noconsole --name LabSyncServerLauncher --distpath dist-win installer\server_launcher.py
if %errorlevel% neq 0 (
    echo [ERROR] Failed to build Python EXEs
    pause
    exit /b 1
)

echo [4/4] Compiling LabSync-Setup-Windows.exe with Inno Setup...
set "ISCC=C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
if not exist "%ISCC%" (
    echo [INFO] Inno Setup 6 not found at "%ISCC%".
    echo Please install Inno Setup 6, then double-click installer\LabSync.iss and click Compile.
    echo Standalone EXEs are already ready inside dist-win\
    pause
    exit /b 0
)

"%ISCC%" installer\LabSync.iss
echo.
echo ============================================================
echo   DONE! Single Windows Installer Ready:
echo   dist-installer\LabSync-Setup-Windows.exe
echo ============================================================
echo.
pause
