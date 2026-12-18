#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=================================================="
echo "  LabSync LAN - One-Time macOS Lab PC Setup"
echo "=================================================="
echo ""

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] python3 is not installed. Please install Python 3.9+ first."
  exit 1
fi

echo "[1/3] Creating virtual environment and installing dependencies..."
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip >/dev/null 2>&1 || true
pip install -r requirements.txt

if [ -f "config.json" ]; then
  echo ""
  echo "[2/3] Pre-configured config.json detected! Skipping manual key entry."
else
  echo ""
  echo "[2/3] Configuring Lab PC connection..."
  read -r -p "Enter Admin Server Network URL (shown in Admin terminal): " SERVER_URL
  read -r -p "Paste Agent Secret Key (from Lab Control -> Settings): " AGENT_SECRET
  read -r -p "Enter Lab PC Name (leave blank for default hostname): " PC_NAME
  read -r -p "Emergency Local Unlock PIN [246810]: " UNLOCK_PIN
  UNLOCK_PIN="${UNLOCK_PIN:-246810}"

  python3 - "$SERVER_URL" "$AGENT_SECRET" "$PC_NAME" "$UNLOCK_PIN" << 'PYEOF'
import json, sys
cfg = {
    "server_url": sys.argv[1].strip(),
    "agent_secret": sys.argv[2].strip(),
    "pc_name": sys.argv[3].strip(),
    "verify_ssl": False,
    "emergency_unlock_pin": sys.argv[4].strip(),
    "thumbnail_interval_sec": 4,
}
with open("config.json", "w", encoding="utf-8") as f:
    json.dump(cfg, f, indent=2)
PYEOF
fi

echo ""
echo "[3/3] Setup complete!"
echo "Reminder: Grant Screen Recording & Accessibility permissions to Terminal in System Settings -> Privacy & Security."
echo "Note: A visible status indicator is shown whenever Lab Admin views or locks this system."
echo ""
read -r -p "Start LabSync Agent now? (y/N): " START_NOW
if [[ "${START_NOW:-N}" =~ ^[Yy]$ ]]; then
  python3 lab_agent.py
fi
