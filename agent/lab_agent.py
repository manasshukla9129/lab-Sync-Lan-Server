#!/usr/bin/env python3
"""
LabSync LAN — Lightweight Lab PC Agent (Windows & macOS)

Features:
- Authenticated connection to LabSync LAN Server (/agent namespace)
- Periodic screen thumbnails for the Admin Lab Grid
- On-demand live screen streaming + remote mouse/keyboard control
- Tamper-resistant fullscreen Screen Lock overlay (with optional local emergency PIN)
- App Allowlist Policy enforcement (only admin-approved apps may stay open)
"""

import argparse
import base64
import ctypes
import io
import json
import os
import platform
import queue
import socket
import subprocess
import sys
import threading
import webbrowser
import time
import uuid
from datetime import datetime, timezone

import mss
import psutil
import pyautogui
import requests
import socketio
from PIL import Image, ImageDraw

try:
    import tkinter as tk
except ImportError:
    tk = None

# Disable PyAutoGUI corner fail-safe so remote cursor near (0,0) does not abort
pyautogui.FAILSAFE = False
pyautogui.PAUSE = 0

# Critical OS processes that must NEVER be terminated by App Policy
PROTECTED_PROCESSES = {
    # Windows core
    "system", "system idle process", "registry", "smss.exe", "csrss.exe",
    "wininit.exe", "services.exe", "lsass.exe", "svchost.exe", "fontdrvhost.exe",
    "winlogon.exe", "dwm.exe", "explorer.exe", "sihost.exe", "taskhostw.exe",
    "ctfmon.exe", "runtimebroker.exe", "searchhost.exe", "startmenuexperiencehost.exe",
    "shellexperiencehost.exe", "textinputhost.exe", "dllhost.exe", "conhost.exe",
    "audiodg.exe", "spoolsv.exe", "msmpeng.exe", "securityhealthservice.exe",
    "wudfhost.exe", "ntoskrnl.exe", "memory compression", "lsaiso.exe",
    "applicationframehost.exe", "lockapp.exe", "logonui.exe", "taskmgr.exe",
    "securityhealthsystray.exe", "googleinputhandler.exe", "googleupdate.exe",
    "googlecrashhandler.exe", "googlecrashhandler64.exe", "onedrive.exe",
    "searchapp.exe", "searchui.exe", "widgets.exe", "widgetservice.exe",
    "msedgewebview2.exe", "backgroundtaskhost.exe", "phoneexperiencehost.exe",
    "systemsettings.exe", "cortana.exe", "yourphone.exe", "inputpersonalization.exe",
    "tabtip.exe", "imebroker.exe", "chsime.exe", "igfxtray.exe",
    "nvcontainer.exe", "nvdisplay.container.exe", "rtkauduservice64.exe", "realtekaudio.exe",
    # macOS core
    "kernel_task", "launchd", "windowserver", "loginwindow", "dock", "finder",
    "systemuiserver", "controlcenter", "notificationcenter", "coreaudiod",
    "mds", "mds_stores", "cfprefsd", "distnoted", "usernoted", "trustd",
    "securityd", "bluetoothd", "airportd", "configd", "powerd", "opendirectoryd",
    "universalcontrol", "spotlight", "siri", "wallpaperagent", "talagent",
    # Agent & Server runtime
    "python", "python3", "python.exe", "pythonw.exe", "py.exe",
    "labsyncagent.exe", "labsyncserver.exe", "labsyncserverlauncher.exe", "labsyncclientapp.exe",
}

KEY_MAP = {
    "Enter": "enter",
    "Backspace": "backspace",
    "Tab": "tab",
    "Escape": "esc",
    "ArrowUp": "up",
    "ArrowDown": "down",
    "ArrowLeft": "left",
    "ArrowRight": "right",
    "Delete": "delete",
    "Home": "home",
    "End": "end",
    "PageUp": "pageup",
    "PageDown": "pagedown",
    " ": "space",
}


def get_local_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


DISCOVERY_PORT = 41234


