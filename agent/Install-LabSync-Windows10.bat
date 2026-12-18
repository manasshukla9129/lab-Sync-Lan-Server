@echo off
setlocal enabledelayedexpansion
title LabSync LAN - Windows 10 Lab Agent Installer

echo ========================================================
echo   LabSync LAN - Windows 10 Lab PC Installer
echo   (Auto-starts on Windows login, like Veyon Client)
echo ========================================================
echo.

:: Check Python 3
where python >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Python 3.9+ is not installed or not in PATH.
    echo Please install Python 3 from python.org and check "Add Python to PATH", then re-run this installer.
    pause
    exit /b 1
)

set "SRC_DIR=%~dp0"
set "INSTALL_DIR=%LOCALAPPDATA%\LabSyncAgent"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT_PATH=%STARTUP_DIR%\LabSyncAgent.lnk"

echo [1/5] Installing agent files to "%INSTALL_DIR%"...
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
copy /Y "%SRC_DIR%lab_agent.py" "%INSTALL_DIR%\" >nul
copy /Y "%SRC_DIR%requirements.txt" "%INSTALL_DIR%\" >nul
if exist "%SRC_DIR%Uninstall-LabSync-Windows10.bat" copy /Y "%SRC_DIR%Uninstall-LabSync-Windows10.bat" "%INSTALL_DIR%\" >nul

if exist "%SRC_DIR%config.json" (
    copy /Y "%SRC_DIR%config.json" "%INSTALL_DIR%\config.json" >nul
    echo       Pre-configured config.json copied automatically.
) else if not exist "%INSTALL_DIR%\config.json" (
    echo.
    echo [Config] Enter your LabSync Server details:
    set /p SERVER_URL="Server Network URL (shown in Admin terminal): "
    set /p AGENT_SECRET="Agent Secret Key (from Lab Control -> Settings): "
    set /p PC_NAME="Lab PC Name (leave blank for computer name): "
    set /p UNLOCK_PIN="Emergency Local Unlock PIN [246810]: "
    if "!UNLOCK_PIN!"=="" set UNLOCK_PIN=246810
    python -c "import json, sys; cfg={'server_url':sys.argv[1].strip(),'agent_secret':sys.argv[2].strip(),'pc_name':sys.argv[3].strip(),'verify_ssl':False,'emergency_unlock_pin':sys.argv[4].strip(),'thumbnail_interval_sec':4}; open(sys.argv[5],'w',encoding='utf-8').write(json.dumps(cfg,indent=2))" "!SERVER_URL!" "!AGENT_SECRET!" "!PC_NAME!" "!UNLOCK_PIN!" "%INSTALL_DIR%\config.json"
)

echo [2/5] Creating isolated Python virtual environment...
if not exist "%INSTALL_DIR%\venv\Scripts\python.exe" (
    python -m venv "%INSTALL_DIR%\venv"
)

echo [3/5] Installing required libraries (first time may take 1-2 minutes)...
"%INSTALL_DIR%\venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
"%INSTALL_DIR%\venv\Scripts\pip.exe" install -r "%INSTALL_DIR%\requirements.txt"
if %errorlevel% neq 0 (
    echo [ERROR] Package installation failed. Check internet access on this PC for first-time setup.
    pause
    exit /b 1
)

echo [4/5] Creating background launcher and Windows Startup entry...
(
    echo Set WshShell = CreateObject("WScript.Shell"^)
    echo WshShell.CurrentDirectory = "%INSTALL_DIR%"
    echo WshShell.Run """%INSTALL_DIR%\venv\Scripts\pythonw.exe"" ""%INSTALL_DIR%\lab_agent.py""", 0, False
) > "%INSTALL_DIR%\launch-agent.vbs"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut('%SHORTCUT_PATH%'); $sc.TargetPath = 'wscript.exe'; $sc.Arguments = '\"%INSTALL_DIR%\launch-agent.vbs\"'; $sc.WorkingDirectory = '%INSTALL_DIR%'; $sc.Description = 'LabSync LAN Lab PC Agent'; $sc.Save()"

echo [5/5] Starting LabSync Agent now...
start "" wscript.exe "%INSTALL_DIR%\launch-agent.vbs"

echo.
echo ========================================================
echo   INSTALLATION COMPLETE!
echo ========================================================
echo   Installed in : %INSTALL_DIR%
echo   Auto-Start   : Enabled on Windows login
echo   Transparency : Shows a visible indicator when Admin views/locks
echo   To Uninstall : Run "%INSTALL_DIR%\Uninstall-LabSync-Windows10.bat"
echo ========================================================
echo.
pause
