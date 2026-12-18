#!/usr/bin/env python3
"""
LabSync LAN — One-Click Desktop Server Launcher (No Terminal Needed)
- Checks if another PC on the same Wi-Fi/LAN is ALREADY running LabSync Server.
  If yes, does NOT start a duplicate server — displays which PC is the active server
  and opens its Admin Panel directly!
- If no server is running on the LAN, starts LabSyncServer.exe silently on THIS PC.
"""

import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
import tkinter as tk
from tkinter import messagebox


PORT = int(os.environ.get("PORT", "3000"))
DISCOVERY_PORT = int(os.environ.get("DISCOVERY_PORT", "41234"))
LOCAL_HOST = "127.0.0.1"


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
        self.server_proc = None
        self.started_by_me = False

        self.my_hostname = socket.gethostname()
        self.my_ip = get_lan_ip()
        self.active_lan_url = build_url(self.my_ip, PORT)
        self.active_admin_url = build_url("localhost", PORT, "/#admin")

        self.root = tk.Tk()
        self.root.title("LabSync LAN — by Manas Shukla")
        self.root.geometry("460x305")
        self.root.resizable(False, False)
        self.root.configure(bg="#0b1120")

        tk.Label(
            self.root,
            text="LabSync LAN Server",
            font=("Segoe UI", 16, "bold"),
            fg="#f8fafc",
            bg="#0b1120",
        ).pack(pady=(16, 2))

        tk.Label(
            self.root,
            text="by Manas Shukla • Single Active Server Protection",
            font=("Segoe UI", 9),
            fg="#94a3b8",
            bg="#0b1120",
        ).pack(pady=(0, 12))

        self.status_var = tk.StringVar(value="Checking LAN for an existing server...")
        self.status_lbl = tk.Label(
            self.root,
            textvariable=self.status_var,
            font=("Segoe UI", 10, "bold"),
            fg="#fbbf24",
            bg="#111b33",
            padx=12,
            pady=8,
            width=48,
            wraplength=410,
        )
        self.status_lbl.pack(pady=(0, 10))

        self.server_pc_var = tk.StringVar(value=f"This PC: {self.my_hostname} ({self.my_ip})")
        tk.Label(
            self.root,
            textvariable=self.server_pc_var,
            font=("Segoe UI", 10, "bold"),
            fg="#e2e8f0",
            bg="#0b1120",
        ).pack(pady=(0, 4))

        self.url_var = tk.StringVar(value=f"LAN URL: {self.active_lan_url}")
        tk.Label(
            self.root,
            textvariable=self.url_var,
            font=("Consolas", 10),
            fg="#93c5fd",
            bg="#0b1120",
        ).pack(pady=(0, 14))

        btn_frame = tk.Frame(self.root, bg="#0b1120")
        btn_frame.pack(pady=(0, 10))

        tk.Button(
            btn_frame,
            text="Open Admin Panel",
            command=lambda: webbrowser.open(self.active_admin_url),
            font=("Segoe UI", 10, "bold"),
            bg="#4f46e5",
            fg="#ffffff",
            activebackground="#4338ca",
            activeforeground="#ffffff",
            padx=14,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=6)

        tk.Button(
            btn_frame,
            text="Open File Hub",
            command=lambda: webbrowser.open(self.active_lan_url),
            font=("Segoe UI", 10),
            bg="#1e293b",
            fg="#f1f5f9",
            activebackground="#334155",
            activeforeground="#ffffff",
            padx=14,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=6)

        self.exit_btn_var = tk.StringVar(value="Stop Server & Exit")
        tk.Button(
            self.root,
            textvariable=self.exit_btn_var,
            command=self.stop_and_exit,
            font=("Segoe UI", 9, "bold"),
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

    def bootstrap_thread(self):
        # 1. Check if THIS PC is already running the server
        if is_local_server_responding():
            self.root.after(0, self.on_local_ready, True)
            return

        # 2. Check if ANOTHER PC on the same LAN is already running LabSync Server
        remote = discover_existing_lan_server(timeout_sec=2.0)
        if remote:
            self.root.after(0, self.on_remote_server_found, remote)
            return

        # 3. No active server on LAN -> start LabSyncServer.exe on THIS PC
        self.root.after(0, lambda: self.status_var.set("No other server on LAN — starting on THIS PC..."))
        server_exe = os.path.join(self.base_dir, "LabSyncServer.exe")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        env = os.environ.copy()
        env["PORT"] = str(PORT)

        try:
            if os.path.exists(server_exe):
                self.server_proc = subprocess.Popen(
                    [server_exe],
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
            lambda: self.status_var.set("Server started — click Open Admin Panel"),
        )

    def on_remote_server_found(self, remote: dict):
        host = remote["host"]
        port = remote["port"]
        hostname = remote["hostname"]
        self.active_lan_url = build_url(host, port)
        self.active_admin_url = build_url(host, port, "/#admin")
        self.status_var.set(f"Active Server already running on {hostname} (Duplicate blocked)")
        self.status_lbl.configure(fg="#38bdf8")
        self.server_pc_var.set(f"Active Server PC: {hostname} ({host})")
        self.url_var.set(f"LAN URL: {self.active_lan_url}")
        self.exit_btn_var.set("Close Window")
        webbrowser.open(self.active_admin_url)

    def on_local_ready(self, already_running: bool):
        if already_running:
            self.status_var.set("THIS PC is already the Active Server on LAN")
            self.exit_btn_var.set("Close Window")
        else:
            self.status_var.set("THIS PC is now the Active Server • Lab PCs auto-connecting!")
        self.status_lbl.configure(fg="#34d399")
        self.server_pc_var.set(f"Active Server PC: {self.my_hostname} ({self.my_ip})")
        self.url_var.set(f"LAN URL: {self.active_lan_url}")
        webbrowser.open(self.active_admin_url)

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