def resolve_default_config_path() -> str:
    candidates = []
    if getattr(sys, "frozen", False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        candidates.append(os.path.join(exe_dir, "config.json"))
    script_dir = os.path.dirname(os.path.abspath(__file__))
    candidates.append(os.path.join(script_dir, "config.json"))
    prog_data = os.environ.get("PROGRAMDATA")
    if prog_data:
        candidates.insert(0, os.path.join(prog_data, "LabSyncLAN", "config.json"))
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        candidates.insert(1, os.path.join(local_app, "LabSyncLAN", "config.json"))
    for p in candidates:
        if os.path.exists(p):
            return p
    return candidates[0]


def load_config(config_path: str) -> dict:
    if config_path and os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def discover_lan_server(timeout_sec: float = 5.0) -> str | None:
    """Auto-discovers any active LabSync LAN Server on the same Wi-Fi/LAN via UDP."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.settimeout(1.0)
        try:
            sock.bind(("", DISCOVERY_PORT))
        except OSError:
            sock.bind(("", 0))

        probe = json.dumps({"service": "labsync-lan-probe"}).encode("utf-8")
        deadline = time.time() + timeout_sec
        last_probe = 0.0

        while time.time() < deadline:
            now = time.time()
            if now - last_probe >= 1.5:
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
                    port = int(payload.get("port", 3000))
                    return f"http://{host}:{port}"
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


def _draw_cursor_on_image(img: Image.Image, monitor: dict, orig_w: int, orig_h: int):
    """Overlay the student's live mouse pointer onto the captured frame."""
    try:
        mx, my = pyautogui.position()
        rel_x = mx - int(monitor.get("left", 0))
        rel_y = my - int(monitor.get("top", 0))
        if rel_x < 0 or rel_y < 0 or rel_x >= orig_w or rel_y >= orig_h:
            return
        scale_x = img.size[0] / float(orig_w)
        scale_y = img.size[1] / float(orig_h)
        cx = int(rel_x * scale_x)
        cy = int(rel_y * scale_y)
        draw = ImageDraw.Draw(img)
        draw.ellipse((cx - 7, cy - 7, cx + 7, cy + 7), outline="#38bdf8", width=2)
        arrow = [
            (cx, cy),
            (cx, cy + 19),
            (cx + 5, cy + 14),
            (cx + 9, cy + 22),
            (cx + 12, cy + 20),
            (cx + 8, cy + 13),
            (cx + 14, cy + 13),
        ]
        draw.polygon(arrow, fill="#ffffff", outline="#000000")
    except Exception:
        pass


def capture_jpeg_base64(max_width: int = 1280, quality: int = 60, draw_cursor: bool = False) -> tuple[str, int, int]:
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        raw = sct.grab(monitor)
        img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
        orig_w, orig_h = img.size
        if orig_w > max_width:
            ratio = max_width / float(orig_w)
            img = img.resize((max_width, int(orig_h * ratio)), Image.Resampling.LANCZOS)
        if draw_cursor:
            _draw_cursor_on_image(img, monitor, orig_w, orig_h)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        return base64.b64encode(buf.getvalue()).decode("ascii"), orig_w, orig_h


def _get_windows_visible_window_pids() -> set[int]:
    """Return PIDs that own at least one visible titled desktop window on Windows."""
    pids: set[int] = set()
    try:
        user32 = ctypes.windll.user32
        EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def callback(hwnd, _lparam):
            if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd) > 0:
                pid = ctypes.c_ulong(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value:
                    pids.add(int(pid.value))
            return True

        user32.EnumWindows(EnumWindowsProc(callback), 0)
    except Exception:
        pass
    return pids


class AppPolicyEnforcer:
    """Enforces an Admin-defined allowlist of visible user GUI applications safely."""

    def __init__(self, on_violation):
        self.enabled = False
        self.allowed_apps: list[str] = []
        self.on_violation = on_violation
        self.lock = threading.Lock()
        self.my_pid = os.getpid()
        self.current_user = self._get_current_user()
        self.is_macos = platform.system() == "Darwin"
        self.is_windows = platform.system() == "Windows"

    @staticmethod
    def _get_current_user() -> str:
        try:
            return psutil.Process(os.getpid()).username().lower()
        except Exception:
            return ""

    def update(self, enabled: bool, allowed_apps: list[str]):
        with self.lock:
            self.enabled = bool(enabled)
            self.allowed_apps = [a.strip().lower() for a in (allowed_apps or []) if a.strip()]

    def _is_protected(self, proc_name: str) -> bool:
        name_l = proc_name.lower()
        stem = name_l[:-4] if name_l.endswith(".exe") else name_l
        return name_l in PROTECTED_PROCESSES or stem in PROTECTED_PROCESSES

    def _is_allowed(self, proc_name: str, exe_path: str) -> bool:
        if self._is_protected(proc_name):
            return True
        name_l = proc_name.lower()
        stem = name_l[:-4] if name_l.endswith(".exe") else name_l
        for allowed in self.allowed_apps:
            a_stem = allowed[:-4] if allowed.endswith(".exe") else allowed
            if allowed == name_l or a_stem == stem or a_stem in name_l or a_stem in exe_path.lower():
                return True
        return False

    def _is_user_gui_app(self, proc_info: dict, visible_pids: set[int] | None = None) -> bool:
        exe = (proc_info.get("exe") or "").lower()
        if not exe:
            return False
        if self.is_macos:
            return "/applications/" in exe and ".app/contents/macos/" in exe
        if self.is_windows:
            pid = proc_info.get("pid")
            if visible_pids is not None and pid not in visible_pids:
                return False
            if "\\windows\\system32\\" in exe or "\\windows\\syswow64\\" in exe:
                base = os.path.basename(exe)
                return base in {"notepad.exe", "calc.exe", "mspaint.exe", "wordpad.exe", "cmd.exe"}
            user = (proc_info.get("username") or "").lower()
            return bool(self.current_user and user == self.current_user)
        return False

    def get_running_gui_apps(self) -> list[str]:
        visible_pids = _get_windows_visible_window_pids() if self.is_windows else None
        found: set[str] = set()
        for proc in psutil.process_iter(["pid", "name", "exe", "username"]):
            try:
                info = proc.info
                if info["pid"] == self.my_pid:
                    continue
                name = (info.get("name") or "").strip()
                if not name or self._is_protected(name):
                    continue
                if self._is_user_gui_app(info, visible_pids):
                    found.add(name)
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        return sorted(found, key=lambda s: s.lower())

    def check_once(self):
        with self.lock:
            if not self.enabled:
                return

        visible_pids = _get_windows_visible_window_pids() if self.is_windows else None
        for proc in psutil.process_iter(["pid", "name", "exe", "username"]):
            try:
                info = proc.info
                if info["pid"] == self.my_pid:
                    continue
                if not self._is_user_gui_app(info, visible_pids):
                    continue
                name = info.get("name") or ""
                exe = info.get("exe") or ""
                if not self._is_allowed(name, exe):
                    proc.terminate()
                    self.on_violation(name)
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue

    def run_loop(self, stop_event: threading.Event):
        while not stop_event.is_set():
            try:
                self.check_once()
            except Exception:
                pass
            time.sleep(2.0)


class LockOverlayController:
    """Runs Tkinter on the main thread so fullscreen lock works on both Windows and macOS."""

    def __init__(self, emergency_pin: str, on_local_unlock):
        self.emergency_pin = str(emergency_pin or "").strip()
        self.on_local_unlock = on_local_unlock
        self.cmd_queue: queue.Queue = queue.Queue()
        self.root = None
        self.lock_win = None
        self.badge_win = None
        self.notify_win = None
        self.notify_after_id = None
        self.msg_var = None
        self.pin_var = None
        self.pin_err_var = None

    def set_locked(self, locked: bool, message: str = "Screen Locked by Institute Admin"):
        self.cmd_queue.put(("lock" if locked else "unlock", message))

    def set_viewing_indicator(self, active: bool):
        self.cmd_queue.put(("view_on" if active else "view_off", ""))

    def show_notification(self, title: str, body: str, url: str = ""):
        self.cmd_queue.put(("notify", {"title": title, "body": body, "url": url}))

    def _show_lock(self, message: str):
        if self.lock_win is not None:
            self.msg_var.set(message)
            self.lock_win.lift()
            return

        win = tk.Toplevel(self.root)
        win.title("LabSync Screen Lock")
        win.configure(bg="#0b1120")
        win.attributes("-fullscreen", True)
        win.attributes("-topmost", True)
        win.protocol("WM_DELETE_WINDOW", lambda: None)

        container = tk.Frame(win, bg="#0b1120")
        container.place(relx=0.5, rely=0.5, anchor="center")

        tk.Label(
            container,
            text="SYSTEM LOCKED",
            font=("Helvetica", 38, "bold"),
            fg="#ef4444",
            bg="#0b1120",
        ).pack(pady=(0, 14))

        self.msg_var = tk.StringVar(value=message)
        tk.Label(
            container,
            textvariable=self.msg_var,
            font=("Helvetica", 18),
            fg="#f1f5f9",
            bg="#0b1120",
            wraplength=760,
        ).pack(pady=(0, 28))

        if self.emergency_pin:
            tk.Label(
                container,
                text="Admin Emergency Unlock PIN:",
                font=("Helvetica", 12),
                fg="#94a3b8",
                bg="#0b1120",
            ).pack(pady=(8, 4))

            self.pin_var = tk.StringVar()
            entry = tk.Entry(
                container,
                textvariable=self.pin_var,
                show="*",
                font=("Helvetica", 16),
                width=16,
                justify="center",
            )
            entry.pack(pady=(0, 8))
            entry.bind("<Return>", lambda _e: self._try_pin_unlock())

            tk.Button(
                container,
                text="Unlock",
                command=self._try_pin_unlock,
                font=("Helvetica", 12, "bold"),
                bg="#3b82f6",
                fg="#ffffff",
                padx=18,
                pady=6,
                relief="flat",
            ).pack()

            self.pin_err_var = tk.StringVar(value="")
            tk.Label(
                container,
                textvariable=self.pin_err_var,
                font=("Helvetica", 11),
                fg="#fca5a5",
                bg="#0b1120",
            ).pack(pady=(6, 0))

        self.lock_win = win
        self._keep_on_top()

    def _keep_on_top(self):
        if self.lock_win is not None:
            try:
                self.lock_win.lift()
                self.lock_win.attributes("-topmost", True)
                self.lock_win.focus_force()
            except Exception:
                pass
            self.root.after(1200, self._keep_on_top)

    def _try_pin_unlock(self):
        if self.pin_var.get().strip() == self.emergency_pin:
            self._hide_lock()
            self.on_local_unlock()
        else:
            self.pin_err_var.set("Incorrect PIN")
            self.pin_var.set("")

    def _hide_lock(self):
        if self.lock_win is not None:
            try:
                self.lock_win.destroy()
            except Exception:
                pass
            self.lock_win = None

    def _show_viewing_badge(self):
        if self.badge_win is not None:
            return
        badge = tk.Toplevel(self.root)
        badge.overrideredirect(True)
        badge.attributes("-topmost", True)
        badge.configure(bg="#4f46e5")
        tk.Label(
            badge,
            text=" LabSync: Admin Viewing / Controlling ",
            font=("Helvetica", 11, "bold"),
            fg="#ffffff",
            bg="#4f46e5",
            padx=10,
            pady=5,
        ).pack()
        badge.update_idletasks()
        sw = badge.winfo_screenwidth()
        bw = badge.winfo_width()
        badge.geometry(f"+{max(12, sw - bw - 18)}+14")
        self.badge_win = badge

    def _hide_viewing_badge(self):
        if self.badge_win is not None:
            try:
                self.badge_win.destroy()
            except Exception:
                pass
            self.badge_win = None

    def _open_labsync_ui(self, url: str):
        try:
            exe_dir = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
            client_exe = os.path.join(exe_dir, "LabSyncClientApp.exe")
            if os.path.exists(client_exe):
                subprocess.Popen([client_exe], cwd=exe_dir)
                return
            if url:
                webbrowser.open(url)
        except Exception:
            if url:
                webbrowser.open(url)

    def _hide_notification(self):
        if self.notify_after_id is not None and self.root is not None:
            try:
                self.root.after_cancel(self.notify_after_id)
            except Exception:
                pass
            self.notify_after_id = None
        if self.notify_win is not None:
            try:
                self.notify_win.destroy()
            except Exception:
                pass
            self.notify_win = None

    def _show_notification(self, payload: dict):
        self._hide_notification()
        title = str(payload.get("title") or "LabSync LAN — Admin Notice")
        body = str(payload.get("body") or "Click to open LabSync App")
        url = str(payload.get("url") or "")

        win = tk.Toplevel(self.root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.configure(bg="#0f172a", highlightbackground="#6366f1", highlightthickness=2)

        frame = tk.Frame(win, bg="#0f172a", padx=16, pady=12, cursor="hand2")
        frame.pack(fill="both", expand=True)

        top = tk.Frame(frame, bg="#0f172a")
        top.pack(fill="x")
        tk.Label(top, text=title, font=("Helvetica", 11, "bold"), fg="#a5b4fc", bg="#0f172a", anchor="w").pack(side="left", fill="x", expand=True)
        tk.Button(top, text="x", command=self._hide_notification, font=("Helvetica", 10, "bold"), bg="#1e293b", fg="#cbd5e1", relief="flat", padx=6, pady=1).pack(side="right")

        msg_lbl = tk.Label(frame, text=body, font=("Helvetica", 10), fg="#f8fafc", bg="#0f172a", wraplength=310, justify="left", anchor="w")
        msg_lbl.pack(fill="x", pady=(6, 10))

        def on_open(_ev=None):
            self._hide_notification()
            self._open_labsync_ui(url)

        tk.Button(frame, text="Open LabSync App ->", command=on_open, font=("Helvetica", 10, "bold"), bg="#4f46e5", fg="#ffffff", relief="flat", padx=12, pady=5, cursor="hand2").pack(anchor="w")
        msg_lbl.bind("<Button-1>", on_open)
        frame.bind("<Button-1>", on_open)

        win.update_idletasks()
        sw = win.winfo_screenwidth()
        sh = win.winfo_screenheight()
        ww = max(340, win.winfo_width())
        wh = win.winfo_height()
        win.geometry(f"{ww}x{wh}+{max(12, sw - ww - 20)}+{max(20, sh - wh - 68)}")
        self.notify_win = win
        self.notify_after_id = self.root.after(14000, self._hide_notification)

    def run_forever(self, stop_event: threading.Event):
        if tk is None:
            print("[WARN] Tkinter not installed; screen lock overlay unavailable.")
            while not stop_event.is_set():
                time.sleep(1)
            return

        self.root = tk.Tk()
        self.root.withdraw()

        def poll():
            if stop_event.is_set():
                self.root.quit()
                return
            try:
                while True:
                    action, msg = self.cmd_queue.get_nowait()
                    if action == "lock":
                        self._show_lock(msg)
                    elif action == "unlock":
                        self._hide_lock()
                    elif action == "view_on":
                        self._show_viewing_badge()
                    elif action == "view_off":
                        self._hide_viewing_badge()
                    elif action == "notify" and isinstance(msg, dict):
                        self._show_notification(msg)
            except queue.Empty:
                pass
            self.root.after(150, poll)

        self.root.after(150, poll)
        self.root.mainloop()


def execute_remote_input(event: dict):
    try:
        etype = event.get("type")
        screen_w, screen_h = pyautogui.size()

        if etype == "move":
            x = int(float(event.get("x", 0)) * screen_w)
            y = int(float(event.get("y", 0)) * screen_h)
            pyautogui.moveTo(x, y)
        elif etype == "click":
            x = int(float(event.get("x", 0)) * screen_w)
            y = int(float(event.get("y", 0)) * screen_h)
            button = "right" if event.get("button") == "right" else "left"
            pyautogui.click(x, y, button=button)
        elif etype == "dblclick":
            x = int(float(event.get("x", 0)) * screen_w)
            y = int(float(event.get("y", 0)) * screen_h)
            pyautogui.doubleClick(x, y)
        elif etype == "scroll":
            dy = int(event.get("dy", 0))
            pyautogui.scroll(dy)
        elif etype == "type":
            text = str(event.get("text", ""))
            if text:
                pyautogui.write(text, interval=0.01)
        elif etype == "key":
            raw_key = str(event.get("key", ""))
            mapped = KEY_MAP.get(raw_key, raw_key.lower())
            pyautogui.press(mapped)
        elif etype == "hotkey":
            keys = [str(k).lower() for k in (event.get("keys") or []) if k]
            if keys:
                if platform.system() == "Darwin" and keys[0] == "ctrl":
                    keys[0] = "command"
                pyautogui.hotkey(*keys)
    except Exception as exc:
        print(f"[INPUT WARN] {exc}")


def main():
    parser = argparse.ArgumentParser(description="LabSync LAN Lab PC Agent")
    parser.add_argument(
        "--config",
        default=resolve_default_config_path(),
        help="Path to config.json",
    )
    parser.add_argument("--server", help="Override LabSync server URL (or 'auto')")
    parser.add_argument("--secret", help="Override Agent Secret Key")
    parser.add_argument("--name", help="Override PC display name")
    args = parser.parse_args()

    cfg = load_config(args.config)
    raw_server_url = (args.server or cfg.get("server_url") or "auto").strip().rstrip("/")
    fallback_server_url = str(cfg.get("fallback_server_url") or "").strip().rstrip("/")
    auto_discover = (not raw_server_url) or raw_server_url.lower() == "auto"
    agent_secret = (args.secret or cfg.get("agent_secret") or "").strip()
    pc_name = (args.name or cfg.get("pc_name") or socket.gethostname()).strip()
    verify_ssl = bool(cfg.get("verify_ssl", False))
    emergency_pin = str(cfg.get("emergency_unlock_pin", "246810"))
    thumb_interval = max(2, int(cfg.get("thumbnail_interval_sec", 4)))
    active_server_url = "" if auto_discover else raw_server_url

    if (
        (not auto_discover and raw_server_url == "YOUR_LAN_SERVER_URL")
        or not agent_secret
        or "PASTE_YOUR_AGENT_SECRET" in agent_secret
    ):
        print(
            "Error: Please set 'agent_secret' in config.json (or pass --secret)."
        )
        sys.exit(1)

    if not verify_ssl:
        requests.packages.urllib3.disable_warnings()

    http_session = requests.Session()
    http_session.verify = verify_ssl

    sio = socketio.Client(
        reconnection=True,
        reconnection_delay=2,
        reconnection_delay_max=10,
        http_session=http_session,
    )

    stop_event = threading.Event()
    streaming_event = threading.Event()
    stream_opts = {"fps": 12, "quality": 65}
    is_locked = False

    last_violation_sent: dict[str, float] = {}

    def report_violation(app_name: str):
        now = time.time()
        key = app_name.lower()
        if now - last_violation_sent.get(key, 0.0) < 15.0:
            return
        last_violation_sent[key] = now
        print(f"[POLICY] Blocked unauthorized app: {app_name}")
        if sio.connected:
            sio.emit(
                "agent:policy_violation",
                {"appName": app_name, "timestamp": datetime.now(timezone.utc).isoformat()},
                namespace="/agent",
            )

    policy_enforcer = AppPolicyEnforcer(on_violation=report_violation)

    def on_local_unlock():
        nonlocal is_locked
        is_locked = False
        if sio.connected:
            sio.emit("agent:status", {"locked": False}, namespace="/agent")

    lock_ui = LockOverlayController(emergency_pin=emergency_pin, on_local_unlock=on_local_unlock)

    @sio.event(namespace="/agent")
    def connect():
        print(f"[CONNECTED] {pc_name} -> {active_server_url}")

    def reset_to_normal():
        nonlocal is_locked
        streaming_event.clear()
        lock_ui.set_viewing_indicator(False)
        if is_locked:
            is_locked = False
            lock_ui.set_locked(False)
        policy_enforcer.update(False, [])
        print("[RESET] Server stopped/disconnected — PC restored to normal (unlocked, all apps allowed).")

    @sio.event(namespace="/agent")
    def disconnect():
        print("[DISCONNECTED] Will auto-reconnect...")
        reset_to_normal()

    @sio.on("cmd:reset_normal", namespace="/agent")
    def on_reset_normal(_data=None):
        reset_to_normal()

    @sio.on("cmd:start_stream", namespace="/agent")
    def on_start_stream(data=None):
        if isinstance(data, dict):
            stream_opts["fps"] = max(4, min(20, int(data.get("fps", 12))))
            stream_opts["quality"] = max(30, min(85, int(data.get("quality", 65))))
        streaming_event.set()
        lock_ui.set_viewing_indicator(True)

    @sio.on("cmd:stop_stream", namespace="/agent")
    def on_stop_stream(_data=None):
        streaming_event.clear()
        lock_ui.set_viewing_indicator(False)

    @sio.on("cmd:input", namespace="/agent")
    def on_input(data):
        if isinstance(data, dict):
            execute_remote_input(data)

    @sio.on("cmd:lock", namespace="/agent")
    def on_lock(data):
        nonlocal is_locked
        if not isinstance(data, dict):
            return
        is_locked = bool(data.get("locked", False))
        msg = str(data.get("message", "Screen Locked by Institute Admin"))
        lock_ui.set_locked(is_locked, msg)
        print(f"[LOCK] {'Locked' if is_locked else 'Unlocked'}")

    @sio.on("cmd:app_policy", namespace="/agent")
    def on_app_policy(data):
        if not isinstance(data, dict):
            return
        enabled = bool(data.get("enabled", False))
        allowed = data.get("allowedApps") or []
        policy_enforcer.update(enabled, allowed)
        print(f"[POLICY] Enabled={enabled}, Allowed={allowed}")

    @sio.on("cmd:notify", namespace="/agent")
    def on_notify(data):
        if not isinstance(data, dict):
            return
        title = str(data.get("title") or "LabSync LAN — Admin Notice")
        body = str(data.get("body") or "")
        url = str(data.get("url") or active_server_url or "")
        lock_ui.show_notification(title, body, url)

    def thumbnail_worker():
        while not stop_event.is_set():
            if sio.connected and not streaming_event.is_set():
                try:
                    img_b64, _, _ = capture_jpeg_base64(max_width=480, quality=45, draw_cursor=False)
                    running_apps = policy_enforcer.get_running_gui_apps()
                    sio.emit(
                        "agent:thumbnail",
                        {"image": img_b64, "runningApps": running_apps},
                        namespace="/agent",
                    )
                except Exception:
                    pass
            time.sleep(thumb_interval)

    def stream_worker():
        while not stop_event.is_set():
            if sio.connected and streaming_event.is_set():
                t0 = time.time()
                try:
                    img_b64, w, h = capture_jpeg_base64(
                        max_width=1280, quality=stream_opts["quality"], draw_cursor=True
                    )
                    sio.emit(
                        "agent:frame",
                        {"image": img_b64, "width": w, "height": h},
                        namespace="/agent",
                    )
                except Exception:
                    pass
                elapsed = time.time() - t0
                sleep_for = max(0.02, (1.0 / stream_opts["fps"]) - elapsed)
                time.sleep(sleep_for)
            else:
                time.sleep(0.15)

    def socket_worker():
        nonlocal active_server_url
        screen_w, screen_h = pyautogui.size()
        agent_id = f"{pc_name}-{uuid.getnode()}"
        while not stop_event.is_set():
            target_url = raw_server_url
            if auto_discover:
                found = discover_lan_server(timeout_sec=5.0)
                if found:
                    target_url = found
                elif fallback_server_url:
                    target_url = fallback_server_url
                else:
                    print("[AUTO-DISCOVER] Waiting for LabSync Server on LAN...")
                    time.sleep(2)
                    continue

            active_server_url = target_url
            auth_payload = {
                "secret": agent_secret,
                "agentId": agent_id,
                "hostname": pc_name,
                "os": f"{platform.system()} {platform.release()}",
                "ip": get_local_ip(),
                "resolution": {"width": screen_w, "height": screen_h},
            }
            try:
                sio.connect(
                    target_url,
                    namespaces=["/agent"],
                    auth=auth_payload,
                    transports=["websocket", "polling"],
                )
                sio.wait()
            except Exception as exc:
                print(f"[CONNECT RETRY] {target_url} -> {exc}")
                try:
                    if sio.connected:
                        sio.disconnect()
                except Exception:
                    pass
                time.sleep(3)

    threading.Thread(target=socket_worker, daemon=True).start()
    threading.Thread(target=thumbnail_worker, daemon=True).start()
    threading.Thread(target=stream_worker, daemon=True).start()
    threading.Thread(target=policy_enforcer.run_loop, args=(stop_event,), daemon=True).start()

    mode_label = "AUTO-DISCOVER LAN" if auto_discover else raw_server_url
    print(f"Starting LabSync Agent ({pc_name}) -> {mode_label}")
    try:
        lock_ui.run_forever(stop_event)
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        if sio.connected:
            sio.disconnect()


if __name__ == "__main__":
    main()
