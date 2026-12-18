@echo off
setlocal
title LabSync LAN - Build Standalone Windows EXE

echo ========================================================
echo   Build Standalone LabSyncAgent.exe (No Python needed on Lab PCs)
echo ========================================================
echo.

cd /d "%~dp0"
python -m pip install -r requirements.txt pyinstaller
if %errorlevel% neq 0 (
    echo [ERROR] Failed to install build dependencies.
    pause
    exit /b 1
)

python -m PyInstaller --onefile --noconsole --name LabSyncAgent lab_agent.py
if %errorlevel% neq 0 (
    echo [ERROR] PyInstaller build failed.
    pause
    exit /b 1
)

echo.
echo Build complete! Copy "dist\LabSyncAgent.exe" alongside "config.json" to any Windows 10 PC.
pause
