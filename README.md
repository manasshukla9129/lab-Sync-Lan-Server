# LabSync LAN — Local Network File Share, Screen Share & Institute Lab Control

**Created by Manas Shukla**

A self-hosted, open-source **Local Network (Wi-Fi / LAN)** web software and Windows desktop suite designed for computer institutes, classrooms, and offices — works completely offline on the same router with zero internet required.

## Download Installers (Windows & macOS)

Open the **Releases** section on the right side of this GitHub repository (under **Releases → Latest**) to download:

- **Windows 10 / 11:** **`LabSync-Setup-Windows.exe`** — single unified installer for every Windows PC (includes background Lab Agent + Desktop `LabSync Server` launcher; no Node.js or Python needed).
- **macOS (Apple Silicon M1/M2/M3/M4):** **`LabSync-LAN-macOS-AppleSilicon.dmg`** — drag **`LabSync LAN.app`** into **Applications** and double-click to start the server or join the active LAN server (all controls run cleanly in your browser).

- **One single `.exe` for every PC** — no separate installer for Agent vs. Server, and no need to install Node.js or Python on lab computers.
- **Zero-terminal Server Launcher** — double-click the **`LabSync Server`** desktop icon on any installed PC to start the server and open the Admin Panel.
- **Single Active Server Lock** — only one computer runs as the Server on the LAN at a time. If a server is already running on another PC, opening `LabSync Server` on a second PC automatically connects you to the active server instead of creating a duplicate.
- **Auto-Connect on LAN** — all installed PCs with the same **Institute Lab Key** automatically discover and connect to whichever computer is currently running `LabSync Server` (within 2–3 seconds).
- **Browser-Only Access for Any Device** — any Windows, Mac, Android, or iOS device on the same Wi-Fi/LAN can open the active server's local URL (or scan the QR code) in a browser to share files and text without installing anything.

## Key Features

- **LAN File Hub:** Share files between Mobile, Mac, and Windows over local Wi-Fi/LAN; send to **All Devices** or a **specific connected device**; on-demand **Thumbnail** preview button; sender & Admin-only delete permissions.
- **Text & Clipboard Share:** Instant copy-paste of text, links, and code snippets across all connected devices with 1-click Copy & Paste.
- **Live Connected Devices & Active Server Indicator:** Shows all online Wi-Fi/LAN devices and displays the exact computer name (`Server: <PC-Name>`) currently hosting the server.
- **WebRTC Screen Share:** Share full screen or a single app window over LAN (requires HTTPS companion port `3443` or `localhost`).
- **Admin Lab Control (Hidden Entry via `/#admin`, `Ctrl/Cmd + Shift + A`, or triple-clicking the footer):**
  - Live Lab PC thumbnails grid + Remote View & Mouse/Keyboard Control (with a transparent on-screen viewing indicator)
  - Fullscreen **Screen Lock / Unlock** (single PC or All PCs) with custom message & local Emergency PIN
  - **App Allowlist Policy** (restricts lab PCs to approved apps only while protecting critical OS processes)
- **Installable Web App (PWA):** Can be added to Desktop or Mobile Home Screen for one-tap access.

## Quick Setup (Windows 10/11)

1. Download **`LabSync-Setup-Windows.exe`** from GitHub **Releases**.
2. Run it on each Windows PC (`Next → Next → Install`) and enter the **same Institute Lab Key** on all PCs.
3. On whichever PC/laptop you want to act as the Server, double-click **`LabSync Server`** on the Desktop and log in as Admin (`/#admin`).
4. All other installed PCs on the same Wi-Fi/LAN will automatically appear in **Lab Control**.

## Running from Source (macOS / Linux / Windows)

```bash
npm install
npm start
```

Open `/#admin` (or press `Ctrl/Cmd + Shift + A`) on first run to create your Admin password.

## License

MIT License
