#!/usr/bin/env python3
"""
LabSync LAN — Cross-Platform Desktop Server Launcher (Windows & macOS)
- Single Active Server Protection: checks if another PC on LAN is already running the server.
- Auto-Start on Boot Toggle: enable/disable automatic server startup when THIS computer turns on.
- Auto-Minimize & Background Run: once server starts, window minimizes cleanly while server stays
  running in background; reopen 'LabSync Server' anytime to view status or click 'Stop Server'.
"""

import json
import os
import platform
import shutil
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
IS_AUTOSTART_BOOT = "--autostart" in sys.argv
UI_FONT = "Helvetica" if IS_MAC else "Segoe UI"
MONO_FONT = "Menlo" if IS_MAC else "Consolas"
WIN_REG_RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
WIN_REG_VALUE_NAME = "LabSyncServer"
MAC_PLIST_PATH = os.path.expanduser("~/Library/LaunchAgents/com.manasshukla.labsync.server.plist")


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


def is_autostart_enabled() -> bool:
    if IS_WIN:
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, WIN_REG_RUN_KEY, 0, winreg.KEY_READ) as key:
                val, _ = winreg.QueryValueEx(key, WIN_REG_VALUE_NAME)
                return bool(val)
        except Exception:
            return False
    if IS_MAC:
        return os.path.exists(MAC_PLIST_PATH)
    return False


def set_autostart_enabled(enable: bool) -> bool:
    exe_path = os.path.abspath(sys.executable) if getattr(sys, "frozen", False) else os.path.abspath(__file__)
    if IS_WIN:
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, WIN_REG_RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
                if enable:
                    cmd = f'"{exe_path}" --autostart'
                    winreg.SetValueEx(key, WIN_REG_VALUE_NAME, 0, winreg.REG_SZ, cmd)
                else:
                    try:
                        winreg.DeleteValue(key, WIN_REG_VALUE_NAME)
                    except FileNotFoundError:
                        pass
            return True
        except Exception:
            return False
    if IS_MAC:
        try:
            if enable:
                os.makedirs(os.path.dirname(MAC_PLIST_PATH), exist_ok=True)
                plist = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>com.manasshukla.labsync.server</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe_path}</string>
        <string>--autostart</string>
    </array>
    <key>RunAtLoad</key><true/>
