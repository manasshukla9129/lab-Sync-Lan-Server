# LabSync LAN — Lab PC Agent

Install this lightweight agent **once** on each institute computer (Windows or macOS) that you want to view, remote-control, lock, or restrict apps on from your Admin Laptop.

## 1. Install Dependencies

Requires Python 3.9+.

```bash
cd agent
pip install -r requirements.txt
```

## 2. Configure

Copy `config.example.json` to `config.json`:

```bash
cp config.example.json config.json
```

Edit `agent/config.json`:
- `server_url`: Your Admin laptop's LAN URL (printed in the server terminal and shown at the top of the web app).
- `agent_secret`: Copy from **Lab Control -> Settings & Agent Key** in the web app.
- `pc_name`: Friendly name like `Lab-PC-01` (leave blank to use the computer's hostname).
- `emergency_unlock_pin`: Local PIN so an admin physically at the PC can unlock it even if the Wi-Fi drops.

## 3. Run the Agent

```bash
python lab_agent.py
```

### macOS Permissions Note
On macOS lab computers, grant **Screen Recording** and **Accessibility** permissions to Terminal (or Python) in **System Settings -> Privacy & Security** so remote viewing and mouse/keyboard control work.

### Auto-Start on Windows Lab PCs
1. Press `Win + R`, type `shell:startup`, and press Enter.
2. Create a shortcut pointing to `pythonw.exe "C:\path\to\screenshare\agent\lab_agent.py"` so it runs silently on boot.
