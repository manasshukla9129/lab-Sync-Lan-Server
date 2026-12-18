#!/usr/bin/env python3
"""
LabSync LAN — Cross-Platform Desktop Server Launcher (Windows & macOS)
- No Terminal / Command Prompt needed; all controls live in the browser UI.
- Checks if another PC on the same Wi-Fi/LAN is ALREADY running LabSync Server.
  If yes, does NOT start a duplicate server — displays which PC is the active server
  and opens the public File Hub on that active server.
- If no server is running on the LAN, starts the bundled LabSyncServer binary on THIS computer.
"""

import json
import os
import platform
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
import tkinter as tk
from tkinter import messagebox, simpledialog


PORT = int(os.environ.get("PORT", "3000"))
DISCOVERY_PORT = int(os.environ.get("DISCOVERY_PORT", "41234"))
LOCAL_HOST = "127.0.0.1"
DEFAULT_LAB_KEY = "ManasLab-2026-Key"
IS_MAC = platform.system() == "Darwin"
IS_WIN = platform.system() == "Windows"
UI_FONT = "Helvetica" if IS_MAC else "Segoe UI"
MONO_FONT = "Menlo" if IS_MAC else "Consolas"


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return LOCAL_HOST


def get_base_dir() -> str:
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def get_app_data_dir() -> str:
    if IS_MAC:
        return os.path.join(os.path.expanduser("~"), "Library", "Application Support", "LabSyncLAN")
    if IS_WIN:
        base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
        return os.path.join(base, "LabSyncLAN")
    return os.path.join(os.path.expanduser("~"), ".labsync-lan")


def get_shared_config_path() -> str:
    if IS_WIN and os.environ.get("PROGRAMDATA"):
        prog_cfg = os.path.join(os.environ["PROGRAMDATA"], "LabSyncLAN", "config.json")
        if os.path.exists(prog_cfg):
            return prog_cfg
    return os.path.join(get_app_data_dir(), "config.json")