</dict>
</plist>
"""
                with open(MAC_PLIST_PATH, "w", encoding="utf-8") as f:
                    f.write(plist)
            else:
                if os.path.exists(MAC_PLIST_PATH):
                    os.remove(MAC_PLIST_PATH)
            return True
        except Exception:
            return False
    return False


def build_url(host: str, port: int, path_suffix: str = "") -> str:
    return f"{'http'}://{host}:{port}{path_suffix}"


def is_local_server_responding() -> bool:
    try:
        with urllib.request.urlopen(build_url(LOCAL_HOST, PORT, "/api/info"), timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def open_labsync_ui(base_dir: str, url: str):
    if IS_WIN:
        client_app = os.path.join(base_dir, "LabSyncClientApp.exe")
        if os.path.exists(client_app):
            try:
                subprocess.Popen([client_app])
                return
            except Exception:
                pass
        for b in (
            os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
            os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
            os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
        ):
            if b and os.path.exists(b):
                try:
                    subprocess.Popen([b, f"--app={url}", "--window-size=1220,820"])
                    return
                except Exception:
                    pass
    webbrowser.open(url)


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


def find_server_binary(base_dir: str) -> str | None:
    names = ["LabSyncServer.exe", "LabSyncServer"] if IS_WIN else ["LabSyncServer", "LabSyncServer.exe"]
    search_dirs = [base_dir]
    if IS_MAC:
        search_dirs.append(os.path.join(os.path.dirname(base_dir), "Resources"))
    for d in search_dirs:
        for name in names:
            candidate = os.path.join(d, name)
            if os.path.exists(candidate):
                return candidate
    return None


def launch_server_process(base_dir: str, cfg_path: str):
    server_bin = find_server_binary(base_dir)
    creationflags = 0
    if IS_WIN:
        creationflags = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        )

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LABSYNC_DATA_DIR"] = get_app_data_dir()
    env["LABSYNC_CONFIG_PATH"] = cfg_path
    env["AGENT_SECRET"] = load_lab_key()

    if server_bin:
        return subprocess.Popen(
            [server_bin],
            cwd=base_dir,
            env=env,
            creationflags=creationflags,
            start_new_session=not IS_WIN,
        )
    return subprocess.Popen(
        ["node", os.path.join(base_dir, "server", "index.js")],
        cwd=base_dir,
        env=env,
        creationflags=creationflags,
        start_new_session=not IS_WIN,
    )


def stop_local_server_cleanly(server_proc=None):
    # 1. Request graceful shutdown via localhost-only API (clears session files/chats)
    try:
        req = urllib.request.Request(
            build_url(LOCAL_HOST, PORT, "/api/server/shutdown"),
            data=b"{}",
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=2.0):
            pass
        time.sleep(0.4)
    except Exception:
        pass

    # 2. Terminate tracked child process if still alive
    if server_proc:
        try:
            server_proc.terminate()
            server_proc.wait(timeout=2)
        except Exception:
            try:
                server_proc.kill()
            except Exception:
                pass

    # 3. Fallback process cleanup if server is still listening on this PC
    if is_local_server_responding():
        try:
            if IS_WIN:
                subprocess.run(
                    ["taskkill", "/F", "/IM", "LabSyncServer.exe"],
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            else:
                subprocess.run(["pkill", "-f", "LabSyncServer"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass


def run_silent_autostart():
    """Runs silently on PC boot when Auto-start Server is enabled."""
    base_dir = get_base_dir()
    cfg_path = ensure_default_config()
    if is_local_server_responding():
        return
    if discover_existing_lan_server(timeout_sec=2.0):
        return
    try:
        launch_server_process(base_dir, cfg_path)
    except Exception:
        pass


class ServerLauncherApp:
    def __init__(self):
        self.base_dir = get_base_dir()
        self.cfg_path = ensure_default_config()
        self.server_proc = None
        self.local_server_running = False

        self.my_hostname = socket.gethostname()
        self.my_ip = get_lan_ip()
        self.active_lan_url = build_url(self.my_ip, PORT)

        self.root = tk.Tk()
        self.root.title("LabSync Server — by Manas Shukla")
        self.root.geometry("480x360")
        self.root.resizable(False, False)
        self.root.configure(bg="#0b1120")
        if IS_WIN:
            for ico in (
                os.path.join(self.base_dir, "labsync.ico"),
                os.path.join(self.base_dir, "installer", "labsync.ico"),
            ):
                if os.path.exists(ico):
                    try:
                        self.root.iconbitmap(ico)
                    except Exception:
                        pass
                    break

        tk.Label(
            self.root,
            text="LabSync LAN Server",
            font=(UI_FONT, 17, "bold"),
            fg="#f8fafc",
            bg="#0b1120",
        ).pack(pady=(16, 2))

        tk.Label(
            self.root,
            text="by Manas Shukla • Single Active Server Control",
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
            width=49,
            wraplength=430,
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
        ).pack(pady=(0, 10))

        # Auto-start server on boot checkbox
        self.autostart_var = tk.BooleanVar(value=is_autostart_enabled())
        tk.Checkbutton(
            self.root,
            text="Auto-start Server when this PC turns on",
            variable=self.autostart_var,
            command=self.toggle_autostart,
            font=(UI_FONT, 10),
            fg="#cbd5e1",
            bg="#0b1120",
            selectcolor="#1e293b",
            activebackground="#0b1120",
            activeforeground="#ffffff",
            cursor="hand2",
        ).pack(pady=(0, 12))

        btn_frame = tk.Frame(self.root, bg="#0b1120")
        btn_frame.pack(pady=(0, 10))

        tk.Button(
            btn_frame,
            text="Open LabSync App",
            command=lambda: open_labsync_ui(self.base_dir, self.active_lan_url),
            font=(UI_FONT, 10, "bold"),
            bg="#4f46e5",
            fg="#ffffff",
            activebackground="#4338ca",
            activeforeground="#ffffff",
            padx=16,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=5)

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
        ).pack(side="left", padx=5)

        tk.Button(
            btn_frame,
            text="Minimize",
            command=self.minimize_keep_running,
            font=(UI_FONT, 10),
            bg="#1e293b",
            fg="#93c5fd",
            activebackground="#334155",
            activeforeground="#ffffff",
            padx=12,
            pady=7,
            relief="flat",
            cursor="hand2",
        ).pack(side="left", padx=5)

        self.stop_btn = tk.Button(
            self.root,
            text="Stop Server",
            command=self.stop_server_and_exit,
            font=(UI_FONT, 10, "bold"),
            bg="#991b1b",
            fg="#ffffff",
            activebackground="#7f1d1d",
            activeforeground="#ffffff",
            padx=22,
            pady=7,
            relief="flat",
            cursor="hand2",
        )
        self.stop_btn.pack(pady=(4, 6))

        tk.Label(
            self.root,
            text="Closing this window keeps the server running. Reopen LabSync Server anytime to stop it.",
            font=(UI_FONT, 8),
            fg="#64748b",
            bg="#0b1120",
        ).pack(pady=(2, 8))

        # Closing with X keeps the server running in background so user can stop it anytime by reopening
        self.root.protocol("WM_DELETE_WINDOW", self.close_window_only)
        threading.Thread(target=self.bootstrap_thread, daemon=True).start()

    def toggle_autostart(self):
        want = bool(self.autostart_var.get())
        ok = set_autostart_enabled(want)
        if not ok:
            self.autostart_var.set(not want)
            messagebox.showerror("Auto-Start Error", "Could not update startup setting on this PC.", parent=self.root)
            return
        if want:
            self.status_var.set("Auto-start ON — Server will start automatically whenever this PC turns on.")
        else:
            self.status_var.set("Auto-start OFF — Server will only start when you open LabSync Server.")

    def minimize_keep_running(self):
        self.root.iconify()

    def close_window_only(self):
        self.root.destroy()

    def edit_lab_key(self):
        current = load_lab_key()
        new_key = simpledialog.askstring(
            "Institute Lab Key",
            "Enter the same Institute Lab Key used on your Windows Lab PCs:\n(Stop and restart LabSync Server after changing.)",
            initialvalue=current,
            parent=self.root,
        )
        if new_key and new_key.strip():
            save_lab_key(new_key.strip())
            messagebox.showinfo(
                "Lab Key Saved",
                "Institute Lab Key updated. Click 'Stop Server' and reopen LabSync Server to apply.",
                parent=self.root,
            )

    def bootstrap_thread(self):
        # 1. Check if THIS computer is already running the server
        if is_local_server_responding():
            self.local_server_running = True
            self.root.after(0, self.on_local_ready, True)
            return

        # 2. Check if ANOTHER computer on the same LAN is already running LabSync Server
        remote = discover_existing_lan_server(timeout_sec=2.0)
        if remote:
            self.root.after(0, self.on_remote_server_found, remote)
            return

        # 3. No active server on LAN -> start bundled LabSyncServer on THIS computer
        self.root.after(0, lambda: self.status_var.set("Starting LabSync Server on THIS computer..."))
        try:
            self.server_proc = launch_server_process(self.base_dir, self.cfg_path)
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
                self.local_server_running = True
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
        self.stop_btn.configure(text="Close Window", bg="#334155", command=self.close_window_only)
        open_labsync_ui(self.base_dir, self.active_lan_url)

    def on_local_ready(self, already_running: bool):
        if already_running:
            self.status_var.set("LabSync Server is RUNNING on THIS computer (Click Stop Server to shut down)")
        else:
            self.status_var.set("Server Started! Minimizing to taskbar — reopen anytime to Stop Server.")
        self.status_lbl.configure(fg="#34d399")
        self.server_pc_var.set(f"Active Server PC: {self.my_hostname} ({self.my_ip})")
        self.url_var.set(f"LAN URL: {self.active_lan_url}")
        if not already_running:
            # Open localhost on the host PC itself so Screen Share works immediately without HTTPS prompts
            open_labsync_ui(self.base_dir, build_url("localhost", PORT))
            # Auto-minimize cleanly after 1.8s so desktop stays uncluttered
            self.root.after(1800, self.minimize_keep_running)

    def stop_server_and_exit(self):
        self.status_var.set("Stopping LabSync Server & clearing session data...")
        self.root.update_idletasks()
        stop_local_server_cleanly(self.server_proc)
        self.server_proc = None
        self.local_server_running = False
        messagebox.showinfo("LabSync Server Stopped", "LabSync Server has been stopped cleanly.", parent=self.root)
        self.root.destroy()

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    if IS_AUTOSTART_BOOT:
        run_silent_autostart()
    else:
        ServerLauncherApp().run()
