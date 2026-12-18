#!/usr/bin/env python3
"""
LabSync App — Ultra-Lightweight Standalone Desktop Client (Windows & macOS)
- Separate from LabSync Server: students & users double-click 'LabSync App' to open
  LabSync directly in a clean standalone app window (no browser tabs/address bar needed).
- Auto-discovers whichever PC on the Wi-Fi/LAN is currently running LabSync Server.
- Uses built-in Edge/Chrome --app mode (zero extra RAM bloat, fast on all PCs).
"""

import json
import os
import platform
import shutil
import socket
import subprocess
import time
import urllib.request
import webbrowser
import tkinter as tk
from tkinter import messagebox


DISCOVERY_PORT = int(os.environ.get("DISCOVERY_PORT", "41234"))
DEFAULT_PORT = int(os.environ.get("PORT", "3000"))
IS_WIN = platform.system() == "Windows"


def build_url(host: str, port: int) -> str:
    return f"{'http'}://{host}:{port}"


def is_local_server_up() -> bool:
    try:
        with urllib.request.urlopen(build_url("127.0.0.1", DEFAULT_PORT) + "/api/info", timeout=1.2) as r:
            return r.status == 200
    except Exception:
        return False


def discover_lan_server(timeout_sec: float = 3.5) -> str | None:
    if is_local_server_up():
        return build_url("localhost", DEFAULT_PORT)

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.settimeout(0.6)
        sock.bind(("", 0))

        probe = json.dumps({"service": "labsync-lan-probe"}).encode("utf-8")
        deadline = time.time() + timeout_sec
        last_probe = 0.0

        while time.time() < deadline:
            now = time.time()
            if now - last_probe >= 0.8:
                try:
                    sock.sendto(probe, ("255.255.255.255", DISCOVERY_PORT))
                except OSError:
                    pass
                last_probe = now
            try:
                data, addr = sock.recvfrom(4096)
                payload = json.loads(data.decode("utf-8", errors="ignore"))
                if payload.get("service") == "labsync-lan" and payload.get("port"):
                    host = payload.get("host") or addr[0]
                    port = int(payload.get("port", DEFAULT_PORT))
                    return build_url(host, port)
            except socket.timeout:
                continue
            except Exception:
                continue
    finally:
        try:
            sock.close()
        except Exception:
            pass
    return None


def find_app_mode_browser() -> str | None:
    if IS_WIN:
        candidates = [
            os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
            os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
            os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
            os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
            os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
        ]
        for c in candidates:
            if c and os.path.exists(c):
                return c
    return shutil.which("msedge") or shutil.which("google-chrome") or shutil.which("chromium")


def launch_standalone_window(url: str):
    browser = find_app_mode_browser()
    if browser:
        try:
            subprocess.Popen([
                browser,
                f"--app={url}",
                "--window-size=1220,820",
                f"--unsafely-treat-insecure-origin-as-secure={url}",
            ])
            return
        except Exception:
            pass
    webbrowser.open(url)


def main():
    url = discover_lan_server(timeout_sec=3.5)
    if url:
        launch_standalone_window(url)
        return

    root = tk.Tk()
    root.withdraw()
    messagebox.showinfo(
        "LabSync App — Waiting for Server",
        "No active LabSync Server found on this Wi-Fi / LAN right now.\n\n"
        "Please make sure your Institute/Teacher PC has opened 'LabSync Server', "
        "and that this PC is connected to the same Wi-Fi/LAN.",
    )
    root.destroy()


if __name__ == "__main__":
    main()