def ensure_default_config() -> str:
    cfg_path = get_shared_config_path()
    if not os.path.exists(cfg_path):
        os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
        cfg = {
            "server_url": "auto",
            "agent_secret": DEFAULT_LAB_KEY,
            "pc_name": "",
            "verify_ssl": False,
            "emergency_unlock_pin": "246810",
            "thumbnail_interval_sec": 4,
        }
        with open(cfg_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    return cfg_path


def load_lab_key() -> str:
    cfg_path = ensure_default_config()
    try:
        with open(cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return str(data.get("agent_secret") or DEFAULT_LAB_KEY)
    except Exception:
        return DEFAULT_LAB_KEY


def save_lab_key(new_key: str):
    cfg_path = ensure_default_config()
    try:
        with open(cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        data = {"server_url": "auto"}
    data["agent_secret"] = new_key.strip() or DEFAULT_LAB_KEY
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def build_url(host: str, port: int, path_suffix: str = "") -> str:
    return f"{'http'}://{host}:{port}{path_suffix}"


def is_local_server_responding() -> bool:
    try:
        with urllib.request.urlopen(build_url(LOCAL_HOST, PORT, "/api/info"), timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def discover_existing_lan_server(timeout_sec: float = 2.0) -> dict | None:
    """Checks if another PC on the LAN is already acting as LabSync Server."""
    my_ip = get_lan_ip()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.settimeout(0.5)
        sock.bind(("", 0))

        probe = json.dumps({"service": "labsync-lan-probe"}).encode("utf-8")
        deadline = time.time() + timeout_sec
        last_probe = 0.0

        while time.time() < deadline:
            now = time.time()
            if now - last_probe >= 0.7:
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
                    if host not in (my_ip, "127.0.0.1"):
                        return {
                            "host": host,
                            "hostname": payload.get("hostname") or host,
                            "port": int(payload.get("port", 3000)),
                        }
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


class ServerLauncherApp:
    def __init__(self):
        self.base_dir = get_base_dir()
        self.cfg_path = ensure_default_config()
        self.server_proc = None
        self.started_by_me = False

        self.my_hostname = socket.gethostname()
        self.my_ip = get_lan_ip()
        self.active_lan_url = build_url(self.my_ip, PORT)

        self.root = tk.Tk()
        self.root.title("LabSync LAN — by Manas Shukla")
        self.root.geometry("470x315")
        self.root.resizable(False, False)
        self.root.configure(bg="#0b1120")

        tk.Label(
            self.root,
            text="LabSync LAN Server",
            font=(UI_FONT, 17, "bold"),
            fg="#f8fafc",
            bg="#0b1120",
        ).pack(pady=(18, 2))

        tk.Label(
            self.root,
            text="by Manas Shukla • Single Active Server Protection",
            font=(UI_FONT, 10),
            fg="#94a3b8",
            bg="#0b1120",
        ).pack(pady=(0, 12))

        self.status_var = tk.StringVar(value="Checking LAN for an existing server...")
        self.status_lbl = tk.Label(
            self.root,
            textvariable=self.status_var,
            font=(UI_FONT, 10, "bold"),
            fg="#fbbf24",
            bg="#111b33",
            padx=12,
            pady=8,
            width=48,
            wraplength=420,
        )
        self.status_lbl.pack(pady=(0, 10))

        self.server_pc_var = tk.StringVar(value=f"This Computer: {self.my_hostname} ({self.my_ip})")
        tk.Label(
            self.root,
            textvariable=self.server_pc_var,
            font=(UI_FONT, 10, "bold"),
            fg="#e2e8f0",
            bg="#0b1120",
        ).pack(pady=(0, 4))

        self.url_var = tk.StringVar(value=f"LAN URL: {self.active_lan_url}")
        tk.Label(
            self.root,
            textvariable=self.url_var,
            font=(MONO_FONT, 10),
            fg="#93c5fd",
            bg="#0b1120",
        ).pack(pady=(0, 14))

        btn_frame = tk.Frame(self.root, bg="#0b1120")
        btn_frame.pack(pady=(0, 10))

        tk.Button(
            btn_frame,
            text="Open LabSync App",
            command=lambda: webbrowser.open(self.active_lan_url),
            font=(UI_FONT, 10, "bold"),
            bg="#4f46e5",
            fg="#ffffff",
            activebackground="#4338ca",
            activeforeground="#ffffff",
            padx=18,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=6)

        tk.Button(
            btn_frame,
            text="Lab Key",
            command=self.edit_lab_key,
            font=(UI_FONT, 10),
            bg="#1e293b",
            fg="#e2e8f0",
            activebackground="#334155",
            activeforeground="#ffffff",
            padx=12,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=6)

        self.exit_btn_var = tk.StringVar(value="Stop Server & Exit")
        tk.Button(
            self.root,
            textvariable=self.exit_btn_var,
            command=self.stop_and_exit,
            font=(UI_FONT, 9, "bold"),
            bg="#7f1d1d",
            fg="#fecaca",
            activebackground="#991b1b",
            activeforeground="#ffffff",
            padx=14,
            pady=6,
            relief="flat",
            cursor="hand2",
        ).pack(pady=(4, 10))

        self.root.protocol("WM_DELETE_WINDOW", self.stop_and_exit)
        threading.Thread(target=self.bootstrap_thread, daemon=True).start()

    def edit_lab_key(self):
        current = load_lab_key()
        new_key = simpledialog.askstring(
            "Institute Lab Key",
            "Enter the same Institute Lab Key used on your Windows Lab PCs:\n(Restart LabSync LAN after changing.)",
            initialvalue=current,
            parent=self.root,
        )
        if new_key and new_key.strip():
            save_lab_key(new_key.strip())
            messagebox.showinfo(
                "Lab Key Saved",
                "Institute Lab Key updated. Please close and reopen LabSync LAN to apply.",
                parent=self.root,
            )

    def find_server_binary(self) -> str | None:
        names = ["LabSyncServer.exe", "LabSyncServer"] if IS_WIN else ["LabSyncServer", "LabSyncServer.exe"]
        search_dirs = [self.base_dir]
        if IS_MAC:
            search_dirs.append(os.path.join(os.path.dirname(self.base_dir), "Resources"))
        for d in search_dirs:
            for name in names:
                candidate = os.path.join(d, name)
                if os.path.exists(candidate):
                    return candidate
        return None

    def bootstrap_thread(self):
        # 1. Check if THIS computer is already running the server
        if is_local_server_responding():
            self.root.after(0, self.on_local_ready, True)
            return

        # 2. Check if ANOTHER computer on the same LAN is already running LabSync Server
        remote = discover_existing_lan_server(timeout_sec=2.0)
        if remote:
            self.root.after(0, self.on_remote_server_found, remote)
            return

        # 3. No active server on LAN -> start bundled LabSyncServer on THIS computer
        self.root.after(0, lambda: self.status_var.set("No other server on LAN — starting on THIS computer..."))
        server_bin = self.find_server_binary()
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if IS_WIN else 0

        env = os.environ.copy()
        env["PORT"] = str(PORT)
        env["LABSYNC_DATA_DIR"] = get_app_data_dir()
        env["LABSYNC_CONFIG_PATH"] = self.cfg_path
        env["AGENT_SECRET"] = load_lab_key()

        try:
            if server_bin:
                self.server_proc = subprocess.Popen(
                    [server_bin],
                    cwd=self.base_dir,
                    env=env,
                    creationflags=creationflags,
                )
            else:
                self.server_proc = subprocess.Popen(
                    ["node", os.path.join(self.base_dir, "server", "index.js")],
                    cwd=self.base_dir,
                    env=env,
                    creationflags=creationflags,
                )
            self.started_by_me = True
        except Exception as exc:
            self.root.after(
                0,
                lambda: messagebox.showerror(
                    "LabSync Server Error", f"Could not start server:\n{exc}"
                ),
            )
            return

        for _ in range(40):
            if is_local_server_responding():
                self.root.after(0, self.on_local_ready, False)
                return
            time.sleep(0.25)

        self.root.after(
            0,
            lambda: self.status_var.set("Server started — click Open LabSync App"),
        )

    def on_remote_server_found(self, remote: dict):
        host = remote["host"]
        port = remote["port"]
        hostname = remote["hostname"]
        self.active_lan_url = build_url(host, port)
        self.status_var.set(f"Active Server already running on {hostname} (Duplicate blocked)")
        self.status_lbl.configure(fg="#38bdf8")
        self.server_pc_var.set(f"Active Server PC: {hostname} ({host})")
        self.url_var.set(f"LAN URL: {self.active_lan_url}")
        self.exit_btn_var.set("Close Window")
        webbrowser.open(self.active_lan_url)

    def on_local_ready(self, already_running: bool):
        if already_running:
            self.status_var.set("THIS computer is already the Active Server on LAN")
            self.exit_btn_var.set("Close Window")
        else:
            self.status_var.set("THIS computer is now the Active Server • Lab PCs auto-connecting!")
        self.status_lbl.configure(fg="#34d399")
        self.server_pc_var.set(f"Active Server PC: {self.my_hostname} ({self.my_ip})")
        self.url_var.set(f"LAN URL: {self.active_lan_url}")
        webbrowser.open(self.active_lan_url)

    def stop_and_exit(self):
        if self.server_proc and self.started_by_me:
            try:
                self.server_proc.terminate()
                self.server_proc.wait(timeout=3)
            except Exception:
                try:
                    self.server_proc.kill()
                except Exception:
                    pass
        self.root.destroy()

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    ServerLauncherApp().run()
