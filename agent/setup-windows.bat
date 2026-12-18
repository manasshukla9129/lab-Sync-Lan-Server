@echo off
setlocal enabledelayedexpansion

echo ==================================================
echo   LabSync LAN - One-Time Windows Lab PC Setup
echo ==================================================
echo.

where python >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Python 3.9+ is not installed or not in PATH.
    echo Please install Python from python.org and check "Add Python to PATH".
    pause
    exit /b 1
)

cd /d "%~dp0"

echo [1/3] Installing Python dependencies...
python -m pip install --upgrade pip >nul 2>nul
python -m pip install -r requirements.txt
if %errorlevel% neq 0 (
    echo [ERROR] Failed to install dependencies.
    pause
    exit /b 1
)

if exist "config.json" (
    echo.
    echo [2/3] Pre-configured config.json detected! Skipping manual key entry.
) else (
    echo.
    echo [2/3] Configuring Lab PC connection...
    set /p SERVER_URL="Enter Admin Server Network URL (shown in Admin terminal): "
    set /p AGENT_SECRET="Paste Agent Secret Key (from Lab Control -> Settings): "
    set /p PC_NAME="Enter Lab PC Name (leave blank for default hostname): "
    set /p UNLOCK_PIN="Emergency Local Unlock PIN (default 246810): "
    if "!UNLOCK_PIN!"=="" set UNLOCK_PIN=246810
    python -c "import json, sys; cfg={'server_url':sys.argv[1].strip(),'agent_secret':sys.argv[2].strip(),'pc_name':sys.argv[3].strip(),'verify_ssl':False,'emergency_unlock_pin':sys.argv[4].strip(),'thumbnail_interval_sec':4}; open('config.json','w',encoding='utf-8').write(json.dumps(cfg,indent=2))" "!SERVER_URL!" "!AGENT_SECRET!" "!PC_NAME!" "!UNLOCK_PIN!"
)

echo.
echo [3/3] Setup complete!
echo Note: A visible status indicator is shown whenever Lab Admin views or locks this system.
echo.
set /p START_NOW="Start LabSync Agent now? (Y/N): "
if /I "%START_NOW%"=="Y" (
    python lab_agent.py
)
pause
