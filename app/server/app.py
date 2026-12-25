#!/usr/bin/env python3
"""
ITC-OS 2026 — Presence Server (Flask)
Tracks Linux users currently logged into the server via `who` and `last`.
Exposes a REST API for the frontend to poll.
Provides authentication against Linux user accounts and admin statistics.

Usage:
    python3 app.py                    # runs on 0.0.0.0:5000
    python3 app.py --port 8080        # custom port
    python3 app.py --host 127.0.0.1   # localhost only
"""

import argparse
import ctypes
import ctypes.util
import json
import math
import os
import re
import secrets
import struct
import subprocess
import sys
import threading
import time
import warnings
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

from flask import Flask, jsonify, request
from flask_cors import CORS

if str(Path(__file__).resolve().parent) not in sys.path:  # some tests load this file by its path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import course_calendar  # noqa: E402
import portfolio  # noqa: E402

warnings.filterwarnings("ignore", category=DeprecationWarning, module="crypt")

# Python 3.13 removed the `crypt` module; call the system libcrypt directly.
# It understands every hash scheme in /etc/shadow, including yescrypt.
try:
    import crypt as _crypt_module  # type: ignore[deprecated]
    _crypt_hash = _crypt_module.crypt
except ImportError:
    _libcrypt = ctypes.CDLL(ctypes.util.find_library("crypt") or "libcrypt.so.1")
    _libcrypt.crypt.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
    _libcrypt.crypt.restype = ctypes.c_char_p
    _crypt_lock = threading.Lock()  # crypt(3) returns a static buffer

    def _crypt_hash(password, stored):
        with _crypt_lock:
            result = _libcrypt.crypt(
                password.encode("utf-8"), stored.encode("utf-8")
            )
            return result.decode("utf-8") if result else None

# Phnom Penh is UTC+7
_PPH = timezone(timedelta(hours=7))

# ── Configuration ──────────────────────────────────────────────

CORS_ORIGIN = "*"
POLL_CACHE_SEC = 5
WEB_STALE_SEC = 20
# Comma-separated Linux accounts that see the admin tabs.
ADMIN_USERS = [
    name.strip()
    for name in os.environ.get("ITC_OS_ADMINS", "rathpisey").split(",")
    if name.strip()
]
MAX_LOGIN_ATTEMPTS = 5          # failed attempts per address and account in the window
MAX_LOGIN_FAILS_PER_IP = 60     # failed attempts per address (a computer room shares one)
LOGIN_WINDOW_SEC = 60
SESSION_TIMEOUT_SEC = 3600  # 1 hour

# ── Deadline Storage ───────────────────────────────────────────

_DEADLINES_FILE = Path(__file__).resolve().parent / "deadlines.json"


def _load_deadlines():
    """Load deadlines from JSON file."""
    if _DEADLINES_FILE.exists():
        try:
            with open(_DEADLINES_FILE, "r") as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            pass
    return {}


def _save_deadlines(data):
    """Save deadlines to JSON file."""
    with open(_DEADLINES_FILE, "w") as f:
        json.dump(data, f, indent=2)


# In-memory cache refreshed from disk on every read
_deadlines = _load_deadlines()


def _debug_enabled():
    return os.environ.get("ITC_OS_DEBUG", "").strip().lower() in (
        "1", "true", "yes", "on",
    )


def _debug_log(*parts):
    if not _debug_enabled():
        return
    ts = datetime.now().isoformat(timespec="seconds")
    print("[DEBUG " + ts + "]", *parts, flush=True)


# ── Student Roster ─────────────────────────────────────────────

# The roster holds student names, so it lives in a file that is not in git.
# Copy roster.example.json to roster.json on the server and fill it in.
_ROSTER_FILE = Path(
    os.environ.get(
        "ITC_OS_ROSTER", str(Path(__file__).resolve().parent / "roster.json")
    )
)


def _load_roster():
    """Return {student id: {"name": ..., "user": linux account}}; empty if missing."""
    try:
        with open(_ROSTER_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as exc:
        print("[roster] not loaded from", _ROSTER_FILE, "-", exc, flush=True)
        return {}
    roster = {}
    for sid, info in data.items() if isinstance(data, dict) else []:
        if isinstance(info, dict) and info.get("user") and info.get("name"):
            roster[str(sid)] = {"name": str(info["name"]), "user": str(info["user"])}
    print("[roster]", len(roster), "students from", _ROSTER_FILE, flush=True)
    return roster


STUDENTS = _load_roster()

_USER_TO_SID = {v["user"]: k for k, v in STUDENTS.items()}

# ── Cache ──────────────────────────────────────────────────────

_cache = {"data": None, "ts": 0}

# ── Web Presence (in-memory) ───────────────────────────────────

_web_users = {}


def _prune_web_users():
    now = time.time()
    stale = [k for k, v in _web_users.items()
             if now - v.get("lastSeen", 0) > WEB_STALE_SEC]
    for k in stale:
        del _web_users[k]


# ── Authentication ─────────────────────────────────────────────

_sessions = {}
_login_attempts = {}
_session_lock = threading.Lock()
_SESSIONS_FILE = Path(__file__).resolve().parent / "sessions.json"
_SESSION_SAVE_INTERVAL = 30  # persist at most every 30s during activity
_last_session_save = 0.0


def _load_sessions():
    """Load sessions from disk (survives server restarts)."""
    global _sessions
    if _SESSIONS_FILE.exists():
        try:
            with open(_SESSIONS_FILE, "r") as f:
                data = json.load(f)
            now = time.time()
            # Only restore sessions that haven't expired
            _sessions = {
                t: s for t, s in data.items()
                if now - s.get("last_active", s.get("created", 0)) < SESSION_TIMEOUT_SEC
            }
        except (json.JSONDecodeError, OSError, TypeError):
            _sessions = {}


def _save_sessions():
    """Persist sessions to disk. Must be called with _session_lock held."""
    try:
        with open(_SESSIONS_FILE, "w") as f:
            json.dump(_sessions, f)
    except OSError:
        pass


# Load sessions from previous run on startup
_load_sessions()


def _rate_limited(key):
    now = time.time()
    attempts = [t for t in _login_attempts.get(key, [])
                if now - t < LOGIN_WINDOW_SEC]
    _login_attempts[key] = attempts
    limit = MAX_LOGIN_ATTEMPTS if "|" in key else MAX_LOGIN_FAILS_PER_IP
    return len(attempts) >= limit


def _record_attempt(ip):
    _login_attempts.setdefault(ip, []).append(time.time())


def _prune_sessions():
    """Remove expired sessions. Must be called with _session_lock held."""
    now = time.time()
    expired = [t for t, s in _sessions.items()
               if now - s.get("last_active", s.get("created", 0)) > SESSION_TIMEOUT_SEC]
    for t in expired:
        _sessions.pop(t, None)
    if expired:
        _save_sessions()


def verify_password(username, password):
    try:
        result = subprocess.run(
            ["getent", "shadow", username],
            capture_output=True, text=True, timeout=5,
        )
        if result.returncode != 0:
            return False
        fields = result.stdout.strip().split(":")
        if len(fields) < 2:
            return False
        stored = fields[1]
        if stored in ("!", "*", "!!", "", "x"):
            return False
        computed = _crypt_hash(password, stored)
        return bool(computed) and secrets.compare_digest(computed, stored)
    except Exception:
        return False


def create_session(username):
    with _session_lock:
        _prune_sessions()
        token = secrets.token_urlsafe(32)
        role = "admin" if username in ADMIN_USERS else "user"
        now = time.time()
        _sessions[token] = {
            "username": username, "role": role,
            "created": now, "last_active": now,
        }
        _save_sessions()
    return token, role


def validate_token(token):
    global _last_session_save
    with _session_lock:
        _prune_sessions()
        s = _sessions.get(token)
        if s and time.time() - s.get("last_active", s["created"]) < SESSION_TIMEOUT_SEC:
            now = time.time()
            s["last_active"] = now
            # Throttle disk writes — persist activity updates periodically
            if now - _last_session_save > _SESSION_SAVE_INTERVAL:
                _save_sessions()
                _last_session_save = now
            return s
    return None


# ── Flask Helpers ──────────────────────────────────────────────

def _get_token():
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:]
    return None


def _get_client_ip():
    forwarded = (request.headers.get("CF-Connecting-IP")
                 or request.headers.get("X-Forwarded-For"))
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.remote_addr


# ── Auth Decorators ────────────────────────────────────────────

def auth_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        token = _get_token()
        session = validate_token(token)
        if not session:
            return jsonify({"error": "Unauthorized"}), 403
        request._session = session # type: ignore
        return f(*args, **kwargs)
    return decorated


def admin_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        token = _get_token()
        session = validate_token(token)
        if not session or session["role"] != "admin":
            return jsonify({"error": "Unauthorized"}), 403
        request._session = session # type: ignore
        return f(*args, **kwargs)
    return decorated


# ── Admin Statistics ───────────────────────────────────────────

def get_user_stats():
    stats = {}

    try:
        with open("/etc/passwd", "r") as f:
            for line in f:
                parts = line.strip().split(":")
                if len(parts) < 7:
                    continue
                username, uid_str, shell = parts[0], parts[2], parts[6]
                try:
                    uid = int(uid_str)
                except ValueError:
                    continue
                if uid < 1000 or shell in (
                    "/usr/sbin/nologin", "/bin/false", "/sbin/nologin",
                ):
                    continue
                stats[username] = {
                    "username": username,
                    "loginCount": 0,
                    "lastLogin": "",
                    "totalSeconds": 0,
                }
    except OSError:
        pass

    ended = set()
    for username, start, end in _wtmp_sessions():
        if username not in stats:
            stats[username] = {
                "username": username,
                "loginCount": 0,
                "lastLogin": "",
                "totalSeconds": 0,
            }
        stats[username]["loginCount"] += 1
        stats[username]["lastLogin"] = datetime.fromtimestamp(start, _PPH).isoformat()
        if end is not None:
            stats[username]["totalSeconds"] += max(0, end - start)
            ended.add(username)

    current = get_logged_in_users()
    online = {u["username"] for u in current}
    result_list = []
    for u in sorted(stats.values(), key=lambda x: x["loginCount"], reverse=True):
        secs = u["totalSeconds"]
        h, rem = divmod(secs, 3600)
        m = rem // 60
        # Logins without any recorded logout have no known length.
        known = u["username"] in ended or not u["loginCount"]
        u["totalDuration"] = f"{h}h {m}m" if known else "—"
        u["isOnline"] = u["username"] in online
        result_list.append(u)
    return result_list


_WTMP_FILE = os.environ.get("ITC_OS_WTMP", "/var/log/wtmp")
_UTMP_RECORD = struct.Struct("<hxxi32s4s32s256shhiii4i20s")  # struct utmp, x86_64 Linux
_USER_PROCESS, _DEAD_PROCESS, _BOOT_TIME = 7, 8, 2


def _wtmp_sessions(path=None):
    """Logins in the wtmp file as (user, start, end), oldest first; end is None
    when no logout was recorded. Ubuntu 26.04 has no `last`, so the file is read
    here. A session ends at the next logout on its terminal or at a reboot."""
    path = path or _WTMP_FILE
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError as exc:
        print("[stats] cannot read", path, "-", exc, flush=True)
        return []
    sessions, open_on = [], {}
    usable = len(data) - len(data) % _UTMP_RECORD.size
    for rec in _UTMP_RECORD.iter_unpack(data[:usable]):
        kind, line, user, when = rec[0], rec[2], rec[4], rec[9]
        line = line.split(b"\0", 1)[0].decode("utf-8", "replace")
        user = user.split(b"\0", 1)[0].decode("utf-8", "replace")
        if kind == _USER_PROCESS and user:
            open_on[line] = len(sessions)
            sessions.append([user, when, None])
        elif kind == _DEAD_PROCESS and line in open_on:
            sessions[open_on.pop(line)][2] = when
        elif kind == _BOOT_TIME:
            for index in open_on.values():
                sessions[index][2] = when
            open_on.clear()
    return [tuple(s) for s in sessions]


def _loginctl_users():
    """Logged-in users from systemd-logind, in the same shape as the `who` list."""
    users = []
    try:
        listing = subprocess.run(
            ["loginctl", "list-sessions", "--no-legend", "--no-pager"],
            capture_output=True, text=True, timeout=5,
        )
        ids = [ln.split()[0] for ln in listing.stdout.splitlines() if ln.split()]
        if not ids:
            return []
        shown = subprocess.run(
            ["loginctl", "show-session", *ids, "--no-pager",
             "-p", "Id", "-p", "Name", "-p", "Class", "-p", "State",
             "-p", "TTY", "-p", "RemoteHost", "-p", "Timestamp"],
            capture_output=True, text=True, timeout=5,
        )
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        return []

    for block in shown.stdout.split("\n\n"):
        props = dict(
            ln.split("=", 1) for ln in block.splitlines() if "=" in ln
        )
        if props.get("Class") != "user" or props.get("State") == "closing":
            continue
        if not props.get("Name"):
            continue
        # Timestamp looks like "Thu 2026-10-08 07:24:23 +07"
        stamp = props.get("Timestamp", "").split()
        login_time = (
            f"{stamp[1]} {stamp[2][:5]}" if len(stamp) >= 3
            else " ".join(stamp)
        )
        users.append({
            "username": props["Name"],
            "terminal": props.get("TTY", ""),
            "loginTime": login_time,
            "host": props.get("RemoteHost", ""),
        })
    return users


def get_logged_in_users():
    now = time.time()
    if _cache["data"] is not None and (now - _cache["ts"]) < POLL_CACHE_SEC:
        return _cache["data"]

    users = []
    seen = set()
    try:
        result = subprocess.run(
            ["who"], capture_output=True, text=True, timeout=5,
        )
        for line in result.stdout.strip().splitlines():
            parts = line.split()
            if len(parts) < 3:
                continue
            username = parts[0]
            terminal = parts[1]
            login_time = (
                " ".join(parts[2:4]) if len(parts) >= 4 else parts[2]
            )
            host = ""
            if "(" in line and ")" in line:
                host = line[line.rindex("(") + 1 : line.rindex(")")]
            key = f"{username}@{terminal}"
            if key not in seen:
                seen.add(key)
                users.append({
                    "username": username,
                    "terminal": terminal,
                    "loginTime": login_time,
                    "host": host,
                })
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        users = []

    # Newer Ubuntu has no /run/utmp, so `who` prints nothing there.
    if not users:
        users = _loginctl_users()

    users.sort(key=lambda u: u["username"])
    _cache["data"] = users
    _cache["ts"] = now
    return users


def get_recent_logins(count=20):
    entries = []
    try:
        result = subprocess.run(
            ["last", "-n", str(count), "-w"],
            capture_output=True, text=True, timeout=5,
        )
        for line in result.stdout.strip().splitlines():
            line = line.strip()
            if (
                not line
                or line.startswith("wtmp")
                or line.startswith("reboot")
            ):
                continue
            parts = line.split()
            if len(parts) < 4:
                continue
            entries.append({
                "username": parts[0],
                "terminal": parts[1],
                "info": " ".join(parts[2:]),
            })
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        entries = []
    return entries


# ── Lab Grading Engine ─────────────────────────────────────────

# Required files of each lab's submission tree (see the lab instruction's Submit section).
# This measures what was handed in, not whether it is correct.
LAB_SPECS = {
    "lab1": {
        "total_points": 100,
        "files": [
            "README.md",
            "task1_os_info.txt",
            "task2_file_commands.txt",
            "task3_apt.txt",
            "task4_process_list.txt",
            "task5_multitasking.txt",
            "task6_virtualization_check.txt",
        ],
        "dirs": ["task2_files", "images"],
    },
    "lab2": {
        "total_points": 100,
        "files": [
            "README.md",
            "evidence/paths.txt",
            "evidence/tree.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab3": {
        "total_points": 100,
        "files": [
            "README.md",
            "evidence/wildcards.txt",
            "evidence/links.txt",
            "evidence/replacement.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab4": {
        "total_points": 100,
        "files": [
            "README.md", "checkpoint.txt", "evidence/commands.txt",
            "evidence/selected.txt", "evidence/fields.txt", "evidence/normal.txt",
            "evidence/edge.txt", "evidence/stdout.txt", "evidence/stderr.txt",
            "evidence/status.txt", "evidence/checkpoint-selected.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab5": {
        "total_points": 100,
        "files": [
            "README.md",
            "two_workers.c",
            "evidence/normal.txt",
            "evidence/changed.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab6": {
        "total_points": 100,
        "files": [
            "README.md",
            "evidence/policy.txt",
            "evidence/traversal.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab7": {
        "total_points": 100,
        "files": [
            "README.md",
            "count_words.sh",
            "evidence/normal.txt",
            "evidence/edge.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab8": {
        "total_points": 100,
        "files": [
            "README.md",
            "buy.sh",
            "evidence/trace.txt",
            "evidence/race.txt",
            "evidence/locked.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab9": {
        "total_points": 100,
        "files": [
            "README.md",
            "worker.sh",
            "evidence/opposite.txt",
            "evidence/ordered.txt",
        ],
        "dirs": ["evidence"],
    },
    "lab10": {
        "total_points": 100,
        "files": [
            "README.md",
            "backup.sh",
            "evidence/restore.txt",
            "evidence/automation.txt",
        ],
        "dirs": ["evidence"],
    },
}

# ── Class Activity Specs ───────────────────────────────────────

_ACTIVITY_MD_DIR = (
    Path(__file__).resolve().parent.parent.parent
    / "lectures"
    / "class-activity"
)
_SKIP_CONTENT_DIRS = frozenset(("screenshots", "images"))


def _parse_activity_spec(md_path, activity_name):
    try:
        text = Path(md_path).read_text(encoding="utf-8")
    except OSError:
        return None

    tree_block = None
    in_code = False
    buf = []
    for line in text.splitlines():
        if line.strip().startswith("```"):
            if in_code:
                block = "\n".join(buf)
                if (
                    f"{activity_name}/" in block
                    and ("├" in block or "└" in block)
                ):
                    tree_block = block
                    break
                buf = []
            in_code = not in_code
            continue
        if in_code:
            buf.append(line)

    if not tree_block:
        return None

    files, dirs = [], []
    root_found = False
    base_indent = None
    stack = []

    for raw in tree_block.splitlines():
        m = re.search(r"([├└])── (.+)", raw)
        if not m:
            continue
        marker_pos = raw.index(m.group(1))
        entry_raw = m.group(2)

        if not root_found:
            if entry_raw.strip().rstrip("/") == activity_name:
                root_found = True
            continue

        if base_indent is None:
            base_indent = marker_pos
        depth = (marker_pos - base_indent) // 4
        if depth < 0:
            break

        entry = re.sub(r"\s{2,}#.*$", "", entry_raw).strip()
        entry = re.sub(r"\s+←.*$", "", entry).strip()
        if not entry or "..." in entry:
            continue

        is_dir = entry.endswith("/")
        name = entry.rstrip("/")
        stack = stack[:depth]

        if is_dir:
            rel = "/".join(stack + [name]) if stack else name
            dirs.append(rel)
            stack.append(name)
        else:
            cm = re.search(r"\s{2,}#\s*(.+)$", entry_raw)
            if cm and re.search(r"optional|bonus", cm.group(1), re.I):
                continue
            if stack and stack[0] in _SKIP_CONTENT_DIRS:
                continue
            rel = "/".join(stack + [name]) if stack else name
            files.append(rel)

    if not root_found or (not files and not dirs):
        return None

    total = 100
    for line in text.splitlines():
        if "total" in line.lower() and "|" in line:
            pts = re.search(r"\*\*(\d+)(?:\s*\(\+\d+[^)]*\))?\*\*", line)
            if pts:
                total = int(pts.group(1))
                break

    return {"total_points": total, "files": files, "dirs": dirs}


def _build_activity_specs():
    specs = {}
    for i in range(1, 100):
        md = _ACTIVITY_MD_DIR / f"class-activity{i}.md"
        if not md.exists():
            break
        spec = _parse_activity_spec(md, f"activity{i}")
        if spec:
            specs[f"activity{i}"] = spec
    return specs


ACTIVITY_SPECS = _build_activity_specs()

# Hard-coded override for activity1 (its markdown tree is complex)
ACTIVITY_SPECS["activity1"] = {
    "total_points": 100,
    "files": [
        "README.md",
        "task1/file_creator_lib.c",
        "task1/file_creator_sys.c",
        "task1/file_reader_lib.c",
        "task1/file_reader_sys.c",
        "task2/dir_list_lib.c",
        "task2/dir_list_sys.c",
        "task3_strace/strace_lib_task1.txt",
        "task3_strace/strace_sys_task1.txt",
        "task3_strace/strace_lib_reader.txt",
        "task3_strace/strace_sys_reader.txt",
        "task3_strace/strace_summary_lib.txt",
        "task3_strace/strace_summary_sys.txt",
        "screenshots/task4_system_info.png",
        "screenshots/task4_process_info.png",
        "screenshots/task4_modules.png",
        "screenshots/task4_os_layers_diagram.png",
    ],
    "dirs": ["screenshots", "task1", "task2", "task3_strace"],
}

# Activity 5 permits any programming language, so source filenames vary.
ACTIVITY_SPECS["activity5"] = {
    "total_points": 100,
    "files": [
        "README.md",
        "screenshots/task1_before_semaphore.png",
        "screenshots/task1_after_semaphore.png",
        "screenshots/task2_before_semaphore.png",
        "screenshots/task2_after_semaphore.png",
    ],
    "dirs": ["screenshots", "task1_particles", "task2_hello"],
}

# Activity 6 permits any programming language, so source filenames vary.
ACTIVITY_SPECS["activity6"] = {
    "total_points": 100,
    "files": [
        "README.md",
        "screenshots/task1_deadlock.png",
        "screenshots/task2_prevention.png",
    ],
    "dirs": ["screenshots", "task1_deadlock", "task2_prevention"],
}

_SCREENSHOT_KEYWORDS = {
    "screenshots/task4_system_info.png": [
        ["system", "info"], ["cpuinfo"], ["meminfo"], ["cpu"], ["mem"],
    ],
    "screenshots/task4_process_info.png": [
        ["process", "info"], ["process"], ["proc"],
    ],
    "screenshots/task4_modules.png": [["mod"]],
    "screenshots/task4_os_layers_diagram.png": [["layer"]],
}

_DIR_ALIASES = {"task3_strace": ["task3"]}


def _try_alias(expected_lower, existing):
    for spec_dir, alts in _DIR_ALIASES.items():
        sd = spec_dir.lower()
        if expected_lower == sd or expected_lower.startswith(sd + "/"):
            for alt in alts:
                p = alt + expected_lower[len(sd):]
                if p in existing:
                    return existing[p]
        for alt in alts:
            al = alt.lower()
            if expected_lower == al or expected_lower.startswith(al + "/"):
                p = sd + expected_lower[len(al):]
                if p in existing:
                    return existing[p]
    return None


# ── File-System Helpers ────────────────────────────────────────


# A student's course repository folder: the new name first, then the name used before 2026.
REPO_PREFIXES = ("os-gic-", "os-se-")


def _find_lab_root(username, lab_name):
    home = Path(f"/home/{username}")
    if not home.is_dir():
        return None
    try:
        for d in home.iterdir():
            if d.is_dir() and d.name.lower().startswith(REPO_PREFIXES):
                for sub in d.iterdir():
                    if sub.is_dir() and sub.name.lower().startswith("os-lab-"):
                        lab_dir = sub / lab_name
                        if lab_dir.is_dir():
                            return lab_dir
        for d in home.iterdir():
            if d.is_dir() and d.name.lower().startswith("os-lab-"):
                lab_dir = d / lab_name
                if lab_dir.is_dir():
                    return lab_dir
        lab_dir = home / lab_name
        if lab_dir.is_dir():
            return lab_dir
    except PermissionError:
        return None
    return None


def _find_activity_root(username, activity_name):
    home = Path(f"/home/{username}")
    if not home.is_dir():
        return None
    try:
        for d in home.iterdir():
            if d.is_dir() and d.name.lower().startswith(REPO_PREFIXES):
                for sub in d.iterdir():
                    if sub.is_dir() and sub.name.lower().startswith(
                        "os-class-activit"
                    ):
                        act_dir = sub / activity_name
                        if act_dir.is_dir():
                            return act_dir
        for d in home.iterdir():
            if d.is_dir() and d.name.lower().startswith("os-class-activit"):
                act_dir = d / activity_name
                if act_dir.is_dir():
                    return act_dir
        act_dir = home / activity_name
        if act_dir.is_dir():
            return act_dir
    except PermissionError:
        return None
    return None


def _get_file_submission_dates(root):
    if not root or not Path(root).is_dir():
        _debug_log("git-dates: skipped; invalid root:", root)
        return {}
    try:
        repo_prefix = ""
        prefix_result = subprocess.run(
            ["git", "rev-parse", "--show-prefix"],
            capture_output=True, text=True, timeout=5,
            cwd=str(root),
        )
        if prefix_result.returncode == 0:
            repo_prefix = (prefix_result.stdout or "").strip().replace(
                "\\", "/"
            )
            if repo_prefix and not repo_prefix.endswith("/"):
                repo_prefix += "/"
        _debug_log(
            "git-dates: repo prefix", repr(repo_prefix), "for", str(root)
        )

        _debug_log("git-dates: running git log in", str(root))
        result = subprocess.run(
            [
                "git", "log", "--diff-filter=A", "--format=DATE:%aI",
                "--name-only", "--", ".",
            ],
            capture_output=True, text=True, timeout=10,
            cwd=str(root),
        )
        if result.returncode != 0 or not result.stdout.strip():
            _debug_log(
                "git-dates: empty or failed",
                "cwd=" + str(root),
                "returncode=" + str(result.returncode),
                "stderr=" + repr((result.stderr or "").strip()[:400]),
                "stdout=" + repr((result.stdout or "").strip()[:400]),
                "service_user=" + os.environ.get("USER", "?"),
                "path=" + os.environ.get("PATH", ""),
            )
            return {}

        file_dates = {}
        current_date = None
        for line in result.stdout.strip().splitlines():
            if line.startswith("DATE:"):
                current_date = line[5:]
            elif line.strip() and current_date:
                fname = line.strip().replace("\\", "/")
                if repo_prefix and fname.startswith(repo_prefix):
                    fname = fname[len(repo_prefix):]
                if fname.startswith("./"):
                    fname = fname[2:]
                if not fname:
                    continue
                file_dates[fname] = current_date
        _debug_log(
            "git-dates: parsed", len(file_dates), "entries from", str(root),
        )
        return file_dates
    except subprocess.TimeoutExpired as exc:
        _debug_log(
            "git-dates: timeout",
            "cwd=" + str(root),
            "timeout=" + str(exc.timeout),
        )
        return {}
    except FileNotFoundError as exc:
        _debug_log("git-dates: git not found", "cwd=" + str(root), repr(exc))
        return {}
    except OSError as exc:
        _debug_log("git-dates: os error", "cwd=" + str(root), repr(exc))
        return {}


def _calc_late_penalty(file_dates, deadline_iso, penalty_per_day):
    if not file_dates or not deadline_iso:
        return None
    try:
        deadline_dt = datetime.fromisoformat(deadline_iso)
        if deadline_dt.tzinfo is None:
            deadline_dt = deadline_dt.replace(tzinfo=_PPH)
    except (ValueError, TypeError):
        return None

    total_files = len(file_dates)
    late_files = 0
    max_days_late = 0

    for _fname, date_iso in file_dates.items():
        try:
            fdt = datetime.fromisoformat(date_iso)
            if fdt.tzinfo is None:
                fdt = fdt.replace(tzinfo=_PPH)
            if fdt > deadline_dt:
                late_files += 1
                days = math.ceil(
                    (fdt - deadline_dt).total_seconds() / 86400
                )
                if days > max_days_late:
                    max_days_late = days
        except (ValueError, TypeError):
            continue

    if late_files == 0:
        return {
            "late": False, "lateFiles": 0, "totalFiles": total_files,
            "weight": 0, "daysLate": 0, "penalty": 0,
        }

    weight = round(late_files / total_files, 4)
    penalty = round(weight * max_days_late * penalty_per_day, 2)
    return {
        "late": True,
        "lateFiles": late_files,
        "totalFiles": total_files,
        "weight": weight,
        "daysLate": max_days_late,
        "penalty": penalty,
    }


def _list_recursive(root):
    result = {}
    root = Path(root)
    try:
        for item in root.rglob("*"):
            rel = str(item.relative_to(root)).replace("\\", "/")
            result[rel.lower()] = rel
    except PermissionError:
        pass
    return result


# ── Grading Functions ──────────────────────────────────────────


def grade_student_lab(username, lab_name):
    spec = LAB_SPECS.get(lab_name)
    if not spec:
        return {"error": f"Unknown lab: {lab_name}"}

    lab_root = _find_lab_root(username, lab_name)
    if not lab_root:
        return {
            "username": username, "lab": lab_name, "score": 0,
            "finalScore": 0, "total": spec["total_points"],
            "percentage": 0, "finalPercentage": 0,
            "found": False, "labPath": None, "items": [],
            "feedback": [
                f"Lab directory not found. Expected "
                f"~/os-gic-<ID>/os-lab-<ID>/{lab_name}/"
            ],
        }

    all_items = spec.get("files", []) + spec.get("dirs", [])
    total_items = len(all_items)
    if total_items == 0:
        return {"error": "No items defined for this lab."}

    points_per_item = spec["total_points"] / total_items
    existing = _list_recursive(lab_root)

    score = 0.0
    items = []
    feedback = []

    for expected in all_items:
        expected_lower = expected.lower()
        is_dir = expected in spec.get("dirs", [])
        item_type = "dir" if is_dir else "file"

        if expected_lower in existing:
            actual_path = existing[expected_lower]
            full_path = lab_root / actual_path
            type_ok = (
                full_path.is_dir() if is_dir else full_path.is_file()
            )
            if not type_ok:
                items.append({
                    "expected": expected, "status": "wrong_type",
                    "points": 0, "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(
                    f"'{expected}' exists but is "
                    f"{'a file' if is_dir else 'a directory'} "
                    f"(expected {item_type})."
                )
                continue

            if actual_path != expected:
                penalty = min(1.0, points_per_item)
                earned = max(0, points_per_item - penalty)
                score += earned
                items.append({
                    "expected": expected, "actual": actual_path,
                    "status": "case_mismatch",
                    "points": round(earned, 2),
                    "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(
                    f"'{actual_path}' should be '{expected}' "
                    f"(naming convention: all lowercase with underscores). "
                    f"-1 point."
                )
            else:
                score += points_per_item
                items.append({
                    "expected": expected, "status": "ok",
                    "points": round(points_per_item, 2),
                    "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
        else:
            items.append({
                "expected": expected, "status": "missing",
                "points": 0, "maxPoints": round(points_per_item, 2),
                "type": item_type,
            })
            feedback.append(f"Missing {item_type}: '{expected}'")

    score = round(min(score, spec["total_points"]), 2)
    file_dates = _get_file_submission_dates(lab_root)
    sub_date = max(file_dates.values()) if file_dates else None

    dl = _deadlines.get(lab_name, {})
    late_info = _calc_late_penalty(
        file_dates, dl.get("due"), dl.get("penalty", 5),
    )
    final_score = score
    if late_info and late_info["late"]:
        final_score = round(max(0, score - late_info["penalty"]), 2)
        feedback.append(
            f"Late penalty: {late_info['lateFiles']}/{late_info['totalFiles']}"
            f" files submitted late (max {late_info['daysLate']}d) — "
            f"-{late_info['penalty']} pts "
            f"(weight {late_info['weight']:.0%})"
        )

    return {
        "username": username, "lab": lab_name,
        "score": score, "finalScore": final_score,
        "total": spec["total_points"],
        "percentage": round(score / spec["total_points"] * 100, 1),
        "finalPercentage": round(final_score / spec["total_points"] * 100, 1),
        "found": True, "labPath": str(lab_root),
        "submissionDate": sub_date, "lateInfo": late_info,
        "fileDates": file_dates,
        "deadline": dl if dl else None,
        "items": items, "feedback": feedback,
    }


def grade_all_students(lab_name=None):
    labs = [lab_name] if lab_name else list(LAB_SPECS.keys())
    results = []
    for sid in sorted(STUDENTS.keys()):
        info = STUDENTS[sid]
        linux_user = info["user"]
        for lab in labs:
            try:
                g = grade_student_lab(linux_user, lab)
                g["id"] = sid
                g["name"] = info["name"]
                results.append(g)
            except (PermissionError, OSError):
                results.append({
                    "username": linux_user, "id": sid,
                    "name": info["name"], "lab": lab, "score": 0,
                    "finalScore": 0,
                    "total": LAB_SPECS.get(lab, {}).get("total_points", 0),
                    "percentage": 0, "finalPercentage": 0,
                    "found": False, "labPath": None,
                    "items": [],
                    "feedback": [
                        "Permission denied: cannot access home directory."
                    ],
                })
    return results


def grade_student_activity(username, activity_name):
    spec = ACTIVITY_SPECS.get(activity_name)
    if not spec:
        return {"error": f"Unknown activity: {activity_name}"}

    act_root = _find_activity_root(username, activity_name)
    if not act_root:
        return {
            "username": username, "activity": activity_name,
            "score": 0, "finalScore": 0, "total": spec["total_points"],
            "percentage": 0, "finalPercentage": 0,
            "found": False, "activityPath": None,
            "items": [],
            "feedback": [
                f"Activity directory not found. Expected "
                f"~/os-gic-<ID>/os-class-activities-<ID>/{activity_name}/"
            ],
        }

    all_items = spec.get("files", []) + spec.get("dirs", [])
    total_items = len(all_items)
    if total_items == 0:
        return {"error": "No items defined for this activity."}

    points_per_item = spec["total_points"] / total_items
    existing = _list_recursive(act_root)

    score = 0.0
    items = []
    feedback = []

    for expected in all_items:
        expected_lower = expected.lower()
        is_dir = expected in spec.get("dirs", [])
        item_type = "dir" if is_dir else "file"

        if expected_lower in existing:
            actual_path = existing[expected_lower]
            full_path = act_root / actual_path
            type_ok = (
                full_path.is_dir() if is_dir else full_path.is_file()
            )
            if not type_ok:
                items.append({
                    "expected": expected, "status": "wrong_type",
                    "points": 0, "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(
                    f"'{expected}' exists but is "
                    f"{'a file' if is_dir else 'a directory'} "
                    f"(expected {item_type})."
                )
                continue

            if actual_path != expected:
                penalty = min(1.0, points_per_item)
                earned = max(0, points_per_item - penalty)
                score += earned
                items.append({
                    "expected": expected, "actual": actual_path,
                    "status": "case_mismatch",
                    "points": round(earned, 2),
                    "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(
                    f"'{actual_path}' should be '{expected}' "
                    f"(naming convention). -1 point."
                )
            else:
                score += points_per_item
                items.append({
                    "expected": expected, "status": "ok",
                    "points": round(points_per_item, 2),
                    "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
        elif (
            alias_path := _try_alias(expected_lower, existing)
        ) is not None:
            actual_path = alias_path
            full_path = act_root / actual_path
            type_ok = (
                full_path.is_dir() if is_dir else full_path.is_file()
            )
            if not type_ok:
                items.append({
                    "expected": expected, "status": "wrong_type",
                    "points": 0, "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(
                    f"'{expected}' exists but is "
                    f"{'a file' if is_dir else 'a directory'} "
                    f"(expected {item_type})."
                )
                continue
            score += points_per_item
            items.append({
                "expected": expected, "actual": actual_path,
                "status": "ok",
                "points": round(points_per_item, 2),
                "maxPoints": round(points_per_item, 2),
                "type": item_type,
            })
        else:
            # Screenshot keyword matching for activity1
            matched_path = None
            if expected in _SCREENSHOT_KEYWORDS:
                keyword_groups = _SCREENSHOT_KEYWORDS[expected]
                for ex_lower, ex_actual in existing.items():
                    if not ex_lower.startswith("screenshots/"):
                        continue
                    base = ex_lower.rsplit("/", 1)[-1]
                    base = base.rsplit(".", 1)[0] if "." in base else base
                    if any(
                        all(kw in base for kw in grp)
                        for grp in keyword_groups
                    ):
                        full = act_root / ex_actual
                        if full.is_file():
                            matched_path = ex_actual
                            break

            if matched_path is not None:
                score += points_per_item
                items.append({
                    "expected": expected, "actual": matched_path,
                    "status": "ok",
                    "points": round(points_per_item, 2),
                    "maxPoints": round(points_per_item, 2),
                    "type": "file",
                })
            else:
                items.append({
                    "expected": expected, "status": "missing",
                    "points": 0, "maxPoints": round(points_per_item, 2),
                    "type": item_type,
                })
                feedback.append(f"Missing {item_type}: '{expected}'")

    score = round(min(score, spec["total_points"]), 2)
    file_dates = _get_file_submission_dates(act_root)
    sub_date = max(file_dates.values()) if file_dates else None

    dl = _deadlines.get(activity_name, {})
    late_info = _calc_late_penalty(
        file_dates, dl.get("due"), dl.get("penalty", 5),
    )
    final_score = score
    if late_info and late_info["late"]:
        final_score = round(max(0, score - late_info["penalty"]), 2)
        feedback.append(
            f"Late penalty: {late_info['lateFiles']}/{late_info['totalFiles']}"
            f" files submitted late (max {late_info['daysLate']}d) — "
            f"-{late_info['penalty']} pts "
            f"(weight {late_info['weight']:.0%})"
        )

    return {
        "username": username, "activity": activity_name,
        "score": score, "finalScore": final_score,
        "total": spec["total_points"],
        "percentage": round(score / spec["total_points"] * 100, 1),
        "finalPercentage": round(final_score / spec["total_points"] * 100, 1),
        "found": True, "activityPath": str(act_root),
        "submissionDate": sub_date, "lateInfo": late_info,
        "fileDates": file_dates,
        "deadline": dl if dl else None,
        "items": items, "feedback": feedback,
    }


def grade_all_activities(activity_name=None):
    acts = [activity_name] if activity_name else list(ACTIVITY_SPECS.keys())
    results = []
    for sid in sorted(STUDENTS.keys()):
        info = STUDENTS[sid]
        linux_user = info["user"]
        for act in acts:
            try:
                g = grade_student_activity(linux_user, act)
                g["id"] = sid
                g["name"] = info["name"]
                results.append(g)
            except (PermissionError, OSError):
                results.append({
                    "username": linux_user, "id": sid,
                    "name": info["name"], "activity": act, "score": 0,
                    "finalScore": 0,
                    "total": ACTIVITY_SPECS.get(act, {}).get(
                        "total_points", 0
                    ),
                    "percentage": 0, "finalPercentage": 0,
                    "found": False, "activityPath": None,
                    "items": [],
                    "feedback": [
                        "Permission denied: cannot access home directory."
                    ],
                })
    return results


def get_leaderboard():
    all_grades = grade_all_students()
    all_acts = grade_all_activities()
    per_student = {}

    def add_grade(target, category, key, grade):
        score = grade.get("score", 0) or 0
        final_score = grade.get("finalScore", score)
        total = grade.get("total", 0) or 0
        late_info = grade.get("lateInfo") or {}
        is_late = bool(late_info.get("late"))
        penalty = round(max(0, score - final_score), 2)
        percentage = round(final_score / total * 100, 1) if total else 0

        target[category][key] = {
            "score": final_score,
            "rawScore": score,
            "finalScore": final_score,
            "total": total,
            "percentage": percentage,
            "rawPercentage": grade.get("percentage", percentage),
            "finalPercentage": percentage,
            "found": grade.get("found", False),
            "late": is_late,
            "lateInfo": late_info if late_info else None,
            "penalty": penalty,
        }
        target["totalRawScore"] += score
        target["totalScore"] += final_score
        target["totalPossible"] += total
        if is_late:
            target["lateCount"] += 1
            target["totalPenalty"] = round(target["totalPenalty"] + penalty, 2)

    for g in all_grades:
        sid = g.get("id", g["username"])
        if sid not in per_student:
            per_student[sid] = {
                "id": sid, "username": g["username"],
                "name": g.get("name", sid),
                "labs": {}, "activities": {},
                "totalRawScore": 0, "totalScore": 0,
                "totalPossible": 0, "lateCount": 0,
                "totalPenalty": 0,
            }
        add_grade(per_student[sid], "labs", g["lab"], g)

    for g in all_acts:
        sid = g.get("id", g["username"])
        if sid not in per_student:
            per_student[sid] = {
                "id": sid, "username": g["username"],
                "name": g.get("name", sid),
                "labs": {}, "activities": {},
                "totalRawScore": 0, "totalScore": 0,
                "totalPossible": 0, "lateCount": 0,
                "totalPenalty": 0,
            }
        add_grade(per_student[sid], "activities", g["activity"], g)

    board = []
    for s in per_student.values():
        s["totalPercentage"] = (
            round(s["totalScore"] / s["totalPossible"] * 100, 1)
            if s["totalPossible"] > 0
            else 0
        )
        s["totalRawPercentage"] = (
            round(s["totalRawScore"] / s["totalPossible"] * 100, 1)
            if s["totalPossible"] > 0
            else 0
        )
        board.append(s)

    board.sort(key=lambda x: x["totalScore"], reverse=True)
    for i, entry in enumerate(board):
        entry["rank"] = i + 1
    return board


def get_marks_board():
    """The course leaderboard: students ranked by their PUBLISHED instructor
    marks (labs and class activities).

    A work counts once at least one roster student has a published mark for
    it. Inside a counted work a student with no published mark scores 0, so
    every row is measured against the same set of works. Labs are out of 10
    and activities out of 100, so the score is the mean of points/max over
    the counted works (each work weighs the same), as a percentage; raw
    points would let the activities swamp the labs. Equal scores share a
    rank. A student with no published mark is not listed. Entries carry id,
    username and name; callers decide what a student may see (see
    route_my_leaderboard)."""
    marks = _load_marks()
    rubrics = {}
    given = {}   # work -> {sid: (points, max)} for published marks only
    for work in list(LAB_SPECS.keys()) + list(ACTIVITY_SPECS.keys()):
        for user, entry in (marks.get(work) or {}).items():
            sid = _USER_TO_SID.get(user)
            if not sid or not isinstance(entry, dict) or not entry.get("published"):
                continue
            if work not in rubrics:
                rubrics[work] = _rubric(work)
            view = _mark_view(work, entry, rubrics[work])
            if view["total"] is None or not view["max"]:
                continue
            given.setdefault(work, {})[sid] = (view["total"], view["max"])
    works = list(given.keys())
    sids = {sid for per_work in given.values() for sid in per_work}
    board = []
    for sid in sids:
        ratios = [(given[w][sid][0] / given[w][sid][1]) if sid in given[w] else 0.0 for w in works]
        score = sum(ratios) / len(works) if works else 0.0
        board.append({
            "id": sid, "username": STUDENTS.get(sid, {}).get("user", ""),
            "name": STUDENTS.get(sid, {}).get("name", sid),
            "works": {w: {"total": given[w][sid][0], "max": given[w][sid][1]} for w in works if sid in given[w]},
            "marked": sum(1 for w in works if sid in given[w]),
            "of": len(works),
            "percentage": round(score * 100, 1),
            "_score": round(score, 6),
        })
    board.sort(key=lambda r: (-r["_score"], r["id"]))
    prev, rank = None, 0
    for i, row in enumerate(board):
        if row["_score"] != prev:
            prev, rank = row["_score"], i + 1
        row["rank"] = rank
        del row["_score"]
    return board


def get_student_tree(username, lab_name):
    lab_root = _find_lab_root(username, lab_name)
    if not lab_root:
        return None

    def build_tree(path, depth=0, max_depth=5):
        if depth > max_depth:
            return []
        items = []
        try:
            entries = sorted(
                path.iterdir(),
                key=lambda p: (not p.is_dir(), p.name.lower()),
            )
        except PermissionError:
            return items
        for entry in entries:
            if entry.name.startswith("."):
                continue
            node = {
                "name": entry.name,
                "type": "dir" if entry.is_dir() else "file",
            }
            if entry.is_dir():
                node["children"] = build_tree(entry, depth + 1, max_depth)
            else:
                try:
                    node["size"] = entry.stat().st_size
                except OSError:
                    node["size"] = 0
            items.append(node)
        return items

    return {
        "username": username, "lab": lab_name,
        "path": str(lab_root), "tree": build_tree(lab_root),
    }


def get_student_activity_tree(username, activity_name):
    act_root = _find_activity_root(username, activity_name)
    if not act_root:
        return None

    def build_tree(path, depth=0, max_depth=5):
        if depth > max_depth:
            return []
        items = []
        try:
            entries = sorted(
                path.iterdir(),
                key=lambda p: (not p.is_dir(), p.name.lower()),
            )
        except PermissionError:
            return items
        for entry in entries:
            if entry.name.startswith("."):
                continue
            node = {
                "name": entry.name,
                "type": "dir" if entry.is_dir() else "file",
            }
            if entry.is_dir():
                node["children"] = build_tree(entry, depth + 1, max_depth)
            else:
                try:
                    node["size"] = entry.stat().st_size
                except OSError:
                    node["size"] = 0
            items.append(node)
        return items

    return {
        "username": username, "activity": activity_name,
        "path": str(act_root), "tree": build_tree(act_root),
    }


# ══════════════════════════════════════════════════════════════
#  Instructor marks — rubric, lab records, file viewer
# ══════════════════════════════════════════════════════════════

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
_MARKS_FILE = Path(__file__).resolve().parent / "marks.json"
_marks_lock = threading.Lock()
_TEXT_LIMIT = 200_000
_IMAGE_LIMIT = 4_000_000
_IMAGE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp",
}


def _lab_rubric(lab):
    """Rows of the Grading Criteria table in the lab's instruction."""
    path = _REPO_ROOT / "labs" / lab / f"{lab}-instruction.md"
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        text = ""
    rows = []
    parts = text.split("## Grading Criteria", 1)
    if len(parts) == 2:
        section = parts[1].split("\n## ", 1)[0]
        found = re.findall(
            r"^\|\s*([^|\n]+?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*$", section, re.M
        )
        for label, points in found:
            rows.append({
                "key": f"r{len(rows) + 1}",
                "label": label.replace("`", ""),
                "max": float(points),
            })
    return rows or [{"key": "r1", "label": "Lab mark", "max": 10.0}]


def _activity_rubric(activity):
    """Rows of the Grading Criteria table in the class activity. Its rows
    may have a description column after the points, and a Total row."""
    path = _ACTIVITY_MD_DIR / f"class-{activity}.md"
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        text = ""
    rows = []
    parts = text.split("## Grading Criteria", 1)
    if len(parts) == 2:
        section = parts[1].split("\n## ", 1)[0]
        found = re.findall(
            r"^\|\s*([^|\n]+?)\s*\|\s*\**\s*(\d+(?:\.\d+)?)\s*\**\s*\|", section, re.M
        )
        for label, points in found:
            label = label.replace("`", "").replace("**", "").strip()
            if label.lower() == "total":
                continue
            rows.append({
                "key": f"r{len(rows) + 1}",
                "label": label,
                "max": float(points),
            })
    return rows or [{"key": "r1", "label": "Activity mark", "max": 100.0}]


def _rubric(work):
    """The rubric of a lab (labN) or a class activity (activityN)."""
    return _activity_rubric(work) if work in ACTIVITY_SPECS else _lab_rubric(work)


def _load_marks():
    try:
        with open(_MARKS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _save_marks(data):
    """Write the marks file. Must be called with _marks_lock held."""
    tmp = _MARKS_FILE.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    os.chmod(tmp, 0o600)  # marks are private to the service account
    os.replace(tmp, _MARKS_FILE)


def _mark_view(lab, entry, rubric=None):
    """A stored mark with its rubric rows and totals. entry may be None."""
    rubric = rubric or _rubric(lab)
    entry = entry or {}
    given = entry.get("rows", {})
    rows, total, marked = [], 0.0, 0
    for r in rubric:
        points = given.get(r["key"])
        if points is not None:
            total += points
            marked += 1
        rows.append({"key": r["key"], "label": r["label"],
                     "max": r["max"], "points": points})
    return {
        "rows": rows,
        "total": round(total, 2) if marked else None,
        "max": sum(r["max"] for r in rubric),
        "complete": marked == len(rubric),
        "comment": entry.get("comment", ""),
        "published": bool(entry.get("published")),
        "updated": entry.get("updated", ""),
    }


def _mark_summary(lab, username, marks):
    """The short form shown in tables, or None when nothing is marked."""
    entry = marks.get(lab, {}).get(username)
    if not entry:
        return None
    view = _mark_view(lab, entry)
    return {k: view[k] for k in ("total", "max", "complete", "published")}


def _oslab_modules():
    """The lab helper and its instructor module from this repository."""
    import sys
    folder = str(_REPO_ROOT / "server")
    if folder not in sys.path:
        sys.path.insert(0, folder)
    try:
        import oslab
        import oslab_teach
        return oslab, oslab_teach
    except Exception:
        return None


def _expected_text(item):
    kind, expect = item["kind"], item["expect"]
    if expect is None:
        return ""
    if kind == "int":
        return " or ".join(str(x) for x in expect)
    if kind == "yesno":
        return "yes" if expect == "y" else "no"
    if kind == "path":
        return os.path.relpath(expect[1], expect[0]).replace(os.sep, "/")
    return str(expect)


def _oslab_activity(username, lab):
    """What the student did with oslab in this lab: pre-lab, prediction,
    hints, checks and checkpoint, with the answers marked."""
    mods = _oslab_modules()
    if not mods:
        return {"available": False,
                "reason": "The lab helper is not installed with this site."}
    oslab, teach = mods
    if lab not in oslab.PREDICT:
        return {"available": False,
                "reason": "This lab collects its prediction and checkpoint on paper."}
    try:
        users, flagged = teach.scan(lab)
    except (ValueError, OSError) as exc:
        return {"available": False,
                "reason": f"The class inbox cannot be read: {exc}"}
    kinds = users.get(username, {})
    nonce = teach.released(lab)
    values = oslab.lab_values(lab, username)

    def marked(items, given):
        out = []
        for item in items:
            answer = given.get(item["key"], "")
            out.append({
                "key": item["key"], "question": item["text"], "answer": answer,
                "expected": _expected_text(item),
                "ok": oslab.mark(item["kind"], item["expect"], answer),
            })
        return out

    checks = [{"passed": c.get("passed", 0), "total": c.get("total", 0),
               "failed": c.get("failed", []), "reasons": c.get("reasons", {}), "time": c.get("time", ""),
               "checkpoint": c.get("checkpoint"), "pathError": c.get("path_error")}
              for c in kinds.get("check", [])]
    out = {
        "available": True, "values": values, "released": bool(nonce),
        "flag": username in flagged,
        "started": bool(kinds.get("start")),
        "prelab": None, "prediction": None, "debrief": None, "checkpoint": None,
        "hints": [{"level": h.get("level"), "time": h.get("time", "")}
                  for h in kinds.get("hint", [])],
        "checks": checks,
    }
    if kinds.get("prelab"):
        first = kinds["prelab"][0]
        out["prelab"] = {"firstTry": first.get("first_try"),
                         "questions": first.get("questions"),
                         "time": first.get("time", "")}
    if kinds.get("predict"):
        first = kinds["predict"][0]
        out["prediction"] = {
            "time": first.get("time", ""),
            "answers": marked(oslab.PREDICT[lab](values), first.get("answers", {})),
        }
    if kinds.get("debrief"):
        last = kinds["debrief"][-1]  # a student may run the debrief again; the last one counts
        items = [item for item in oslab.PREDICT[lab](values) if item["expect"] is not None]
        out["debrief"] = {"time": last.get("time", ""),
                          "answers": marked(items, last.get("answers", {}))}
    if kinds.get("checkpoint"):
        first = kinds["checkpoint"][0]
        practice = bool(first.get("practice")) or not nonce
        entry = {"time": first.get("time", ""), "practice": practice,
                 "values": first.get("values", {}), "answers": [],
                 "taskDone": any(c["checkpoint"] for c in checks)}
        if not practice:
            items = oslab.checkpoint_task(lab, username, nonce)[2]
            entry["answers"] = marked(items, first.get("answers", {}))
        out["checkpoint"] = entry
    return out


def _share(right, total):
    """1 point when all are right, half when at least half are, else 0."""
    if not total:
        return 0.0
    return 1.0 if right == total else 0.5 if right * 2 >= total else 0.0


def _mark_suggestions(rubric, activity, grade=None, lab=None):
    """Provisional points from lab records, for the pilot rubric.
    grade is the file check of the submitted folder, for the last row."""
    if not activity.get("available"):
        return {}
    if [r["max"] for r in rubric] != [2.0, 2.0, 2.0, 3.0, 1.0]:
        return {}
    out = {}
    best = max(activity["checks"], key=lambda c: c["passed"], default=None)
    if best:
        extra = 0 if best["checkpoint"] is None else 1
        core_total = best["total"] - extra
        core_passed = best["passed"] - (1 if best["checkpoint"] else 0)
        error = best.get("pathError")
        if error is not None:
            # Labs 2 and 3: the path-error / failure-and-repair milestone belongs to the tests row, not to the files row.
            found, fixed = bool(error.get("error")), bool(error.get("fix"))
            core_total -= 1
            core_passed -= 1 if found and fixed else 0
            out["r2"] = {
                "points": float(found) + float(fixed),
                "note": (f"links.txt: failure after the rename {'recorded' if found else 'missing'}, "
                         f"repair {'recorded' if fixed else 'missing or wrong'}" if lab == "lab3" else
                         f"paths.txt: Error line {'found' if found else 'missing'}, "
                         f"Fix path {'works' if fixed else 'missing or wrong'}"),
            }
        if core_total > 0:
            out["r1"] = {
                "points": round(2 * core_passed / core_total * 2) / 2,
                "note": f"{core_passed} of {core_total} milestones passed",
            }
    if activity.get("prediction"):
        debrief = activity.get("debrief")
        if debrief:
            marks = [a["ok"] for a in debrief["answers"] if a["ok"] is not None]
            out["r3"] = {"points": 1.0 + _share(sum(marks), len(marks)),
                         "note": f"saved in time; debrief: {sum(marks)} of {len(marks)} answers right"}
        else:
            out["r3"] = {"points": 1.0,
                         "note": "saved in time; no debrief yet (add 1 for the correction in the report)"}
    cp = activity.get("checkpoint")
    if cp and not cp["practice"]:
        parent = [a["ok"] for a in cp["answers"] if a.get("key") == "parent" and a["ok"] is not None]
        marks = [a["ok"] for a in cp["answers"] if a.get("key") != "parent" and a["ok"] is not None]
        task = 1.0 if cp["taskDone"] else 0.0
        note = (f"{sum(marks)} of {len(marks)} answers right, file task "
                f"{'done' if cp['taskDone'] else 'not done'}")
        if parent:
            note += f", .. question {'right' if parent[0] else 'wrong'}"
        else:
            note += "; add up to 1 for the sentence"
        out["r4"] = {"points": _share(sum(marks), len(marks)) + task + (1.0 if parent and parent[0] else 0.0),
                     "note": note}
    if grade and grade.get("found"):
        missing = [i["expected"] for i in grade.get("items", []) if i.get("status") != "ok"]
        percent = grade.get("finalPercentage", 0)
        out["r5"] = {"points": 1.0 if percent >= 100 else 0.5 if percent >= 50 else 0.0,
                     "note": "every required file submitted on time" if not missing and percent >= 100
                             else f"file check {percent:g}%" + (f"; missing or misnamed: {', '.join(missing)}" if missing else "; late")}
    return out


def _student_file(username, lab, rel):
    """Read one file of a student's lab folder. Returns (data, error).
    Refuses anything that leaves the lab folder or the student's home,
    because the service account can read more than a student may show."""
    if lab in ACTIVITY_SPECS:
        root = _find_activity_root(username, lab)
    else:
        root = _find_lab_root(username, lab)
    if not root:
        return None, "Lab directory not found."
    if not rel or rel.startswith(("/", "\\")) or ".." in Path(rel).parts:
        return None, "Not a path inside the lab folder."
    try:
        home_real = Path(f"/home/{username}").resolve(strict=True)
        root_real = root.resolve(strict=True)
        real = (root / rel).resolve(strict=True)
    except (OSError, RuntimeError):
        return None, "File not found."
    if home_real not in root_real.parents or root_real not in real.parents:
        return None, "Not a file inside this lab folder."
    if not real.is_file():
        return None, "Not a regular file."
    return _file_payload(real, rel)


def _file_payload(real, rel):
    """What a viewer shows of one regular file, already checked to be one the instructor may see: a picture, the text
    (up to _TEXT_LIMIT), or only that it is binary. Returns (data, error)."""
    size = real.stat().st_size
    kind = _IMAGE_TYPES.get(real.suffix.lower())
    try:
        if kind:
            if size > _IMAGE_LIMIT:
                return None, "The picture is larger than 4 MB."
            import base64
            data = base64.b64encode(real.read_bytes()).decode("ascii")
            return {"path": rel, "kind": "image", "size": size,
                    "dataUrl": f"data:{kind};base64,{data}"}, None
        with open(real, "rb") as f:
            raw = f.read(_TEXT_LIMIT + 1)
    except OSError:
        return None, "The file cannot be read."
    if b"\0" in raw:
        return {"path": rel, "kind": "binary", "size": size}, None
    return {"path": rel, "kind": "text", "size": size,
            "truncated": len(raw) > _TEXT_LIMIT,
            "content": raw[:_TEXT_LIMIT].decode("utf-8", "replace")}, None

# ══════════════════════════════════════════════════════════════
#  Flask Application & Routes
# ══════════════════════════════════════════════════════════════

app = Flask(__name__, static_folder=None)
CORS(app)


# ── Auth Routes ────────────────────────────────────────────────


@app.route("/api/auth/login", methods=["POST"])
def route_auth_login():
    body = request.get_json(silent=True) or {}
    ip = _get_client_ip()
    if _rate_limited(ip):
        return jsonify({"error": "Too many attempts. Try again later."}), 429
    username = str(body.get("username", "")).strip()[:32]
    password = body.get("password", "")
    if not username or not password:
        return jsonify({"error": "Username and password required."}), 400
    # Count failed attempts per address and account: a whole computer room shares one public address, so a
    # per-address limit that also counted good logins locked students out when the class logged in together.
    if _rate_limited(ip + "|" + username):
        return jsonify({"error": "Too many attempts. Try again later."}), 429
    if not verify_password(username, password):
        _record_attempt(ip + "|" + username)
        _record_attempt(ip)
        return jsonify({"error": "Invalid credentials."}), 401
    token, role = create_session(username)
    return jsonify({
        "ok": True, "token": token, "user": username, "role": role,
    })


@app.route("/api/auth/verify", methods=["POST"])
def route_auth_verify():
    body = request.get_json(silent=True) or {}
    token = _get_token() or str(body.get("token", ""))
    session = validate_token(token)
    if session:
        return jsonify({
            "valid": True, "user": session["username"],
            "role": session["role"],
        })
    return jsonify({"valid": False}), 401


@app.route("/api/auth/logout", methods=["POST"])
def route_auth_logout():
    body = request.get_json(silent=True) or {}
    token = _get_token() or str(body.get("token", ""))
    with _session_lock:
        _sessions.pop(token, None)
        _save_sessions()
    return jsonify({"ok": True})


# ── Web Presence Routes ────────────────────────────────────────


@app.route("/api/web/login", methods=["POST"])
def route_web_login():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name", "")).strip()[:50]
    sid = str(body.get("sessionId", "")).strip()[:64]
    if not name or not sid:
        return jsonify({"error": "name and sessionId required"}), 400
    _prune_web_users()
    _web_users[sid] = {
        "name": name, "loginTime": time.time(), "lastSeen": time.time(),
    }
    return jsonify({"ok": True, "count": len(_web_users)})


@app.route("/api/web/heartbeat", methods=["POST"])
def route_web_heartbeat():
    body = request.get_json(silent=True) or {}
    sid = str(body.get("sessionId", "")).strip()[:64]
    if sid in _web_users:
        _web_users[sid]["lastSeen"] = time.time()
    _prune_web_users()
    return jsonify({"ok": True, "count": len(_web_users)})


@app.route("/api/web/logout", methods=["POST"])
def route_web_logout():
    body = request.get_json(silent=True) or {}
    sid = str(body.get("sessionId", "")).strip()[:64]
    _web_users.pop(sid, None)
    _prune_web_users()
    return jsonify({"ok": True, "count": len(_web_users)})


@app.route("/api/web/users")
@auth_required
def route_web_users():
    _prune_web_users()
    users = [
        {"name": v["name"], "loginTime": v["loginTime"], "sessionId": k}
        for k, v in _web_users.items()
    ]
    users.sort(key=lambda u: u["loginTime"])
    return jsonify({
        "users": users, "count": len(users),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    })


# ── Server Presence Routes ─────────────────────────────────────


@app.route("/api/users")
@auth_required
def route_api_users():
    users = get_logged_in_users()
    return jsonify({
        "users": users, "count": len(users),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    })


@app.route("/api/who")
def route_api_who():
    try:
        result = subprocess.run(
            ["who"], capture_output=True, text=True, timeout=5,
        )
        return jsonify({
            "output": result.stdout,
            "timestamp": datetime.utcnow().isoformat() + "Z",
        })
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        return jsonify({"output": "", "error": "who command not available"})


@app.route("/api/last")
def route_api_last():
    count = request.args.get("n", 20, type=int)
    count = max(1, min(count, 100))
    return jsonify({
        "entries": get_recent_logins(count),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    })


@app.route("/api/health")
def route_api_health():
    return jsonify({
        "status": "ok",
        "time": datetime.utcnow().isoformat() + "Z",
    })


# ── Admin Routes ───────────────────────────────────────────────


@app.route("/api/admin/stats")
@admin_required
def route_admin_stats():
    return jsonify({
        "users": get_user_stats(),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    })


@app.route("/api/admin/grades")
@admin_required
def route_admin_grades():
    lab = request.args.get("lab")
    user = request.args.get("user")
    marks = _load_marks()
    if user and lab:
        grade = grade_student_lab(user, lab)
        grade["mark"] = _mark_summary(lab, user, marks)
        return jsonify(grade)
    results = grade_all_students(lab)
    for g in results:
        g["mark"] = _mark_summary(g.get("lab"), g.get("username"), marks)
    return jsonify({"grades": results, "labs": list(LAB_SPECS.keys())})


@app.route("/api/admin/leaderboard")
@admin_required
def route_admin_leaderboard():
    # "leaderboard" (file scores) feeds the Total tab; "marks" is the
    # leaderboard proper, ranked by published instructor marks.
    return jsonify({
        "leaderboard": get_leaderboard(),
        "marks": get_marks_board(),
        "labs": list(LAB_SPECS.keys()),
        "activities": list(ACTIVITY_SPECS.keys()),
    })


@app.route("/api/admin/tree")
@admin_required
def route_admin_tree():
    user = request.args.get("user")
    lab = request.args.get("lab")
    if not user or not lab:
        return jsonify({"error": "user and lab params required"}), 400
    tree = get_student_tree(user, lab)
    if tree is None:
        return jsonify({"error": "Lab directory not found"}), 404
    return jsonify(tree)


@app.route("/api/admin/deadlines", methods=["POST"])
@admin_required
def route_admin_deadlines_post():
    body = request.get_json(silent=True) or {}
    deadlines = body if isinstance(body, dict) else {}
    clean = {}
    for lab_key, val in deadlines.items():
        lab_key = str(lab_key).strip()[:20]
        if not lab_key or not isinstance(val, dict):
            continue
        due = str(val.get("due", "")).strip()[:30]
        penalty = val.get("penalty", 5)
        if isinstance(penalty, (int, float)):
            penalty = max(0, min(100, int(penalty)))
        else:
            penalty = 5
        if due:
            clean[lab_key] = {"due": due, "penalty": penalty}
    global _deadlines
    _deadlines = clean
    _save_deadlines(clean)
    return jsonify({"ok": True, "deadlines": clean})


@app.route("/api/admin/activities")
@admin_required
def route_admin_activities():
    activity = request.args.get("activity")
    user = request.args.get("user")
    marks = _load_marks()
    if user and activity:
        grade = grade_student_activity(user, activity)
        grade["mark"] = _mark_summary(activity, user, marks)
        return jsonify(grade)
    grades = grade_all_activities(activity)
    for g in grades:
        g["mark"] = _mark_summary(g.get("activity"), g.get("username"), marks)
    return jsonify({
        "grades": grades, "activities": list(ACTIVITY_SPECS.keys()),
    })


@app.route("/api/admin/activity-tree")
@admin_required
def route_admin_activity_tree():
    user = request.args.get("user")
    activity = request.args.get("activity")
    if not user or not activity:
        return jsonify({"error": "user and activity params required"}), 400
    tree = get_student_activity_tree(user, activity)
    if tree is None:
        return jsonify({"error": "Activity directory not found"}), 404
    return jsonify(tree)


# ── Instructor marks (admin) ───────────────────────────────────


def _mark_target():
    """(user, lab, error response) from the query string or JSON body."""
    body = request.get_json(silent=True) or {}
    user = request.args.get("user") or body.get("user")
    lab = request.args.get("lab") or body.get("lab")
    if lab not in LAB_SPECS and lab not in ACTIVITY_SPECS:
        return None, None, (jsonify({"error": "Unknown lab or activity."}), 400)
    if user not in _USER_TO_SID:
        return None, None, (jsonify({"error": "Student not found in roster."}), 404)
    return user, lab, None


@app.route("/api/admin/mark")
@admin_required
def route_admin_mark():
    user, lab, error = _mark_target()
    if error:
        return error
    rubric = _rubric(lab)
    # Class activities have no oslab records, so nothing to suggest from.
    activity = None if lab in ACTIVITY_SPECS else _oslab_activity(user, lab)
    sid = _USER_TO_SID[user]
    return jsonify({
        "user": user, "lab": lab, "id": sid, "name": STUDENTS[sid]["name"],
        "mark": _mark_view(lab, _load_marks().get(lab, {}).get(user), rubric),
        "suggested": _mark_suggestions(rubric, activity, grade_student_lab(user, lab), lab=lab) if activity else {},
        "activity": activity,
    })


@app.route("/api/admin/mark", methods=["POST"])
@admin_required
def route_admin_mark_post():
    user, lab, error = _mark_target()
    if error:
        return error
    body = request.get_json(silent=True) or {}
    given = body.get("rows") if isinstance(body.get("rows"), dict) else {}
    rows = {}
    for r in _rubric(lab):
        value = given.get(r["key"])
        if value is None or value == "":
            continue
        try:
            points = round(float(value) * 2) / 2
        except (TypeError, ValueError):
            return jsonify({"error": f"Points for '{r['label']}' must be a number."}), 400
        if not 0 <= points <= r["max"]:
            return jsonify({"error": f"Points for '{r['label']}' must be between 0 and {r['max']:g}."}), 400
        rows[r["key"]] = points
    entry = {
        "rows": rows,
        "comment": str(body.get("comment", ""))[:2000],
        "published": bool(body.get("published")),
        "updated": datetime.now(_PPH).isoformat(timespec="seconds"),
        "by": request._session["username"],  # type: ignore
    }
    with _marks_lock:
        marks = _load_marks()
        marks.setdefault(lab, {})[user] = entry
        _save_marks(marks)
    return jsonify({"ok": True, "mark": _mark_view(lab, entry)})


@app.route("/api/admin/marks/publish", methods=["POST"])
@admin_required
def route_admin_marks_publish():
    body = request.get_json(silent=True) or {}
    lab = body.get("lab")
    if lab not in LAB_SPECS and lab not in ACTIVITY_SPECS:
        return jsonify({"error": "Unknown lab or activity."}), 400
    published = bool(body.get("published"))
    with _marks_lock:
        marks = _load_marks()
        entries = marks.get(lab, {})
        for entry in entries.values():
            entry["published"] = published
        _save_marks(marks)
    return jsonify({"ok": True, "lab": lab, "published": published, "count": len(entries)})


@app.route("/api/admin/file")
@admin_required
def route_admin_file():
    user, lab, error = _mark_target()
    if error:
        return error
    data, problem = _student_file(user, lab, request.args.get("path", ""))
    if problem:
        return jsonify({"error": problem}), 404
    return jsonify(data)


# ── Deadlines (any authenticated user) ────────────────────────


@app.route("/api/deadlines")
@auth_required
def route_api_deadlines():
    return jsonify({"deadlines": _load_deadlines()})


# ── Student Self-Service Routes ────────────────────────────────


def _get_student_info():
    """Look up student from current session. Returns (sid, info)."""
    username = request._session["username"] # type: ignore
    sid = _USER_TO_SID.get(username)
    info = STUDENTS.get(sid) if sid else None
    return sid, info


@app.route("/api/my/profile")
@auth_required
def route_my_profile():
    """The logged-in account for the portal's profile page: account, role, the student's own ID and name, and
    their practice rank when the practice room is installed."""
    s = request._session  # type: ignore
    user = s["username"]
    sid = _USER_TO_SID.get(user)
    out = {"user": user, "role": s["role"], "id": sid or "", "name": STUDENTS.get(sid, {}).get("name", "") if sid else ""}
    if sid:
        _common, prac = _practice_mods()
        if prac:
            try:
                entries, metas, profs = prac.ledger(), prac.all_metas(), prac.profiles()
                profile, _st = _practice_profile(prac, user, entries, metas, profs)
                out["practice"] = {"xp": profile["xp"], "rank": profile["rank"], "clears": profile["clears"],
                                   "nick": (profs.get(user) or {}).get("nick", "")}
            except Exception as exc:  # practice data unreadable: the profile still works
                print("[profile] practice:", exc, flush=True)
    return jsonify(out)


@app.route("/api/my/grades")
@auth_required
def route_my_grades():
    sid, info = _get_student_info()
    if not info:
        return jsonify({"error": "Student not found in roster"}), 404
    linux_user = info["user"]
    labs = list(LAB_SPECS.keys())
    grades = []
    for lab in labs:
        try:
            g = grade_student_lab(linux_user, lab)
            g["id"] = sid or ""
            g["name"] = info["name"]
            grades.append(g)
        except (PermissionError, OSError):
            grades.append({
                "username": linux_user, "id": sid, "name": info["name"],
                "lab": lab, "score": 0, "finalScore": 0,
                "total": LAB_SPECS[lab]["total_points"],
                "percentage": 0, "finalPercentage": 0,
                "found": False, "labPath": None,
                "items": [],
                "feedback": ["Cannot access lab directory."],
            })
    marks = _load_marks()
    for g in grades:
        entry = marks.get(g.get("lab"), {}).get(linux_user)
        g["mark"] = _mark_view(g["lab"], entry) if entry and entry.get("published") else None
    return jsonify({"grades": grades, "labs": labs})


@app.route("/api/my/tree")
@auth_required
def route_my_tree():
    sid, info = _get_student_info()
    if not info:
        return jsonify({"error": "Student not found in roster"}), 404
    lab = request.args.get("lab")
    if not lab:
        return jsonify({"error": "lab param required"}), 400
    tree = get_student_tree(info["user"], lab)
    if tree is None:
        return jsonify({"error": "Lab directory not found"}), 404
    return jsonify(tree)


@app.route("/api/my/leaderboard")
@auth_required
def route_my_leaderboard():
    """Ranked by published marks. A student sees only the rank, the student
    ID (as before), the score and whether the row is their own: no names, account names, file scores or
    per-lab marks of other students."""
    me = request._session["username"]  # type: ignore
    full = get_marks_board()
    board = [{
        "rank": r["rank"], "id": r["id"], "percentage": r["percentage"],
        "me": r["username"] == me,
    } for r in full]
    return jsonify({"leaderboard": board, "works": full[0]["of"] if full else 0})


@app.route("/api/my/activities")
@auth_required
def route_my_activities():
    sid, info = _get_student_info()
    if not info:
        return jsonify({"error": "Student not found in roster"}), 404
    linux_user = info["user"]
    acts = list(ACTIVITY_SPECS.keys())
    grades = []
    for act in acts:
        try:
            g = grade_student_activity(linux_user, act)
            g["id"] = sid or ""
            g["name"] = info["name"]
            grades.append(g)
        except (PermissionError, OSError):
            grades.append({
                "username": linux_user, "id": sid or "",
                "name": info["name"], "activity": act, "score": 0,
                "finalScore": 0,
                "total": ACTIVITY_SPECS[act]["total_points"],
                "percentage": 0, "finalPercentage": 0,
                "found": False, "activityPath": None,
                "items": [],
                "feedback": ["Cannot access activity directory."],
            })
    marks = _load_marks()
    for g in grades:
        entry = marks.get(g.get("activity"), {}).get(linux_user)
        g["mark"] = _mark_view(g["activity"], entry) if entry and entry.get("published") else None
    return jsonify({"grades": grades, "activities": acts})


@app.route("/api/my/activity-tree")
@auth_required
def route_my_activity_tree():
    sid, info = _get_student_info()
    if not info:
        return jsonify({"error": "Student not found in roster"}), 404
    activity = request.args.get("activity")
    if not activity:
        return jsonify({"error": "activity param required"}), 400
    tree = get_student_activity_tree(info["user"], activity)
    if tree is None:
        return jsonify({"error": "Activity directory not found"}), 404
    return jsonify(tree)


# ── Exam room (see server/examroom/README.md) ─────────────────
# The paper, the terminal ticket and the progress for students; the board and the replay for the instructor.
# The exam config and state are written by `sudo examctl`; this service only reads them.

_EXAM_CACHE = {"board": None, "ts": 0.0}


def _has_account(user):
    """`examctl open` leaves out roster names that have no account on the server, so the preview does the same."""
    import pwd
    try:
        pwd.getpwnam(user)
        return True
    except KeyError:
        return False


def _exam_modules():
    """The exam modules: the installed copy in /opt/itc-os-exam first (it has the paper, which is not in git), else
    the repository's server/examroom."""
    import sys
    for folder in (os.environ.get("ITC_EXAM_OPT", "/opt/itc-os-exam"), str(_REPO_ROOT / "server" / "examroom")):
        if os.path.exists(os.path.join(folder, "midterm.py")):
            break
    if folder not in sys.path:
        sys.path.insert(0, folder)
    try:
        import common as exam_common
        import midterm as exam_midterm
        # before the exam has drawn, the preview and "view as student" show the draw `examctl open` will write: the balanced
        # deal over this roster
        exam_midterm.set_roster_source(lambda: [i["user"] for i in STUDENTS.values() if _has_account(i["user"])])
        return exam_common, exam_midterm
    except Exception as exc:  # oslab or the exam files missing
        print("[exam] modules not loaded:", exc, flush=True)
        return None, None


def _exam_parts(cfg, midterm):
    return [p for p in cfg.get("parts", []) if p in midterm.PART_TITLES]


def _exam_folder(cfg, username):
    return Path(os.path.expanduser("~" + username)) / cfg.get("folder", "midterm")


def _exam_seb(cfg, common):
    public = (cfg.get("seb") or {}).get("public_api", "").rstrip("/")
    url = (public + request.full_path.rstrip("?")) if public else request.url
    return common.seb_ok(cfg, url, request.headers.get("X-SafeExamBrowser-ConfigKeyHash", ""))


def _exam_checks(cfg, midterm, username, parts):
    try:
        return midterm.checks(_exam_folder(cfg, username), username, parts)
    except (PermissionError, OSError, midterm.eb.BankError):
        return None


def _exam_student_parts(cfg, midterm, user, parts):
    """The parts this student sits: a mock may give each student k of them (`parts_per_student`); else all of `parts`.
    An older installed midterm.py without student_parts(): all of them."""
    fn = getattr(midterm, "student_parts", None)
    if not fn or not user:
        return parts
    mine = fn(user, cfg)
    return [p for p in parts if p in mine]


def _exam_total(cfg, midterm, parts):
    """Marks of one student's paper: part marks x the number of parts a student sits."""
    try:
        k = int(cfg.get("parts_per_student") or 0)
    except (TypeError, ValueError):
        k = 0
    n = min(k, len(parts)) if k > 0 else len(parts)
    return _exam_part_marks(cfg, midterm) * n


def _exam_part_marks(cfg, midterm):
    """Marks of one part: 10, or 8 when the paper has no written questions (an older installed midterm.py: 10)."""
    fn = getattr(midterm, "part_marks", None)
    return fn(cfg) if fn else 10


def _mock_result(common, cfg, midterm, username, parts):
    """A mock test's result for the student, once it has ended: every task right or not, with the points, read from the
    snapshot taken at close (the live folder before that). None when the folder or the draw cannot be read."""
    try:
        folder, _src = _exam_snapshot(common, cfg, username)
        res = midterm.checks(folder, username, parts)
        pap = midterm.paper(username, parts, cfg["folder"])
    except (PermissionError, OSError, midterm.eb.BankError):
        return None
    out, points, of = [], 0, 0
    for part in pap["parts"]:
        texts = {t["id"]: t["text"] for t in part["tasks"]}
        tasks = [{"id": i["id"], "ok": bool(i["ok"]), "marks": i["marks"], "text": texts.get(i["id"], ""),
                  "why": "" if i["ok"] else (i.get("note") or ("not done" if not i.get("present") else "")),
                  "want": "" if i["ok"] else i.get("want", "")}
                 for i in res.get(part["id"], []) if i["ok"] is not None]
        got = sum(t["marks"] for t in tasks if t["ok"])
        total = sum(t["marks"] for t in tasks)
        points, of = points + got, of + total
        out.append({"id": part["id"], "title": part["title"], "lab": part["lab"], "points": got, "of": total, "tasks": tasks})
    return {"points": points, "of": of, "parts": out, "final": common.load_state(cfg)["phase"] == "closed"}


@app.route("/api/exam/state")
@auth_required
def route_exam_state():
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"exam": None})
    session = request._session  # type: ignore
    is_admin = session["role"] == "admin"
    username = session["username"]
    preview = request.args.get("user", "") if is_admin else ""
    target = preview or username
    state = common.load_state(cfg)
    parts = _exam_student_parts(cfg, midterm, target, _exam_parts(cfg, midterm))
    sid = _USER_TO_SID.get(target)
    participant = bool(sid)
    finished = bool(participant and common.current_lock(target, cfg, state).get("finished"))
    seb = _exam_seb(cfg, common)
    pm = _exam_part_marks(cfg, midterm)
    out = {
        "exam": {"id": cfg["id"], "title": cfg["title"], "duration_min": cfg["duration_min"],
                 "parts": [{"id": p, "title": midterm.PART_TITLES[p][0], "lab": midterm.PART_TITLES[p][1], "marks": pm}
                           for p in parts],
                 "total": pm * len(parts), "rain": bool(cfg.get("rain")), "mock": bool(cfg.get("mock")),
                 "large_paste_chars": cfg["flags"]["large_paste_chars"], "folder": cfg["folder"],
                 "lock_on": cfg["lock"]["on"], "lock_mode": cfg["lock"]["mode"], "paste": cfg["flags"].get("paste", "allow")},
        "phase": state["phase"], "start": state["start"], "end": state["end"], "now": common.iso(time.time()),
        "me": {"user": target, "id": sid or "", "name": STUDENTS.get(sid, {}).get("name", "") if sid else "",
               "admin": is_admin, "participant": participant},
        "seb_ok": seb, "seb_required": bool(cfg["seb"].get("required")), "finished": finished,
    }
    show = (state["phase"] in ("open", "ended") and participant and seb) or (preview and participant)
    if show:
        try:
            out["paper"] = midterm.paper(target, parts, cfg["folder"])
        except midterm.eb.BankError as e:
            print("[exam] paper of %s: %s" % (target, e), flush=True)
            out["paper"] = None
            out["paper_error"] = "Your paper is not available. Tell the invigilator."
        result = _exam_checks(cfg, midterm, target, parts)
        if result is None:
            out["progress"] = None
        elif preview:
            out["checks"] = result
            out["progress"] = midterm.progress(result)
        else:
            out["progress"] = {p: {"present": v["present"], "of": v["of"]} for p, v in midterm.progress(result).items()}
        if state["phase"] == "open" and not preview:
            out["gateway_url"] = cfg.get("gateway_url", "")
    # A mock test shows each student their result as soon as it ends (the midterm never does).
    if cfg.get("mock") and participant and (seb or preview) and (state["phase"] in ("ended", "closed") or finished):
        out["result"] = _mock_result(common, cfg, midterm, target, parts)
    return jsonify(out)


@app.route("/api/exam/ticket", methods=["POST"])
@auth_required
def route_exam_ticket():
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    username = request._session["username"]  # type: ignore
    if username not in _USER_TO_SID:
        return jsonify({"error": "This account is not on the exam roster."}), 403
    state = common.load_state(cfg)
    if state["phase"] != "open":
        return jsonify({"error": "The exam is not open."}), 409
    if common.current_lock(username, cfg, state).get("finished"):
        return jsonify({"error": "You have finished this exam."}), 409
    if not _exam_seb(cfg, common):
        return jsonify({"error": "Open the exam in Safe Exam Browser."}), 403
    try:
        ticket = common.make_ticket(username, cfg["id"])
    except (OSError, ValueError) as exc:
        print("[exam] ticket:", exc, flush=True)
        return jsonify({"error": "The exam server is not ready (ticket key)."}), 503
    return jsonify({"ticket": ticket, "url": cfg.get("gateway_url", ""), "ttl": common.TICKET_TTL})


@app.route("/api/exam/finish", methods=["POST"])
@auth_required
def route_exam_finish():
    """The student's "I'm finished": the gateway closes their terminal and refuses a new one in this opening. Their files
    stay in the exam folder and are collected at the close, like everyone's."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    username = request._session["username"]  # type: ignore
    if username not in _USER_TO_SID:
        return jsonify({"error": "This account is not on the exam roster."}), 403
    if common.load_state(cfg)["phase"] != "open":
        return jsonify({"error": "The exam is not open."}), 409
    try:
        common.request_control(username, "finish", username)
    except (OSError, ValueError):
        return jsonify({"error": "The exam server is not ready (control folder)."}), 500
    _EXAM_CACHE["board"] = None
    return jsonify({"ok": True})


@app.route("/api/admin/exam/unfinish", methods=["POST"])
@admin_required
def route_admin_exam_unfinish():
    """The instructor lets a student who pressed "I'm finished" by mistake continue."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user = str((request.get_json(silent=True) or {}).get("user", ""))
    if not common.USER_RE.match(user) or user not in _USER_TO_SID:
        return jsonify({"error": "Unknown student."}), 404
    try:
        common.request_control(user, "unfinish", request._session["username"])  # type: ignore
    except (OSError, ValueError):
        return jsonify({"error": "The control folder is missing; run examctl install again."}), 500
    _EXAM_CACHE["board"] = None
    return jsonify({"ok": True})


def _exam_board(common, midterm, cfg):
    state = common.load_state(cfg)
    parts = _exam_parts(cfg, midterm)
    rows = []
    for sid, info in sorted(STUDENTS.items()):
        user = info["user"]
        status = common.read_json(common.room_dir(user, "exam", cfg["id"]) / "status.json", {}) or {}
        events = common.read_events(user, cfg["id"])
        summary = common.summarize(events, status, cfg, state)
        result = _exam_checks(cfg, midterm, user, parts)
        prog = midterm.progress(result) if result is not None else None
        now = time.time()
        over = state["phase"] in ("ended", "closed")
        fin_at = common.current_lock(user, cfg, state).get("finished")
        if fin_at:
            conn, conn_s = "finished", 0   # the student pressed "I'm finished"
        elif over and status.get("last_seen"):
            conn, conn_s = "finished", 0   # the time is up or the exam is closed: the session is over for everyone
        elif status.get("connected") and now - float(status.get("last_seen", 0)) < 20:
            conn, conn_s = "connected", 0
        elif status.get("last_seen"):
            conn_s = now - float(status["last_seen"])
            conn = "reconnecting" if conn_s < 60 else "offline"  # a gateway that stopped leaves connected=true behind
        else:
            conn, conn_s = "never", 0
        lock = common.current_lock(user, cfg, state)
        wait = lock.get("mode") == "wait"
        lock_s = common.lock_seconds(lock)
        if over:
            # a lock still on at the end is shown as over, and its time stops at the end of the exam
            if lock.get("locked") and lock.get("since"):
                try:
                    stop = common.parse_iso(state.get("closed_at") or state.get("end"))
                except (TypeError, ValueError):
                    stop = now
                lock_s = float(lock.get("total_s") or 0) + max(0.0, min(stop, now) - float(lock["since"]))
            lock = dict(lock, locked=False)
        try:
            code = common.unlock_code(user, cfg["id"], lock["n"]) if lock["locked"] and not wait else ""
        except (OSError, ValueError):
            code = ""
        summary.update(locked=bool(lock["locked"]), lock_why=lock["why"] if lock["locked"] else "", lock_n=int(lock["n"]),
                       lock_s=round(lock_s), unlock_code=code,
                       lock_mode="wait" if wait else "code", lock_left=common.lock_left(lock))
        rows.append({"id": sid, "name": info["name"], "user": user, "connection": conn,
                     "connection_s": round(conn_s), "connects": status.get("connects", 0),
                     "last_cmd": status.get("last_cmd", ""), "truncated": bool(status.get("truncated")),
                     "finished_at": fin_at,
                     "progress": prog, "points": sum(p["points"] for p in prog.values()) if prog else None,
                     **summary})
    order = {"high": 0, "review": 1, "": 2}
    rows.sort(key=lambda r: (not r["locked"], order.get(r["flag"], 2), r["id"]))  # locked students waiting for a code first
    end_ts = None
    if state.get("end"):
        try:
            end_ts = common.parse_iso(state["end"])
        except ValueError:
            pass
    return {"exam": {"id": cfg["id"], "title": cfg["title"], "parts": parts, "total": _exam_total(cfg, midterm, parts),
                     "mock": bool(cfg.get("mock")),
                     "large_paste_chars": cfg["flags"]["large_paste_chars"], "lock_on": cfg["lock"]["on"],
                     "lock_mode": cfg["lock"]["mode"], "profile": cfg["profile"]},
            "phase": state["phase"], "start": state["start"], "end": state["end"], "now": common.iso(time.time()),
            "left_s": max(0, round(end_ts - time.time())) if end_ts else None,
            "connected": sum(1 for r in rows if r["connection"] == "connected"),
            "students": len(rows), "high": sum(1 for r in rows if r["flag"] == "high"),
            "review": sum(1 for r in rows if r["flag"] == "review"),
            "locked": sum(1 for r in rows if r["locked"]),
            "rows": rows}


@app.route("/api/admin/exam/board")
@admin_required
def route_admin_exam_board():
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"exam": None, "rows": []})
    if _EXAM_CACHE["board"] is None or time.time() - _EXAM_CACHE["ts"] > 3:
        _EXAM_CACHE["board"] = _exam_board(common, midterm, cfg)
        _EXAM_CACHE["ts"] = time.time()
    return jsonify(_EXAM_CACHE["board"])


def _exam_target_user(common):
    user = request.args.get("user", "")
    if not common.USER_RE.match(user) or user not in _USER_TO_SID:
        return None
    return user


_EXAM_TREE_MAX = 3000   # entries listed in one view; an exam folder holds a few dozen
_EXAM_TREE_DEPTH = 8


def _exam_tree(root):
    """A student's exam folder as a tree, nothing followed: a symbolic link is listed with what it stores, hidden files are
    listed (the paper's decoys are hidden files), and each entry has its inode and link count, so hard links show.
    Returns (tree, cut short?)."""
    import stat as stat_
    seen = [0]

    def walk(path, rel, depth):
        try:
            with os.scandir(path) as it:
                entries = sorted(it, key=lambda e: (not e.is_dir(follow_symlinks=False), e.name.lower()))
        except OSError:
            return []
        out = []
        for e in entries:
            if seen[0] >= _EXAM_TREE_MAX:
                break
            seen[0] += 1
            try:
                s = e.stat(follow_symlinks=False)
            except OSError:
                continue
            r = rel + "/" + e.name if rel else e.name
            node = {"name": e.name, "path": r, "inode": s.st_ino, "links": s.st_nlink, "size": s.st_size,
                    "mtime": int(s.st_mtime), "mode": stat_.filemode(s.st_mode)}
            if stat_.S_ISLNK(s.st_mode):
                try:
                    node["target"] = os.readlink(e.path)
                except OSError:
                    node["target"] = "?"
                node.update(type="link", broken=not os.path.exists(e.path))
            elif stat_.S_ISDIR(s.st_mode):
                node.update(type="dir", children=walk(e.path, r, depth + 1) if depth < _EXAM_TREE_DEPTH else [])
            else:
                node["type"] = "file" if stat_.S_ISREG(s.st_mode) else "other"
            out.append(node)
        return out
    tree = walk(str(root), "", 0)
    return tree, seen[0] >= _EXAM_TREE_MAX


def _exam_files_root(common, cfg, user, source):
    """(root, base, label, has a snapshot) for the board's Files view: by default the copy report.csv marks (the latest
    snapshot, else the live folder); source=live the live folder. The view never leaves `base`: the student's home for
    the live folder, the student's collect folder for a snapshot."""
    live = _exam_folder(cfg, user)
    snap, label = _exam_snapshot(common, cfg, user)
    has_snap = snap != live
    if has_snap and source != "live":
        return snap, common.var_dir() / cfg["id"] / "collect" / user, label, True
    return live, Path(os.path.expanduser("~" + user)), "live folder", has_snap


def _inside(base, path):
    """The real path of `path` when it exists and stays inside `base` (links followed), else None."""
    try:
        b, p = Path(base).resolve(strict=True), Path(path).resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    return p if (p == b or b in p.parents) else None


def _exam_task_paths(cfg, midterm, user, parts, known):
    """For each task, the paths of the exam folder its text names in `code`, so the board opens them from the checks.
    A bare file name the folder has elsewhere in the part (a file that was moved) is matched by its name."""
    import re as re_
    try:
        pap = midterm.paper(user, parts, cfg["folder"])
    except (OSError, midterm.eb.BankError):
        return {}
    folders = {p.id: p.folder for p in midterm.PARTS}
    out = {}
    for part in pap.get("parts", []):
        pre = folders.get(part["id"], part["id"].lower())
        for t in part.get("tasks", []):
            found = []
            for tok in re_.findall(r"`([^`]+)`", t.get("text", "")):
                tok = tok.strip().rstrip("/")
                hits = [c for c in (tok, pre + "/" + tok) if c in known]
                if not hits and "." in tok and "/" not in tok:
                    hits = [k for k in known if k.startswith(pre + "/") and k.rsplit("/", 1)[-1] == tok]
                found += [h for h in hits if h not in found]
            out[t["id"]] = found
    return out


def _exam_files_reply(common, midterm, cfg, user):
    """The Files view of one student's exam folder (the board's, and a student's own after a mock): the tree, or one file
    with ?path=, from the marked copy (or ?source=live, the live folder). Read-only, and never outside that folder: a link
    that points out of it is listed with its target but not opened."""
    root, base, label, has_snap = _exam_files_root(common, cfg, user, request.args.get("source", ""))
    root_real = _inside(base, root)
    if root_real is None or not root_real.is_dir():
        return jsonify({"error": "There is no exam folder for %s (yet)." % user, "source": label, "snapshot": has_snap}), 404
    rel = request.args.get("path", "")
    if rel:
        if rel.startswith(("/", "\\")) or ".." in Path(rel).parts:
            return jsonify({"error": "Not a path inside the exam folder."}), 400
        real = _inside(root_real, root_real / rel)
        if real is None:
            return jsonify({"error": "Not there, or it points outside the exam folder."}), 404
        if not real.is_file():
            return jsonify({"error": "Not a regular file."}), 400
        data, problem = _file_payload(real, rel)
        if problem:
            return jsonify({"error": problem}), 404
        data["source"] = label
        if (root_real / rel).is_symlink():
            data["via"] = os.readlink(str(root_real / rel))
        return jsonify(data)
    tree, cut_short = _exam_tree(root_real)
    known = {}

    def index(nodes):
        for n in nodes:
            known[n["path"]] = n["type"]
            index(n.get("children", []))
    index(tree)
    parts = _exam_student_parts(cfg, midterm, user, _exam_parts(cfg, midterm))
    return jsonify({"user": user, "source": label, "snapshot": has_snap, "root": cfg.get("folder", "midterm"),
                    "tree": tree, "truncated": cut_short, "tasks": _exam_task_paths(cfg, midterm, user, parts, known)})


def _exam_casts(common, user, exam_id):
    """The terminal recordings of one student in one exam session, oldest first."""
    casts = []
    try:
        for p in sorted(common.session_dir(user, exam_id).iterdir()):
            if common.CAST_RE.match(p.name):
                casts.append({"name": p.name, "size": p.stat().st_size, "start": int(p.name.split(".")[0].split("-")[0])})
    except OSError:
        pass
    return casts


def _exam_cast_reply(common, user, name, exam_id):
    """One recording of one student in one exam session, as asciicast text (up to 25 MB)."""
    if not common.CAST_RE.match(name):
        return jsonify({"error": "Unknown recording."}), 404
    try:
        with open(common.session_dir(user, exam_id) / name, "rb") as f:
            data = f.read(25 * 1024 * 1024)
    except OSError:
        return jsonify({"error": "Unknown recording."}), 404
    return app.response_class(data, mimetype="application/x-asciicast")


def _exam_session_arg(common, cfg, user):
    """The exam session a request asks for: ?session=<exam id>, one of the student's sessions, or the configured exam.
    Returns the exam id, or None when the request names a session the student does not have."""
    sid = request.args.get("session", "") or cfg["id"]
    if sid == cfg["id"]:
        return sid
    if not common.EXAM_ID_RE.match(sid) or sid == "practice":
        return None
    return sid if any(x["id"] == sid for x in common.user_sessions(user)) else None


def _exam_past_review(common, cfg, user):
    """(exam id, refusal) for a student's own review of a PAST mock session (its recording, read-only): only a mock,
    only once that mock was closed, and only while the configured exam is closed too: never before an exam opens, while
    it runs or before it is collected, so a mock's commands cannot be replayed just before or during the next exam."""
    sid = _exam_session_arg(common, cfg, user)
    if sid is None:
        return None, (jsonify({"error": "There is no such session."}), 404)
    meta = common.exam_meta(sid)
    if not meta["mock"]:
        return None, (jsonify({"error": "Only a mock can be reviewed."}), 404)
    if common.load_state(cfg)["phase"] != "closed":
        return None, (jsonify({"error": "Past sessions can be reviewed once the current exam is closed."}), 403)
    if meta["phase"] != "closed":
        return None, (jsonify({"error": "This mock is not closed yet."}), 403)
    return sid, None


def _exam_review_user(common, cfg):
    """(user, refusal) for a student's own review of a mock: their files and their terminal recording, read-only. Only for
    a mock, only the logged-in student's own work, and only once the mock is over for them (ended, closed, or they pressed
    "I'm finished"), the same rule as the result. The midterm never shows it."""
    user = request._session["username"]  # type: ignore
    if not cfg.get("mock") or user not in _USER_TO_SID:
        return None, (jsonify({"error": "There is nothing to review."}), 404)
    if not _exam_seb(cfg, common):
        return None, (jsonify({"error": "Open this page in Safe Exam Browser."}), 403)
    state = common.load_state(cfg)
    if state["phase"] not in ("ended", "closed") and not common.current_lock(user, cfg, state).get("finished"):
        return None, (jsonify({"error": "Your files and your recording are shown once the mock is over for you."}), 403)
    return user, None


@app.route("/api/admin/exam/files")
@admin_required
def route_admin_exam_files():
    """The instructor's view of one student's exam folder (see _exam_files_reply)."""
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user = _exam_target_user(common)
    if not user:
        return jsonify({"error": "Unknown student."}), 404
    return _exam_files_reply(common, midterm, cfg, user)


@app.route("/api/exam/my/files")
@auth_required
def route_exam_my_files():
    """A student's own exam folder after a mock (see _exam_review_user)."""
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user, refused = _exam_review_user(common, cfg)
    if refused:
        return refused
    return _exam_files_reply(common, midterm, cfg, user)


@app.route("/api/exam/my/record")
@auth_required
def route_exam_my_record():
    """The list of a student's own terminal recordings after a mock."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user = request._session["username"]  # type: ignore
    if request.args.get("session", "") not in ("", cfg["id"]) and user in _USER_TO_SID:
        sid, refused = _exam_past_review(common, cfg, user)
        if refused:
            return refused
        return jsonify({"casts": _exam_casts(common, user, sid), "session": common.exam_meta(sid)})
    user, refused = _exam_review_user(common, cfg)
    if refused:
        return refused
    return jsonify({"casts": _exam_casts(common, user, cfg["id"])})


@app.route("/api/exam/my/cast")
@auth_required
def route_exam_my_cast():
    """One of a student's own terminal recordings after a mock."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user = request._session["username"]  # type: ignore
    if request.args.get("session", "") not in ("", cfg["id"]) and user in _USER_TO_SID:
        sid, refused = _exam_past_review(common, cfg, user)
        if refused:
            return refused
        return _exam_cast_reply(common, user, request.args.get("name", ""), sid)
    user, refused = _exam_review_user(common, cfg)
    if refused:
        return refused
    return _exam_cast_reply(common, user, request.args.get("name", ""), cfg["id"])


@app.route("/api/exam/my/sessions")
@auth_required
def route_exam_my_sessions():
    """A student's own exam sessions, newest first, each named (title, MOCK) and dated. A past mock can be reviewed
    (its recording) once it is closed, and only while the configured exam is closed too (see _exam_past_review)."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    user = request._session["username"]  # type: ignore
    if not cfg or user not in _USER_TO_SID:
        return jsonify({"sessions": []})
    phase = common.load_state(cfg)["phase"]
    running = phase in ("open", "ended")
    out = []
    for x in common.user_sessions(user):
        cur = x["id"] == cfg["id"]
        out.append({"id": x["id"], "title": x["title"], "mock": x["mock"], "phase": x["phase"], "start": x["start"],
                    "end": x["end"], "first": x["first"], "casts": x["casts"], "current": cur,
                    "review": bool(not cur and x["mock"] and x["phase"] == "closed" and phase == "closed" and x["casts"])})
    return jsonify({"sessions": out, "running": running, "phase": phase})


@app.route("/api/admin/exam/replay")
@admin_required
def route_admin_exam_replay():
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    user = _exam_target_user(common)
    if not user:
        return jsonify({"error": "Unknown student."}), 404
    exam_id = _exam_session_arg(common, cfg, user)
    if exam_id is None:
        return jsonify({"error": "This student has no such session."}), 404
    current = exam_id == cfg["id"]
    folder = common.room_dir(user, "exam", exam_id)
    casts = _exam_casts(common, user, exam_id)
    sid = _USER_TO_SID[user]
    state = common.load_state(cfg) if current else common.load_state({"id": exam_id})
    status = common.read_json(folder / "status.json", {}) or {}
    events = common.read_events(user, exam_id)
    sessions = common.user_sessions(user)
    if not any(x["id"] == cfg["id"] for x in sessions):   # the configured exam is always offered, even before any session
        sessions.insert(0, dict(common.exam_meta(cfg["id"]), casts=0, first=None, last=None, events=0))
    for x in sessions:
        x["current"] = x["id"] == cfg["id"]
    return jsonify({"user": user, "id": sid, "name": STUDENTS[sid]["name"], "casts": casts, "events": events,
                    "status": status, "summary": common.summarize(events, status, cfg, state),
                    "start": state["start"], "end": state["end"],
                    "session": dict(common.exam_meta(exam_id), current=current), "sessions": sessions,
                    "checks": _exam_checks(cfg, midterm, user, _exam_parts(cfg, midterm)) if current else None})


@app.route("/api/admin/exam/cast")
@admin_required
def route_admin_exam_cast():
    common, _midterm = _exam_modules()
    if not common:
        return jsonify({"error": "No exam is set up."}), 404
    user = _exam_target_user(common)
    if not user:
        return jsonify({"error": "Unknown recording."}), 404
    cfg = common.load_config()
    exam_id = _exam_session_arg(common, cfg, user) if cfg else None
    if not exam_id:
        return jsonify({"error": "Unknown recording."}), 404
    return _exam_cast_reply(common, user, request.args.get("name", ""), exam_id)


# ── Exam control panel (instructor board tabs) ────────────────
# Settings and open / extend / close / harden go to the root helper as queued requests (only when the server was
# installed with `examctl install --web-control`); unlocking a student goes to the gateway. See common.py.

def _exam_gateway_ok():
    import urllib.request
    url = os.environ.get("ITC_EXAM_GW_HEALTH", "http://127.0.0.1:5010/term/health")
    try:
        with urllib.request.urlopen(url, timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


@app.route("/api/admin/exam/control")
@admin_required
def route_admin_exam_control():
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"exam": None})
    state = common.load_state(cfg)
    agent = common.agent_config()
    harden = common.read_json(common.var_dir() / "harden.json", None)
    locked = []
    for sid, info in sorted(STUDENTS.items()):
        lk = common.current_lock(info["user"], cfg, state)
        if lk["locked"]:
            locked.append(info["user"])
    return jsonify({
        "exam": {"id": cfg["id"], "title": cfg["title"], "duration_min": cfg["duration_min"], "folder": cfg["folder"],
                 "parts": cfg["parts"]},
        "state": state, "running": common.exam_running(state), "now": common.iso(time.time()),
        "settings": common.settings_view(cfg), "presets": common.PRESETS,
        "fixed_while_open": sorted(k for k, v in common.SETTINGS.items() if not v[2]),
        "seb_keys": bool((cfg.get("seb") or {}).get("config_keys")),
        "web_control": bool(agent), "preview": bool(agent and agent.get("dev")),
        "harden": harden if isinstance(harden, dict) else None,
        "gateway_ok": _exam_gateway_ok(),
        "students": len(STUDENTS), "locked": locked,
        "history": common.request_history(25),
    })


@app.route("/api/admin/exam/request", methods=["POST", "GET"])
@admin_required
def route_admin_exam_request():
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    if request.method == "GET":
        st = common.request_status(request.args.get("id", ""))
        return (jsonify(st), 200) if st else (jsonify({"error": "Unknown request."}), 404)
    if not common.agent_config():
        return jsonify({"error": "Web control is off on this server. Use examctl, or install with --web-control."}), 409
    body = request.get_json(silent=True) or {}
    if not isinstance(body, dict):
        return jsonify({"error": "Bad request."}), 400
    try:
        params = common.clean_request(body.get("action"), body.get("params"), common.exam_running(common.load_state(cfg)))
        _exam_check_bank_request(common, midterm, cfg, body["action"], params)
        rid = common.submit_request(body["action"], params, request._session["username"])  # type: ignore
    except (ValueError, midterm.eb.BankError) as e:
        return jsonify({"error": str(e)}), 400
    except OSError:
        return jsonify({"error": "The request folder is missing; reinstall with --web-control."}), 500
    return jsonify({"id": rid})


@app.route("/api/admin/exam/unlock", methods=["POST"])
@admin_required
def route_admin_exam_unlock():
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    body = request.get_json(silent=True) or {}
    if body.get("all") is True:
        users = [info["user"] for info in STUDENTS.values()]
    else:
        user = str(body.get("user", ""))
        if not common.USER_RE.match(user) or user not in _USER_TO_SID:
            return jsonify({"error": "Unknown student."}), 404
        users = [user]
    state = common.load_state(cfg)
    users = [u for u in users if common.current_lock(u, cfg, state)["locked"]]
    try:
        for u in users:
            common.request_unlock(u, request._session["username"])  # type: ignore
    except OSError:
        return jsonify({"error": "The control folder is missing; run examctl install again."}), 500
    _EXAM_CACHE["board"] = None
    return jsonify({"sent": len(users)})


def _exam_check_bank_request(common, midterm, cfg, action, params):
    """The checks the API can make before it queues a request that touches the scenario bank (the root helper makes them again)."""
    state = common.load_state(cfg)
    if action == "settings" and any(k.startswith("bank.") for k in params["changes"]):
        if midterm.drawn():
            raise ValueError("The scenarios are already drawn: discard the draw first (only possible before the exam was opened).")
        midterm.check_bank_settings(params["changes"], [i["user"] for i in STUDENTS.values()], cfg)
    elif action == "correct":
        midterm.check_correction(params["scenario"], params["slot"])
    elif action in ("draw", "undraw"):
        st = common.read_json(common.state_path(cfg), {}) or {}
        if st.get("phase", "sealed") != "sealed" or st.get("start") or state["phase"] != "sealed":
            raise ValueError("The exam has been opened: its draw is final.")
        if action == "draw" and midterm.drawn():
            raise ValueError("Already drawn: discard the draw first to draw again.")
        if action == "undraw" and not midterm.drawn():
            raise ValueError("Nothing is drawn.")
        midterm.bank()


def _exam_snapshot(common, cfg, user):
    """(folder, source label) of what a student's marks are read from: the latest snapshot, else the live folder."""
    base = common.var_dir() / cfg["id"] / "collect"
    try:
        snaps = sorted((base / user).iterdir()) if (base / user).is_dir() else []
    except OSError:
        snaps = []
    return (snaps[-1], "snapshot " + snaps[-1].name) if snaps else (_exam_folder(cfg, user), "live folder")


@app.route("/api/admin/exam/report.csv")
@admin_required
def route_admin_exam_report():
    """Automatic points per task, from each student's latest snapshot, or the live folder when there is none. One column per
    part says which scenario the student drew; a regrade (corrections) is applied and the raw points are kept."""
    import csv
    import io
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    parts = _exam_parts(cfg, midterm)
    out = io.StringIO()
    w = csv.writer(out)
    try:
        w.writerow(midterm.report_header(parts))
        fixes = midterm.corrections()
        for sid, info in sorted(STUDENTS.items()):
            folder, source = _exam_snapshot(common, cfg, info["user"])
            w.writerow(midterm.report_row(sid, info["name"], info["user"], source, parts, folder, fixes))
    except midterm.eb.BankError as e:
        return jsonify({"error": str(e)}), 500
    resp = app.response_class(out.getvalue(), mimetype="text/csv")
    resp.headers["Content-Disposition"] = 'attachment; filename="%s-auto.csv"' % cfg["id"]
    return resp


@app.route("/api/admin/exam/draw")
@admin_required
def route_admin_exam_draw():
    """The Paper tab: the bank's status, the settings, and every student's drawn scenarios (the recorded draw, or what the draw
    will give). Read-only, needs no web control, and a bad bank or draw is reported as data."""
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"exam": None})
    state = common.load_state(cfg)
    st = common.read_json(common.state_path(cfg), {}) or {}
    view = midterm.bank_view(cfg)
    out = {"exam": {"id": cfg["id"], "phase": state["phase"], "drawn": midterm.drawn(),
                    "never_opened": st.get("phase", "sealed") == "sealed" and not st.get("start"),
                    "parts": _exam_parts(cfg, midterm)},
           "bank": view, "students": [], "counts": {}, "changed": 0, "web_control": bool(common.agent_config())}
    if not view["ok"]:
        return jsonify(out)
    bank = midterm.bank()
    for sid, info in sorted(STUDENTS.items()):
        user = info["user"]
        row = {"id": sid, "name": info["name"], "user": user, "scenarios": {}, "recorded": False, "error": ""}
        if not _has_account(user):   # `examctl open` leaves these out, so they are not part of the draw either
            row["error"] = "no account on this server: left out of the exam"
            out["students"].append(row)
            continue
        try:
            d = midterm.draw(user)
            row["scenarios"] = d["scenarios"]
            row["recorded"] = midterm.eb.draw_path(cfg["id"], user).exists()
            if row["recorded"] and midterm.eb.bank_changed(d, bank):
                out["changed"] += 1
            for part, scen in d["scenarios"].items():
                out["counts"].setdefault(part, {})
                out["counts"][part][scen] = out["counts"][part].get(scen, 0) + 1
        except midterm.eb.BankError as e:
            row["error"] = str(e)[:160]
        out["students"].append(row)
    return jsonify(out)


@app.route("/api/admin/exam/results")
@admin_required
def route_admin_exam_results():
    """The Results tab's per-scenario numbers: how many students drew each scenario and how they did on each slot, and the
    corrections in force. From the latest snapshots, or the live folders before the exam is closed."""
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"exam": None})
    parts = _exam_parts(cfg, midterm)
    entries, problems = [], 0
    try:
        for sid, info in sorted(STUDENTS.items()):
            try:
                folder, _src = _exam_snapshot(common, cfg, info["user"])
                scen = midterm.draw(info["user"])["scenarios"]
                entries.append((scen, midterm.checks(folder, info["user"], parts)))
            except (PermissionError, OSError, midterm.eb.BankError):
                problems += 1
        bank = midterm.bank()
    except midterm.eb.BankError as e:
        return jsonify({"exam": {"id": cfg["id"]}, "error": str(e)})
    off_fn = getattr(midterm, "mock_off", None)   # the mock rule: a midterm does not list the mock scenarios, and the reverse
    off = off_fn(bank, cfg) if off_fn else set()
    return jsonify({"exam": {"id": cfg["id"], "phase": common.load_state(cfg)["phase"], "parts": parts},
                    "stats": midterm.scenario_stats(entries, parts), "problems": problems,
                    "slots": {p.id: p.slot_ids() for p in midterm.PARTS if p.id in parts},
                    "scenarios": {part: [sc.id for sc in bank.scenarios[part] if sc.id not in off] for part in parts},
                    "scenario_tags": {sc.id: list(sc.tags) for part in parts for sc in bank.scenarios[part] if sc.id not in off},
                    "corrections": midterm.corrections()})



# ── Releasing an exam's results to the students ─────────────────────────────────────────────────────
# A mock shows its result by itself; a real exam shows nothing until the instructor releases it on the board's Results
# tab. A release is a frozen copy of the marks, so it stays the same when the next exam is set up.
_EXAM_RELEASES_FILE = Path(__file__).resolve().parent / "exam-releases.json"
_exam_releases_lock = threading.Lock()


def _load_exam_releases():
    """Never hides a damaged file: writing over it would lose the other exams' releases."""
    if not _EXAM_RELEASES_FILE.exists():
        return {}
    with open(_EXAM_RELEASES_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def _save_exam_releases(data):
    """Must be called with _exam_releases_lock held."""
    tmp = _EXAM_RELEASES_FILE.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)   # marks: private to the service account
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, _EXAM_RELEASES_FILE)


def _exam_student_result(common, cfg, midterm, user, parts, fixes, kernel):
    """One student's marks with the corrections applied, from the snapshot taken at close (never the live folder, which the
    student can still change). `kernel` is the release the answers are checked against (one task asks for it)."""
    if not any(s["id"] == cfg["id"] and (s["casts"] or s["events"]) for s in common.user_sessions(user)):
        return {"state": "absent"}
    try:
        folder, source = _exam_snapshot(common, cfg, user)
        if not source.startswith("snapshot"):
            return {"state": "problem", "error": "no files were collected"}
        res = midterm.checks(folder, user, parts, kernel=kernel)
        scen = midterm.draw(user)["scenarios"]
        total = midterm.graded(res, scen, parts, fixes)
        pap = midterm.paper(user, _exam_student_parts(cfg, midterm, user, parts), cfg["folder"])
    except (PermissionError, OSError, midterm.eb.BankError) as exc:
        return {"state": "problem", "error": str(exc)[:160]}
    out = []
    for part in pap["parts"]:
        texts, tasks = {t["id"]: t["text"] for t in part["tasks"]}, []
        for i in res.get(part["id"], []):
            if i["ok"] is None:
                continue
            fix = next((c["mode"] for c in fixes if c["scenario"] == scen.get(part["id"]) and c["slot"] == i["id"]), "")
            ok = bool(i["ok"]) or fix == "give"
            task = {"id": i["id"], "text": texts.get(i["id"], ""), "ok": ok, "of": 0 if fix == "ignore" else i["marks"]}
            task["points"] = task["of"] if ok else 0
            if fix:
                task["fix"] = fix
            if not ok:
                task["why"] = i.get("note") or ("" if i.get("present") else "not done")
                task["want"] = i.get("want", "")
            tasks.append(task)
        out.append({"id": part["id"], "title": part["title"], "lab": part["lab"], "tasks": tasks,
                    "points": sum(t["points"] for t in tasks), "of": sum(t["of"] for t in tasks)})
    points, of = sum(p["points"] for p in out), sum(p["of"] for p in out)
    if (points, of) != (total["points"], total["of"]):   # must be the marks of the CSV
        return {"state": "problem", "error": "the marks do not match the CSV"}
    return {"state": "ok", "points": points, "of": of, "parts": out}


def _exam_release_blocked(common, cfg, midterm):
    if cfg.get("mock"):
        return "A mock shows each student their result by itself."
    if _exam_part_marks(cfg, midterm) != _exam_part_marks({**cfg, "written": False}, midterm):
        return "This paper has written answers, which are marked by hand. Their marks cannot be entered here yet."
    if common.load_state(cfg)["phase"] != "closed":
        return "Close and collect the exam first."
    return ""


@app.route("/api/admin/exam/release", methods=["GET", "POST"])
@admin_required
def route_admin_exam_release():
    """The marks a release would show, and (POST release or hide) showing them to the students or not."""
    common, midterm = _exam_modules()
    cfg = common.load_config() if common else None
    if not cfg:
        return jsonify({"error": "No exam is set up."}), 404
    blocked, rows, results = _exam_release_blocked(common, cfg, midterm), [], {}
    with _exam_releases_lock:
        data = _load_exam_releases()
        action = None
        if request.method == "POST":
            body = request.get_json(silent=True) or {}
            action = body.get("action")
            if body.get("exam") != cfg["id"]:
                return jsonify({"error": "Another exam is set up now. Reload the board."}), 409
            if action not in ("release", "hide") or (action == "release" and type(body.get("expected")) is not bool):
                return jsonify({"error": "Unknown action."}), 400
            if action == "hide":
                data.pop(cfg["id"], None)
                _save_exam_releases(data)
            elif blocked:
                return jsonify({"error": blocked}), 409
        if not blocked:
            parts = _exam_parts(cfg, midterm)
            try:
                midterm.bank()
                fixes = midterm.corrections()
            except midterm.eb.BankError as exc:
                return jsonify({"error": str(exc)}), 500
            # An update must not mark that task wrong because the server got a new kernel after the release.
            kernel = data.get(cfg["id"], {}).get("kernel") or os.uname().release
            for sid, info in sorted(STUDENTS.items()):
                r = results[info["user"]] = _exam_student_result(common, cfg, midterm, info["user"], parts, fixes, kernel)
                rows.append({"id": sid, "name": info["name"], "state": r["state"], "error": r.get("error", ""),
                             "points": r.get("points"), "of": r.get("of"),
                             "parts": {p["id"]: p["points"] for p in r.get("parts", [])}})
            if action == "release":
                if not any(r["state"] == "ok" for r in results.values()):
                    return jsonify({"error": "No marks can be read, so nothing was released."}), 409
                data[cfg["id"]] = {"title": cfg["title"], "at": common.iso(time.time()), "by": request._session["username"],  # type: ignore
                                   "expected": body["expected"], "kernel": kernel, "students": results}
                _save_exam_releases(data)
        rel = data.get(cfg["id"])
    return jsonify({"exam": {"id": cfg["id"], "title": cfg["title"], "parts": _exam_parts(cfg, midterm)}, "blocked": blocked,
                    "rows": rows, "released": rel and {**{k: rel[k] for k in ("at", "by", "expected")},
                                                       "outdated": bool(results) and rel["students"] != results}})


@app.route("/api/exam/my/results")
@auth_required
def route_exam_my_results():
    """The signed-in student's own released results, newest first. Nothing while an exam runs."""
    common, _midterm = _exam_modules()
    cfg = common.load_config() if common else None
    user = request._session["username"]  # type: ignore
    if user not in _USER_TO_SID or (cfg and common.load_state(cfg)["phase"] in ("open", "ended")):
        return jsonify({"results": []})
    out = []
    with _exam_releases_lock:
        data = _load_exam_releases()
    for exam_id, rel in data.items():
        r = rel["students"].get(user)
        if not r:
            continue
        r.pop("error", None)
        if not rel["expected"]:
            for part in r.get("parts", []):
                for t in part["tasks"]:
                    t.pop("why", None)
                    t.pop("want", None)
        out.append({"id": exam_id, "title": rel["title"], "at": rel["at"], **r})
    out.sort(key=lambda r: r["at"], reverse=True)
    return jsonify({"results": out}), 200, {"Cache-Control": "no-store"}


# ── Practice Linux Commands (see server/practice/ and teaching/PRACTICE-SCENARIOS-PLAN.md) ─────────
# Students practise in the exam room's terminal, with their own values; checks run in the root runner (a Unix
# socket), and only these routes write the ledger, from a runner result. Real names never reach a student.

_PRACTICE_GAP = float(os.environ.get("ITC_PRACTICE_CHECK_GAP", "10"))
_PRACTICE_LAST = {}
_PRACTICE_MU = threading.Lock()


def _practice_mods():
    """(exam common, practice) from the installed copy in /opt/itc-os-exam, else the repository; (None, None)."""
    import sys
    opt = os.environ.get("ITC_EXAM_OPT", "/opt/itc-os-exam")
    if os.path.exists(os.path.join(opt, "common.py")) and os.path.exists(os.path.join(opt, "practice", "practice.py")):
        exam_dir, prac_dir = opt, os.path.join(opt, "practice")
    else:
        exam_dir, prac_dir = str(_REPO_ROOT / "server" / "examroom"), str(_REPO_ROOT / "server" / "practice")
    for folder in (exam_dir, prac_dir):
        if folder not in sys.path:
            sys.path.insert(0, folder)
    try:
        import common as exam_common
        import practice as prac
        return exam_common, prac
    except Exception as exc:
        print("[practice] modules not loaded:", exc, flush=True)
        return None, None


def _practice_open(common):
    if not common.load_practice():
        return False, "Practice is not set up on this server yet."
    if common.exam_blocks_practice():
        return False, "An exam is running: practice is closed until it ends."
    return True, ""


def _practice_profile(prac, user, entries, metas, profs):
    st = prac.standings(entries, metas).get(user) or prac.empty_standing()
    i = prac.rank_of(st)
    return {"xp": st["xp"], "week": st["week"], "rank": prac.RANKS[i][0], "rank_i": i, "ranks": [r[0] for r in prac.RANKS],
            "rank_xp": prac.RANKS[i][1], "next": prac.next_rank(st), "supers": len(st["supers"]), "clears": len(st["cleared"]),
            "skills": prac.skills_summary(st),
            "badges": prac.badges_of(st, metas, author=bool((profs.get(user) or {}).get("author")))}, st


def _practice_board(prac, entries, metas, profs, me):
    st = prac.standings(entries, metas)
    out = {}
    for key in ("week", "xp"):
        rows = sorted(((u, s[key]) for u, s in st.items() if s[key] > 0 and u in _USER_TO_SID),
                      key=lambda x: (-x[1], _USER_TO_SID[x[0]]))
        top, mine = [], None
        for i, (u, x) in enumerate(rows):
            p = profs.get(u) or {}
            row = {"pos": i + 1, "id": _USER_TO_SID[u], "nick": p.get("nick", ""), "xp": x,
                   "rank": prac.RANKS[prac.rank_of(st[u])][0], "me": u == me}
            if i < 10:
                top.append(row)
            if u == me:
                mine = row
        out["week" if key == "week" else "all"] = top
        out["me_week" if key == "week" else "me_all"] = mine
    return out


def _practice_expired(r, now=None):
    return bool(r) and (now or time.time()) > float(r.get("deadline") or 0)


def _practice_view(prac, mod, user, r, cleared):
    """A scenario or a drill (the roadmap's short exercise) as the page needs it."""
    m = prac.meta_of(mod)
    level = m["level"]
    drill = level in prac.KINDS
    out = {"meta": {k: m[k] for k in ("id", "track", "level", "title", "xp", "minutes", "learn")},
           "level_name": prac.LEVEL_NAME.get(level, "Drill"), "kind": "drill" if drill else "scenario",
           "hints_total": 0 if level == "super" else prac.MAX_HINTS.get(level, 3),
           "hint_share": list(prac.HINT_SHARE), "cleared_before": m["id"] in cleared}
    if m.get("stage") or m.get("skills"):   # a drill has a stage; a scenario only the skills it trains
        out["meta"].update(stage=m.get("stage", ""), skills=m.get("skills", []), readonly=bool(m.get("readonly")),
                           skill_titles=[prac.SKILLS[s]["title"] for s in m.get("skills", []) if s in prac.SKILLS])
    if r:
        v = prac.values(mod, user, r["attempt"])
        out["brief"] = mod.brief(v)
        out["steps"] = prac.steps_of(mod, v, r["attempt"])
        out["hints"] = prac.hints_of(mod, v)[: int(r.get("hints", 0))]
        if getattr(mod, "hint_steps", None):
            out["hint_steps"] = mod.hint_steps(v)[: int(r.get("hints", 0))]
        out["run"] = {k: r.get(k) for k in ("attempt", "started", "deadline", "minutes", "hints", "checks", "cleared", "last")}
        out["run"]["expired"] = _practice_expired(r)
        out["run"]["started_iso"] = datetime.fromtimestamp(r["started"], _PPH).isoformat(timespec="seconds")
        out["run"]["deadline_iso"] = datetime.fromtimestamp(r["deadline"], _PPH).isoformat(timespec="seconds")
    return out


def _practice_target():
    """The student a practice route works for, and why not (a message and a status) when there is none."""
    s = request._session  # type: ignore
    user = s["username"]
    if user not in _USER_TO_SID:
        return None, ("This account is not on the class roster.", 403)
    return user, None


def _practice_scenario(prac, sid):
    """A scenario or a drill (both have a workspace and a check in the runner); a quiz has neither."""
    return prac.exercise(sid) if isinstance(sid, str) and prac.SCENARIO_RE.match(sid) else None


def _practice_quizzes():
    """The quiz engine (server/practice/quizzes.py), or None. Its keys are read here, like the Super challenges' checkers."""
    import importlib
    try:
        return importlib.import_module("quizzes")
    except Exception as exc:
        print("[practice] quizzes not loaded:", exc, flush=True)
        return None


def _practice_roadmap(prac, st, runs, metas):
    """The Roadmap tab: six stages with their drills and quizzes, the skills acquired, and which exercises train each skill."""
    cleared, have = st["cleared"], st["skills"]
    tags = {}
    for sid, m in metas.items():
        kind = m["level"] if m["level"] in prac.KINDS else "scenario"
        for s in m.get("skills") or []:
            tags.setdefault(s, []).append({"id": sid, "kind": kind, "title": m["title"]})
    stages, earned_all = [], True
    for s in prac.STAGES:
        drills, quizzes = [], []
        for sid, m in metas.items():
            if m.get("stage") != s["id"]:
                continue
            c, r = cleared.get(sid), runs.get(sid)
            if m["level"] == "quiz":
                state = "passed" if c else ("progress" if (r or {}).get("attempt") else "new")
                quizzes.append({"id": sid, "title": m["title"], "xp": m["xp"], "minutes": m["minutes"], "state": state,
                                "best": int((r or {}).get("best", 0)), "skills": m.get("skills", [])})
            else:
                state = ("cleared_nohint" if c["hints"] == 0 else "cleared") if c else ("progress" if r else "new")
                drills.append({"id": sid, "title": m["title"], "xp": m["xp"], "minutes": m["minutes"], "state": state,
                               "skills": m.get("skills", []), "readonly": bool(m.get("readonly"))})
        skills = [{"id": k, "title": v["title"], "have": k in have} for k, v in prac.SKILLS.items() if v["stage"] == s["id"]]
        total = len(drills) + len(quizzes)
        done = sum(1 for x in drills if x["state"].startswith("cleared")) + sum(1 for x in quizzes if x["state"] == "passed")
        earned = bool(total) and done == total
        earned_all = earned_all and earned
        stages.append({"id": s["id"], "title": s["title"], "badge": s["badge"], "drills": drills, "quizzes": quizzes, "skills": skills,
                       "done": done, "total": total, "earned": earned, "skills_have": sum(1 for k in skills if k["have"])})
    return {"stages": stages, "skills": prac.skills_summary(st), "journeyman": earned_all and bool(stages), "tags": tags}


def _super_locked(prac, mod, cleared, metas):
    m = mod.META
    if m["level"] != "super":
        return False
    hard = [s for s, x in metas.items() if x["track"] == m["track"] and x["level"] == "hard"]
    return bool(hard) and not any(s in cleared for s in hard)


@app.route("/api/practice/home")
@auth_required
def route_practice_home():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    s = request._session  # type: ignore
    preview = request.args.get("user", "") if s["role"] == "admin" else ""  # "view as student" on the practice board
    if preview:
        if preview not in _USER_TO_SID:
            return jsonify({"error": "Unknown student."}), 404
        user = preview
    else:
        user, err = _practice_target()
        if err:
            return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    entries, metas, profs = prac.ledger(), prac.metas(), prac.profiles()   # metas: the scenarios' map
    allm = prac.all_metas()                                                # XP, ranks, skills, badges: everything
    profile, st = _practice_profile(prac, user, entries, allm, profs)
    runs = prac.runs(user)
    tracks = []
    for t in prac.TRACKS:
        tiles = []
        for level in prac.LEVELS:
            sid = next((s for s, m in metas.items() if m["track"] == t["id"] and m["level"] == level), None)
            if not sid:
                tiles.append(None)
                continue
            m, r = metas[sid], runs.get(sid)
            c = st["cleared"].get(sid)
            state = ("cleared_nohint" if c["hints"] == 0 else "cleared") if c else ("progress" if r else "new")
            tiles.append({"id": sid, "title": m["title"], "level": level, "xp": m["xp"], "minutes": m["minutes"], "state": state,
                          "skills": [prac.SKILLS[k]["title"] for k in m.get("skills", []) if k in prac.SKILLS],
                          "guided": hasattr(prac.catalog()[sid], "steps"),
                          "locked": _super_locked(prac, prac.catalog()[sid], st["cleared"], metas),
                          "attempt": (r or {}).get("attempt", 0), "remixes": st["remix"].get(sid, 0)})
        tracks.append(dict(t, tiles=tiles))
    p = profs.get(user) or {}
    out = {"open": open_, "closed_why": why, "levels": prac.LEVEL_NAME, "tracks": tracks, "profile": profile,
           "paste": ((common.load_practice() or {}).get("flags") or {}).get("paste", "allow"),
           "preview": bool(preview),
           "me": {"user": user, "id": _USER_TO_SID[user], "nick": p.get("nick", ""), "nick_cleared": bool(p.get("nick_cleared"))},
           "leaderboard": _practice_board(prac, entries, allm, profs, user), "now": time.time(),
           "roadmap": _practice_roadmap(prac, st, runs, allm)}
    b = prac.bonus_settings()
    if b.get("published"):
        out["bonus"] = prac.bonus_for(user, entries, allm, b)
    return jsonify(out)


@app.route("/api/practice/scenario")
@auth_required
def route_practice_scenario():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    s = request._session  # type: ignore
    preview = request.args.get("user", "") if s["role"] == "admin" else ""
    if preview:
        if preview not in _USER_TO_SID:
            return jsonify({"error": "Unknown student."}), 404
        user = preview
    else:
        user, err = _practice_target()
        if err:
            return jsonify({"error": err[0]}), err[1]
    mod = _practice_scenario(prac, request.args.get("id"))
    if not mod:
        return jsonify({"error": "Unknown scenario."}), 404
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    r = prac.runs(user).get(mod.META["id"])
    if preview and not r:
        r = {"attempt": 1, "started": time.time(), "deadline": time.time() + 60 * int(mod.META["minutes"]),
             "minutes": mod.META["minutes"], "hints": 3, "checks": 0, "cleared": False}
    out = _practice_view(prac, mod, user, r, st["cleared"])
    out["open"], out["closed_why"] = _practice_open(common)
    out["locked"] = _super_locked(prac, mod, st["cleared"], prac.metas())
    return jsonify(out)


def _practice_setup(prac, user, sid, attempt):
    res = prac.runner_call({"op": "setup", "user": user, "sid": sid, "attempt": attempt})
    if res.get("error"):
        msg = "The practice runner is not running; tell the instructor." if res.get("unavailable") else res["error"]
        return None, msg
    return res.get("info") or {}, None


def _practice_workspace_gone(user, sid):
    """True only when the student's home can be read and ~/practice/<id> is not there (the API reads homes through
    the u:pisey:rx ACL; when it cannot, it assumes the workspace is there)."""
    home = Path(os.path.expanduser("~" + user))
    try:
        return home.is_dir() and os.access(str(home), os.R_OK | os.X_OK) and not (home / "practice" / sid).is_dir()
    except OSError:
        return False


def _practice_body():
    body = request.get_json(silent=True) or {}
    return body if isinstance(body, dict) else {}


@app.route("/api/practice/start", methods=["POST"])
@auth_required
def route_practice_start():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    if not open_:
        return jsonify({"error": why}), 409
    mod = _practice_scenario(prac, _practice_body().get("id"))
    if not mod:
        return jsonify({"error": "Unknown scenario."}), 404
    sid, metas = mod.META["id"], prac.metas()
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    if _super_locked(prac, mod, st["cleared"], metas):
        return jsonify({"error": "Clear the Hard scenario of this track first."}), 403
    r = prac.runs(user).get(sid)
    if r and _practice_workspace_gone(user, sid):  # the student removed ~/practice/<id>: make it again
        info, e = _practice_setup(prac, user, sid, int(r["attempt"]))
        if e:
            return jsonify({"error": e}), 503
        with prac.locked():
            runs = prac.runs(user)
            runs[sid]["info"] = info
            prac.save_runs(user, runs)
    if not r:
        info, e = _practice_setup(prac, user, sid, 1)
        if e:
            return jsonify({"error": e}), 503
        now = time.time()
        minutes = int(mod.META["minutes"])
        with prac.locked():
            runs = prac.runs(user)
            r = runs.get(sid) or {"attempt": 1, "started": now, "deadline": now + 60 * minutes, "minutes": minutes,
                                  "hints": 0, "checks": 0, "cleared": False, "last": None, "info": info}
            runs[sid] = r
            prac.save_runs(user, runs)
    return jsonify(_practice_view(prac, mod, user, r, st["cleared"]))


@app.route("/api/practice/ticket", methods=["POST"])
@auth_required
def route_practice_ticket():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    if not open_:
        return jsonify({"error": why}), 409
    mod = _practice_scenario(prac, _practice_body().get("id"))
    r = prac.runs(user).get(mod.META["id"]) if mod else None
    if not r:
        return jsonify({"error": "Start the scenario first."}), 409
    try:
        ticket = common.make_ticket(user, common.PRACTICE_ID, extra={"s": mod.META["id"], "a": int(r["attempt"])})
    except (OSError, ValueError) as exc:
        print("[practice] ticket:", exc, flush=True)
        return jsonify({"error": "The practice room is not ready (ticket key)."}), 503
    return jsonify({"ticket": ticket, "url": common.load_practice().get("gateway_url", ""), "ttl": common.TICKET_TTL})


def _award_reasons(prac, meta, e, xp, first):
    if not first:
        if meta["level"] in prac.KINDS:
            return ["played again: a %s earns XP once, and your first clear already counted" % meta["level"]]
        return ["remix cleared: %d%% of %d XP" % (round(prac.REMIX_SHARE * 100), meta["xp"])] if xp else \
            ["remix cleared (the first three remixes earn XP)"]
    out = ["%s %s: %d XP" % (prac.LEVEL_NAME.get(meta["level"], meta["level"].capitalize()),
                             "passed" if meta["level"] == "quiz" else "cleared", meta["xp"])]
    if e["hints"]:
        out.append("%d hint%s: %d%%" % (e["hints"], "s" if e["hints"] > 1 else "", round(prac.HINT_SHARE[e["hints"]] * 100)))
    elif meta["level"] != "quiz":
        out.append("no hints: +%d%%" % round(prac.NO_HINT_BONUS * 100))
    if e.get("fast"):
        out.append("under half the countdown: +%d%%" % round(prac.FAST_BONUS * 100))
    if e.get("late"):
        out.append("after the countdown: half")
    return out


@app.route("/api/practice/check", methods=["POST"])
@auth_required
def route_practice_check():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    if not open_:
        return jsonify({"error": why}), 409
    mod = _practice_scenario(prac, _practice_body().get("id"))
    if not mod:
        return jsonify({"error": "Unknown scenario."}), 404
    sid = mod.META["id"]
    r = prac.runs(user).get(sid)
    if not r:
        return jsonify({"error": "Start the scenario first."}), 409
    if mod.META["level"] == "super" and _practice_expired(r) and not r.get("cleared"):
        return jsonify({"error": "Time is up for this attempt. Remix to try again with new values.", "expired": True}), 409
    with _PRACTICE_MU:
        left = _PRACTICE_GAP - (time.time() - _PRACTICE_LAST.get(user, 0))
        if left > 0:
            return jsonify({"error": "Wait %d s before the next check." % math.ceil(left), "retry_s": math.ceil(left)}), 429
        _PRACTICE_LAST[user] = time.time()
    attempt = int(r["attempt"])
    res = prac.runner_call({"op": "check", "user": user, "sid": sid, "attempt": attempt, "info": r.get("info") or {}})
    if res.get("error") == "wait":
        return jsonify({"error": "Wait a few seconds before the next check.", "retry_s": res.get("retry_s", 5)}), 429
    if res.get("error"):
        msg = "The practice runner is not running; tell the instructor." if res.get("unavailable") else res["error"]
        return jsonify({"error": msg}), 503
    now = time.time()
    metas = prac.all_metas()
    meta = metas[sid]
    award = None
    steps = []
    with prac.locked():
        runs = prac.runs(user)
        r = runs.get(sid)
        if not r or int(r["attempt"]) != attempt:
            return jsonify({"error": "The scenario changed (a remix) during the check; check again."}), 409
        r["checks"] = int(r.get("checks", 0)) + 1
        r["last"] = {"at": now, "ok": bool(res.get("ok")), "checks": res.get("checks", [])}
        if res.get("ok") and not r.get("cleared"):
            entries = prac.ledger()
            before_st = prac.standings(entries, metas).get(user) or prac.empty_standing()
            first = sid not in before_st["cleared"]
            secs = now - float(r["started"])
            e = {"user": user, "kind": "clear", "sid": sid, "attempt": attempt, "hints": int(r.get("hints", 0)),
                 "checks": r["checks"], "secs": round(secs, 1), "minutes": meta["minutes"],
                 "late": meta["level"] != "super" and now > float(r["deadline"]),
                 "fast": meta["level"] == "super" and secs < meta["minutes"] * 30,
                 "level": meta["level"], "base": meta["xp"], "track": meta["track"], "ts": now}
            prac.append_ledger(e)
            after = prac.standings(prac.ledger(), metas)[user]
            r["cleared"], r["cleared_at"] = True, now
            old_b = {b["id"] for b in prac.badges_of(before_st, metas) if b["earned"]}
            new_b = [b["name"] for b in prac.badges_of(after, metas) if b["earned"] and b["id"] not in old_b]
            ri0, ri1 = prac.rank_of(before_st), prac.rank_of(after)
            gained = after["xp"] - before_st["xp"]
            award = {"xp": gained, "total": after["xp"], "reasons": _award_reasons(prac, meta, e, gained, first),
                     "rank": prac.RANKS[ri1][0], "rank_up": ri1 > ri0, "badges": new_b,
                     "skills": [prac.SKILLS[k]["title"] for k in sorted(after["skills"] - before_st["skills"]) if k in prac.SKILLS]}
        runs[sid] = r
        prac.save_runs(user, runs)
    out = {"ok": bool(res.get("ok")), "checks": res.get("checks", []), "cleared": bool(r.get("cleared")), "award": award,
           "run": {k: r.get(k) for k in ("attempt", "hints", "checks", "cleared")}}
    if getattr(mod, "steps", None):
        v = prac.values(mod, user, attempt)
        out["progress"] = prac.step_progress(prac.steps_of(mod, v, attempt), res.get("checks", []))
    return jsonify(out)


@app.route("/api/practice/hint", methods=["POST"])
@auth_required
def route_practice_hint():
    _common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    mod = _practice_scenario(prac, _practice_body().get("id"))
    if not mod:
        return jsonify({"error": "Unknown scenario."}), 404
    if mod.META["level"] == "super":
        return jsonify({"error": "A Super challenge has no hints."}), 400
    sid = mod.META["id"]
    with prac.locked():
        runs = prac.runs(user)
        r = runs.get(sid)
        if not r:
            return jsonify({"error": "Start the scenario first."}), 409
        cap = prac.MAX_HINTS.get(mod.META["level"], 3)
        if not r.get("cleared") and int(r.get("hints", 0)) < cap:
            r["hints"] = int(r.get("hints", 0)) + 1
            prac.save_runs(user, runs)
    v = prac.values(mod, user, r["attempt"])
    out = {"hints": prac.hints_of(mod, v)[: int(r["hints"])], "used": int(r["hints"])}
    if getattr(mod, "hint_steps", None):
        out["hint_steps"] = mod.hint_steps(v)[: int(r["hints"])]
    return jsonify(out)


@app.route("/api/practice/reset", methods=["POST"])
@auth_required
def route_practice_reset():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    if not open_:
        return jsonify({"error": why}), 409
    mod = _practice_scenario(prac, _practice_body().get("id"))
    r = prac.runs(user).get(mod.META["id"]) if mod else None
    if not r:
        return jsonify({"error": "Start the scenario first."}), 409
    info, e = _practice_setup(prac, user, mod.META["id"], int(r["attempt"]))
    if e:
        return jsonify({"error": e}), 503
    with prac.locked():
        runs = prac.runs(user)
        runs[mod.META["id"]]["info"] = info
        prac.save_runs(user, runs)
    return jsonify({"ok": True})


@app.route("/api/practice/remix", methods=["POST"])
@auth_required
def route_practice_remix():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    open_, why = _practice_open(common)
    if not open_:
        return jsonify({"error": why}), 409
    mod = _practice_scenario(prac, _practice_body().get("id"))
    if not mod:
        return jsonify({"error": "Unknown scenario."}), 404
    sid = mod.META["id"]
    r = prac.runs(user).get(sid)
    if not r or not (r.get("cleared") or (mod.META["level"] == "super" and _practice_expired(r))):
        return jsonify({"error": "Remix opens once this attempt is cleared."}), 409
    attempt = int(r["attempt"]) + 1
    info, e = _practice_setup(prac, user, sid, attempt)
    if e:
        return jsonify({"error": e}), 503
    now, minutes = time.time(), int(mod.META["minutes"])
    with prac.locked():
        runs = prac.runs(user)
        r = {"attempt": attempt, "started": now, "deadline": now + 60 * minutes, "minutes": minutes, "hints": 0, "checks": 0,
             "cleared": False, "last": None, "info": info}
        runs[sid] = r
        prac.save_runs(user, runs)
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    return jsonify(_practice_view(prac, mod, user, r, st["cleared"]))


# ── Quizzes: multiple choice, no shell (server/practice/quizzes.py) ──────────

def _quiz_target(need_open=True):
    """(common, prac, quizzes, user, quiz, err) for a quiz route; err is a (response, status) pair or None."""
    common, prac = _practice_mods()
    qz = _practice_quizzes() if prac else None
    if not prac or not qz:
        return None, None, None, None, None, (jsonify({"error": "Practice is not installed on this server."}), 503)
    s = request._session  # type: ignore
    preview = request.args.get("user", "") if s["role"] == "admin" and request.method == "GET" else ""
    if preview:
        if preview not in _USER_TO_SID:
            return None, None, None, None, None, (jsonify({"error": "Unknown student."}), 404)
        user = preview
    else:
        user, err = _practice_target()
        if err:
            return None, None, None, None, None, (jsonify({"error": err[0]}), err[1])
    if need_open:
        open_, why = _practice_open(common)
        if not open_:
            return None, None, None, None, None, (jsonify({"error": why}), 409)
    sid = request.args.get("id", "") if request.method == "GET" else _practice_body().get("id", "")
    quiz = qz.catalog().get(sid) if isinstance(sid, str) and prac.SCENARIO_RE.match(sid) else None
    if not quiz:
        return None, None, None, None, None, (jsonify({"error": "Unknown quiz."}), 404)
    return common, prac, qz, user, quiz, None


QUIZ_LIVE_S = 15   # the gateway refreshes a socket's status every 5 s; older than this, the page is not connected


def _quiz_gate(common, user, quiz_id, run, now):
    """The lock on a quiz. A quiz has no typed input for the gateway to drop, so the questions, the hint and the
    submit are held back here, unless both are true: this attempt has a live socket to the gateway (status.json says
    kind "quiz", this quiz, this attempt, seen a moment ago), and the practice lock (the shell's, shared) is off.
    None when the attempt may go on, else {"why": "socket" | "locked", "left": seconds, "message": ...}."""
    if not run.get("open"):
        return None
    st = common.read_json(common.room_dir(user, "practice") / "status.json", {}) or {}
    try:
        fresh = now - float(st.get("last_seen", 0)) <= QUIZ_LIVE_S
        same = st.get("kind") == "quiz" and st.get("scenario") == quiz_id and int(st.get("attempt", -1)) == int(run["attempt"])
    except (TypeError, ValueError):
        fresh = same = False
    if not (st.get("connected") and fresh and same):
        return {"why": "socket", "left": 0, "message": "Not connected to the practice room: the quiz opens only while its page is connected."}
    lock = common.read_lock(user, common.PRACTICE_ID, "practice")
    if lock.get("locked"):
        return {"why": "locked", "left": common.lock_left(lock), "message": "The quiz is locked: you left fullscreen. Wait for the countdown, then return."}
    return None


def _quiz_view(prac, qz, quiz, user, run, cleared, now, show_questions=True, gate=None):
    meta = qz.meta_of(quiz)
    out = {"meta": {k: meta[k] for k in ("id", "title", "xp", "minutes", "learn", "stage", "skills")},
           "stage_title": next((s["title"] for s in prac.STAGES if s["id"] == meta["stage"]), ""),
           "skill_titles": [prac.SKILLS[s]["title"] for s in meta["skills"] if s in prac.SKILLS],
           "rules": {"questions": quiz.n, "pass_mark": qz.pass_mark(quiz.n), "wait_s": qz.WAIT_S, "hint_share": [1.0, prac.HINT_SHARE[1]],
                     "late_share": prac.LATE_SHARE},
           "state": qz.state(run, meta["minutes"], now), "cleared_before": meta["id"] in cleared}
    if run.get("open"):
        out["gate"] = gate   # None, or why the questions are held back (see _quiz_gate)
        out["deadline_iso"] = datetime.fromtimestamp(run["deadline"], _PPH).isoformat(timespec="seconds")
    if run.get("open") and show_questions and not gate:
        d = qz.draw(quiz, user, run["attempt"])
        out["questions"] = qz.public(d)
        h = run.get("hint")
        out["hint"] = {"q": h["q"], "removed": list(h["removed"])} if h else None
    return out


@app.route("/api/practice/quiz")
@auth_required
def route_practice_quiz():
    common, prac, qz, user, quiz, err = _quiz_target(need_open=False)
    if err:
        return err
    s = request._session  # type: ignore
    preview = s["role"] == "admin" and bool(request.args.get("user", ""))
    now = time.time()
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    run = prac.runs(user).get(quiz.id) or {}
    out = _quiz_view(prac, qz, quiz, user, run, st["cleared"], now, show_questions=not preview,
                     gate=None if preview else _quiz_gate(common, user, quiz.id, run, now))
    out["open"], out["closed_why"] = _practice_open(common)
    out["preview"] = preview
    return jsonify(out)


@app.route("/api/practice/quiz/start", methods=["POST"])
@auth_required
def route_practice_quiz_start():
    common, prac, qz, user, quiz, err = _quiz_target()
    if err:
        return err
    meta = qz.meta_of(quiz)
    now = time.time()
    with prac.locked():
        runs = prac.runs(user)
        run = runs.get(quiz.id) or {}
        e = qz.begin(run, meta["minutes"], now)
        if e:
            return jsonify({"error": "Wait %d s: the next attempt draws new questions." % math.ceil(e["retry_s"]), "retry_s": e["retry_s"]}), 429
        runs[quiz.id] = run
        prac.save_runs(user, runs)
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    # the questions come with the next GET, once the page has its socket (a fresh start has none yet)
    return jsonify(_quiz_view(prac, qz, quiz, user, run, st["cleared"], now, gate=_quiz_gate(common, user, quiz.id, run, now)))


@app.route("/api/practice/quiz/ticket", methods=["POST"])
@auth_required
def route_practice_quiz_ticket():
    """The gateway ticket of an open quiz attempt: a socket with no shell, which holds the lock and the attempt's
    heartbeat (server/examroom/gateway.py, quiz session)."""
    common, prac, qz, user, quiz, err = _quiz_target()
    if err:
        return err
    run = prac.runs(user).get(quiz.id) or {}
    if not run.get("open"):
        return jsonify({"error": "Start the quiz first."}), 409
    try:
        ticket = common.make_ticket(user, common.PRACTICE_ID, extra={"s": quiz.id, "a": int(run["attempt"]), "k": "quiz"})
    except (OSError, ValueError) as exc:
        print("[practice] quiz ticket:", exc, flush=True)
        return jsonify({"error": "The practice room is not ready (ticket key)."}), 503
    return jsonify({"ticket": ticket, "url": (common.load_practice() or {}).get("gateway_url", ""), "ttl": common.TICKET_TTL})


@app.route("/api/practice/quiz/hint", methods=["POST"])
@auth_required
def route_practice_quiz_hint():
    common, prac, qz, user, quiz, err = _quiz_target()
    if err:
        return err
    try:
        i = int(_practice_body().get("q"))
    except (TypeError, ValueError):
        return jsonify({"error": "Which question?"}), 400
    with prac.locked():
        runs = prac.runs(user)
        run = runs.get(quiz.id) or {}
        if not run.get("open"):
            return jsonify({"error": "Start the quiz first."}), 409
        gate = _quiz_gate(common, user, quiz.id, run, time.time())
        if gate:
            return jsonify({"error": gate["message"], "gate": gate}), 423
        res = qz.use_hint(run, qz.draw(quiz, user, run["attempt"]), i, user, quiz.id)
        if res.get("error"):
            return jsonify(res), 409
        runs[quiz.id] = run
        prac.save_runs(user, runs)
    return jsonify({"q": i, "removed": res["removed"], "hints": int(run.get("hints", 0))})


@app.route("/api/practice/quiz/submit", methods=["POST"])
@auth_required
def route_practice_quiz_submit():
    common, prac, qz, user, quiz, err = _quiz_target()
    if err:
        return err
    body = _practice_body()
    answers = body.get("answers")
    if not isinstance(answers, dict) or len(answers) > 50:
        return jsonify({"error": "Send your answers as {question: choice}."}), 400
    answers = {str(k)[:40]: str(v)[:4] for k, v in answers.items()}
    try:
        leaves = max(0, min(50, int(body.get("leaves", 0))))
    except (TypeError, ValueError):
        leaves = 0
    now = time.time()
    metas = prac.all_metas()
    meta = metas[quiz.id]
    award = None
    with prac.locked():
        runs = prac.runs(user)
        run = runs.get(quiz.id) or {}
        if not run.get("open"):
            return jsonify({"error": "No attempt is open: start the quiz again."}), 409
        gate = _quiz_gate(common, user, quiz.id, run, now)
        if gate:
            return jsonify({"error": gate["message"], "gate": gate}), 423
        res = qz.submit(run, qz.draw(quiz, user, run["attempt"]), answers, now)
        run["leaves"] = int(run.get("leaves", 0)) + leaves   # the page's own count of times it was left; a signal, not a proof
        if res.get("passed"):
            entries = prac.ledger()
            before = prac.standings(entries, metas).get(user) or prac.empty_standing()
            first = quiz.id not in before["cleared"]
            e = qz.clear_entry(user, meta, res, now)
            prac.append_ledger(e)
            after = prac.standings(prac.ledger(), metas)[user]
            old_b = {b["id"] for b in prac.badges_of(before, metas) if b["earned"]}
            new_b = [b["name"] for b in prac.badges_of(after, metas) if b["earned"] and b["id"] not in old_b]
            ri0, ri1 = prac.rank_of(before), prac.rank_of(after)
            gained = after["xp"] - before["xp"]
            award = {"xp": gained, "total": after["xp"], "reasons": _award_reasons(prac, meta, e, gained, first),
                     "rank": prac.RANKS[ri1][0], "rank_up": ri1 > ri0, "badges": new_b, "skills": []}
        runs[quiz.id] = run
        prac.save_runs(user, runs)
    return jsonify({"result": res, "award": award, "state": qz.state(run, meta["minutes"], now)})


# ── Lecture quests: the quiz rooms for the lecture topics (server/practice/quests.py) ─────────────────
# Students find the rooms on quiz-rooms.html; the instructor sets each room's opening and closing time on quiz-board.html.
# The topic's page (e.g. lectures/visualizations/semaphore-quest.html?room=semaphores) is the room. The student enters it
# (fullscreen, a quiz socket to the gateway: the practice room's lock), asks for a stage's puzzle, and sends answers here;
# the API builds the puzzle again from the student's own values, checks it with questkit and pays XP from the ledger.

def _quest_mods():
    common, prac = _practice_mods()
    if not prac:
        return None, None, None
    import importlib
    try:
        qs = importlib.import_module("quests")
    except Exception as exc:
        print("[practice] quests not loaded:", exc, flush=True)
        return common, prac, None
    return common, prac, qs


def _quest_target(need_stage=True):
    """(common, prac, qs, user, mod, level, stage, err) for a quest route; err is a (response, status) pair or None."""
    none = (None,) * 7
    common, prac, qs = _quest_mods()
    if not qs:
        return none + ((jsonify({"error": "Lecture quests are not installed on this server."}), 503),)
    user, err = _practice_target()
    if err:
        return none + ((jsonify({"error": err[0]}), err[1]),)
    src = request.args if request.method == "GET" else _practice_body()
    mod = qs.catalog().get(str(src.get("topic", "")))
    if not mod:
        return none + ((jsonify({"error": "Unknown quest."}), 404),)
    level = stage = None
    if need_stage:
        try:
            level, stage = int(src.get("level")), int(src.get("stage"))
        except (TypeError, ValueError):
            return none + ((jsonify({"error": "Which level and stage?"}), 400),)
        if not (0 <= level < len(mod.LEVELS)) or stage not in (1, 2):
            return none + ((jsonify({"error": "Unknown level or stage."}), 404),)
    return common, prac, qs, user, mod, level, stage, None


_QUEST_SHUT = {"none": "This quiz room has no session yet: your instructor sets its opening time.",
               "scheduled": "This quiz room is not open yet.",
               "closed": "This quiz room is closed: its session has ended."}


def _quest_closed(common, qs, topic, now=None):
    """Why the room cannot be played for XP now ("" when it can): practice is off, an exam runs, or the room's schedule."""
    open_, why = _practice_open(common)
    if not open_:
        return why
    return _QUEST_SHUT.get(qs.room_state(topic, now)["state"], "")


def _quest_schedule_view(sch):
    """A room's schedule for a student: not who set it, or when."""
    return {k: v for k, v in sch.items() if k not in ("set_by", "set_at")}


def _quest_line_text(line):
    """A program line as the room page writes it (quest-engine.js, lineText)."""
    t = line.get("t")
    if t == "do":
        return line.get("txt") or "section %s" % line.get("id", "")
    if t in ("wait", "signal"):
        return "%s(%s)" % (t, line.get("s", ""))
    if t == "print":
        return 'print("%s")' % line.get("ch", "")
    if t == "add":
        return "t = t + %s" % line.get("k", "")
    if t == "put":
        return "put page %s" % line.get("n", "")
    return {"goto": "go to top", "ld": "t = counter", "st": "counter = t", "take": "take a page", "ship": "print the job"}.get(t, "?")


def _quest_answer_view(qs, st, answer):
    """What a student sent, written out for the quiz board: each process's lines in order with the tiles they placed and
    the starting values; the values they predicted; the bins they chose. Each part says whether it was right where that
    can be told part by part. None when it cannot be read."""
    try:
        if st["kind"] == "program":
            stage = st["stage"]
            ed, start = qs.qk.edit_from(stage, answer), qs.qk.empty_edit(stage)
            procs = []
            for p, tpl in enumerate(stage["procs"]):
                order, rows = ed["order"][p], []
                for g in range(len(order) + 1):
                    rows += [{"txt": "%s(%s)" % (tl["t"], tl["s"]), "tile": not tl.get("locked")} for tl in ed["tiles"][p][g]]
                    if g < len(order):
                        rows.append({"txt": _quest_line_text(tpl["lines"][order[g]]), "moved": order[g] != start["order"][p][g]})
                name = tpl["name"] + (" (%s)" % ", ".join(tpl["instances"]) if tpl.get("instances") else "")
                procs.append({"name": name, "loop": bool(tpl.get("loop")), "repeat": int(tpl.get("repeat") or 1), "rows": rows})
            return {"kind": "program", "init": {s["n"]: ed["init"].get(s["n"]) for s in stage.get("sems") or []}, "procs": procs}
        if st["kind"] == "predict":
            vals = [qs.qk.race_value(st["start"], st["adds"], o) for o in st["orders"]]
            got = answer["values"]
            return {"kind": "predict", "start": st["start"], "adds": st["adds"],
                    "rows": [{"order": " ".join(o), "value": g, "right": g == v} for o, g, v in zip(st["orders"], got, vals)]}
        if st["kind"] == "classify":
            return {"kind": "classify", "rows": [{"card": n + 1, "bin": b, "right": (b == "yes") == (c["k"] == "cycle")}
                                                 for n, (b, c) in enumerate(zip(answer["bins"], st["cards"]))]}
    except (KeyError, TypeError, ValueError):
        pass
    return None


def _quest_raw(qs, st, answer):
    """The answer as the room page can load it again: the edit rebuilt by edit_from (given tiles marked locked), the
    values or the bins. None when it cannot be read."""
    try:
        if st["kind"] == "program":
            return qs.qk.edit_from(st["stage"], answer)
        if st["kind"] == "predict":
            return {"values": list(answer["values"])}
        if st["kind"] == "classify":
            return {"bins": list(answer["bins"])}
    except (KeyError, TypeError, ValueError):
        pass
    return None


def _quest_raw_from_view(qs, st, view):
    """For answers stored before the raw answer was kept: rebuild it from the written-out view (a line row has "moved",
    a tile row has "tile"; a line is found by its text among the process's lines not yet used)."""
    try:
        if not view or view.get("kind") != st["kind"]:
            return None
        if st["kind"] == "predict":
            return {"values": [r["value"] for r in view["rows"]]}
        if st["kind"] == "classify":
            return {"bins": [r["bin"] for r in view["rows"]]}
        stage = st["stage"]
        sent = {"tiles": [], "init": dict(view.get("init") or {}), "order": []}
        for p, tpl in enumerate(stage["procs"]):
            gaps, order, g = [[] for _ in range(len(tpl["lines"]) + 1)], [], 0
            for row in view["procs"][p]["rows"]:
                if "tile" in row:
                    m = re.fullmatch(r"(wait|signal)\((.+)\)", row["txt"])
                    if not m:
                        return None
                    tl = {"t": m.group(1), "s": m.group(2)}
                    if not row["tile"]:
                        tl["locked"] = True
                    gaps[g].append(tl)
                else:
                    li = next(k for k, line in enumerate(tpl["lines"]) if k not in order and _quest_line_text(line) == row["txt"])
                    order.append(li)
                    g += 1
            sent["tiles"].append(gaps)
            sent["order"].append(order)
        return qs.qk.edit_from(stage, sent)
    except (KeyError, TypeError, ValueError, IndexError, StopIteration):
        return None


def _quest_answers_path(prac, user):
    return prac.var() / "quest-answers" / (re.sub(r"[^A-Za-z0-9_.-]", "_", user) + ".jsonl")


def _quest_record_answer(prac, user, rec):
    """One line per counted check (call inside prac.locked()): the quiz board shows them; runs.json stays small."""
    path = _quest_answers_path(prac, user)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o640)
    with os.fdopen(fd, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, sort_keys=True) + "\n")


def _quest_answers(prac, user):
    out = []
    try:
        with open(_quest_answers_path(prac, user), "r", encoding="utf-8") as f:
            for line in f:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return out


# ── attempts and their review (quiz-review.html), like a Moodle quiz review ─────────────────────────────────────
# One attempt = one opening of a room (a session set on the quiz board). Inside it each puzzle is a question and each
# check is a step of its response history. Openings are logged in quest-rooms.json by the schedule route; the review
# options (what a student may see, while the room is open and after it closes) are kept there too.

QUEST_ANSWERS_FROM = float(os.environ.get("ITC_QUEST_ANSWERS_FROM", "1797398100"))   # 16 Dec 2026, 12:15 (Phnom Penh): checks are
# stored from here on; before, only counts were kept (runs.json). The variable is for the tests.
QUEST_REVIEW_ITEMS = ("attempt", "correct", "marks", "specific", "general", "right")
QUEST_REVIEW_DEFAULT = {"open": {"attempt": True, "correct": False, "marks": True, "specific": True, "general": False, "right": False},
                        "closed": {"attempt": True, "correct": True, "marks": True, "specific": True, "general": True, "right": False}}
QUEST_AGAIN_CAP = 20                # re-checks of a solved puzzle stored per set of values (they have no wait)
_quest_legacy_cache = {}


def _quest_rooms_path(prac):
    return prac.var() / "quest-rooms.json"


def _quest_rooms(prac):
    return prac.read_json(_quest_rooms_path(prac), {})


def _quest_end(w):
    return max(float(w.get("closes_at") or 0), float(w.get("late_until") or 0))


def _quest_period(sch):
    return {"opens_at": float(sch["opens_at"]), "closes_at": sch.get("closes_at"), "late_until": sch.get("late_until")}


def _quest_norm(s):
    """A logged session as {id, name, periods: [{opens_at, closes_at, late_until}]} (the first log kept one window each)."""
    if s.get("periods"):
        return {"id": float(s["id"]), "name": str(s.get("name") or ""), "periods": [dict(p) for p in s["periods"]]}
    return {"id": float(s.get("id", s.get("opens_at"))), "name": str(s.get("name") or ""), "periods": [_quest_period(s)]}


def _quest_log_of(qs, tid, room, sch=None):
    """A room's sessions as logged, oldest first, and the id of the session the room's window belongs to (None: no window).
    With nothing logged yet (before 16 Dec 2026, 19:04) the session is the schedule's own window (sch, or quests.json)."""
    ss = sorted((_quest_norm(s) for s in room.get("sessions") or []), key=lambda s: s["id"])
    if "current" in room:
        return ss, room["current"]
    if ss:
        return ss, ss[-1]["id"]
    sch = sch if sch is not None else (qs.schedules().get(tid) or {})
    if sch.get("opens_at"):
        return [{"id": float(sch["opens_at"]), "name": "", "periods": [_quest_period(sch)]}], float(sch["opens_at"])
    return [], None


def _quest_find(ss, sid):
    try:
        sid = float(sid)
    except (TypeError, ValueError):
        return None
    return next((s for s in ss if abs(s["id"] - sid) < 0.5), None)


def _quest_live(s, now):
    return any(float(p["opens_at"]) <= now < _quest_end(p) for p in s["periods"])


def _quest_sessions(prac, qs, tid, now, rooms=None):
    """The sessions that have begun, oldest first: {id, name, periods (those begun), opens_at, closes_at, late_until,
    live, next (a period still to come: a reopening scheduled)}. Each session is one attempt; reopening keeps it."""
    ss, _cur = _quest_log_of(qs, tid, (rooms if rooms is not None else _quest_rooms(prac)).get(tid) or {})
    out = []
    for s in ss:
        begun = [p for p in s["periods"] if float(p["opens_at"]) <= now]
        if not begun:
            continue
        later = [p for p in s["periods"] if float(p["opens_at"]) > now]
        out.append(dict(s, periods=begun, opens_at=float(begun[0]["opens_at"]), closes_at=begun[-1].get("closes_at"),
                        late_until=begun[-1].get("late_until"), live=_quest_live(s, now), next=later[0] if later else None))
    return out


def _quest_log_schedule(prac, qs, tid, old, now, target=None, name=None):
    """After the room's window changed (call inside prac.locked(), after qs.set_schedule): which session it belongs to.
    target: "new" (a new session, a new attempt), a session id (reopen or continue it: the same attempt for everyone), or
    None (the board's quick controls: moving, extending or closing the running window keeps its session; opening after
    it closed starts a new one). Returns the id of the session the new window belongs to (None: no window)."""
    rooms = _quest_rooms(prac)
    room = rooms.setdefault(tid, {})
    ss, cur_id = _quest_log_of(qs, tid, room, old)
    cur = _quest_find(ss, cur_id) if cur_id is not None else None
    per = cur["periods"][-1] if cur and cur["periods"] else None
    began = per is not None and float(per["opens_at"]) <= now
    live = began and _quest_end(per) > now
    new = qs.schedules().get(tid) or {}
    o = float(new["opens_at"]) if new.get("opens_at") else None
    if o is None:
        dest = None
    elif target == "new":
        dest = "new"
    elif target is not None:
        dest = _quest_find(ss, target) or "new"
    elif cur is not None and per is not None and (not began or (live and o <= now) or abs(o - float(per["opens_at"])) < 1):
        dest = cur
    else:
        dest = "new"
    done = False
    if per is not None:
        if not began:                                       # its window had not opened yet
            if dest is cur:
                per.update(_quest_period(new))              # moved: still the same session
                done = True
            else:
                cur["periods"].pop()
                if not cur["periods"]:
                    ss.remove(cur)
        elif live:
            if dest is cur and o <= now:                    # extended, shortened or closed now
                per.update(closes_at=new.get("closes_at"), late_until=new.get("late_until"))
                done = True
            else:                                           # another window replaces it: it ends now
                per.update(closes_at=now, late_until=None)
        elif dest is cur and abs(o - float(per["opens_at"])) < 1:   # the same window, made longer after it closed
            per.update(closes_at=new.get("closes_at"), late_until=new.get("late_until"))
            done = True
    if o is not None and not done:
        if dest == "new":
            sid = o
            while _quest_find(ss, sid):
                sid += 1
            dest = {"id": sid, "name": "", "periods": []}
            ss.append(dest)
        dest["periods"].append(_quest_period(new))          # a new session, or a session reopened: one more period
    if o is not None and name is not None:
        dest["name"] = str(name).strip()[:80]
    room.update(sessions=sorted(ss, key=lambda s: s["id"]), current=dest["id"] if o is not None else None)
    prac.write_json(_quest_rooms_path(prac), rooms)
    return dest["id"] if o is not None else None


def _quest_rename(prac, qs, tid, sid, name):
    """A session's name (call inside prac.locked()). False when there is no such session."""
    rooms = _quest_rooms(prac)
    room = rooms.setdefault(tid, {})
    ss, cur_id = _quest_log_of(qs, tid, room)
    s = _quest_find(ss, sid)
    if not s:
        return False
    s["name"] = str(name).strip()[:80]
    room.update(sessions=ss, current=cur_id)
    prac.write_json(_quest_rooms_path(prac), rooms)
    return True


def _quest_current_id(prac, qs, tid, now):
    """The session the room's window belongs to now (each check is stamped with it)."""
    _ss, cur = _quest_log_of(qs, tid, _quest_rooms(prac).get(tid) or {})
    return cur


def _quest_session_of(sessions, ts, stamp=None):
    """The session a check or a ledger line belongs to: its stamp, else the session with a period around its time."""
    if stamp is not None:
        s = _quest_find(sessions, stamp)
        if s:
            return s
    ts = float(ts)
    for s in reversed(sessions):
        if any(float(p["opens_at"]) <= ts + 0.06 and ts <= _quest_end(p) + 5 for p in s["periods"]):
            return s
    found = sessions[0] if sessions else None
    for s in sessions:
        if s["opens_at"] <= ts + 0.06:   # stored times are rounded to 0.1 s
            found = s
    return found


def _quest_review_options(prac, tid, rooms=None):
    got = ((rooms if rooms is not None else _quest_rooms(prac)).get(tid) or {}).get("review") or {}
    return {w: {k: bool((got.get(w) or {}).get(k, QUEST_REVIEW_DEFAULT[w][k])) for k in QUEST_REVIEW_ITEMS} for w in ("open", "closed")}


def _quest_legacy(prac):
    """What runs.json kept of the quest checks made before the answers were stored, copied once (the first time it is
    needed after this change), so that later openings do not add to it: {taken_at, users: {user: {puzzle: {...}}}}."""
    path = prac.var() / "quest-legacy.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    if mtime is not None and _quest_legacy_cache.get("mtime") == mtime:
        return _quest_legacy_cache["d"]
    d = prac.read_json(path, {}) if mtime is not None else {}
    if not d:
        users = {}
        for info in STUDENTS.values():
            keep = {}
            for i, r in prac.runs(info["user"]).items():
                if i.startswith("quest-") and isinstance(r, dict):
                    keep[i] = dict(r)
            if keep:
                users[info["user"]] = keep
        d = {"taken_at": time.time(), "users": users}
        if not path.exists():
            prac.write_json(path, d)
        d = prac.read_json(path, {}) or d
    try:
        _quest_legacy_cache.update(d=d, mtime=path.stat().st_mtime)
    except OSError:
        pass
    return d


def _quest_sol_edit(qs, st):
    """A right answer of a program puzzle, as the page would send it (from the private reference answer)."""
    ed = qs.qk.empty_edit(st["stage"])
    s = st.get("sol")
    if s == "sorted-waits":
        for i, p in enumerate(st["stage"]["procs"]):
            w = sorted([k for k, line in enumerate(p["lines"]) if line["t"] == "wait"], key=lambda k: p["lines"][k]["s"])
            ed["order"][i] = w + [k for k, line in enumerate(p["lines"]) if line["t"] != "wait"]
        return ed
    for t in s["tiles"]:
        gap = ed["tiles"][t["p"]][t["g"]]
        if not any(x.get("locked") and x["t"] == t["t"] and x["s"] == t["s"] for x in gap):
            gap.append({"t": t["t"], "s": t["s"]})
    for p in s.get("front") or []:
        for gap in ed["tiles"][p]:
            gap.sort(key=lambda x: 0 if x["s"] == "space" else 1)
    ed["init"].update(s["init"])
    return ed


def _quest_right_view(qs, st):
    try:
        if st["kind"] == "program":
            return _quest_answer_view(qs, st, _quest_sol_edit(qs, st))
        if st["kind"] == "predict":
            return _quest_answer_view(qs, st, {"values": [qs.qk.race_value(st["start"], st["adds"], o) for o in st["orders"]]})
        if st["kind"] == "classify":
            return _quest_answer_view(qs, st, {"bins": ["yes" if c["k"] == "cycle" else "no" for c in st["cards"]]})
    except (KeyError, TypeError, ValueError, IndexError):
        pass
    return None


def _quest_puzzles(qs, mod):
    tid = mod.TOPIC["id"]
    return [(li, sg, qs.sid(tid, lv["id"], sg)) for li, lv in enumerate(mod.LEVELS) for sg in (1, 2)]


def _quest_review(prac, qs, mod, user, now, session=None, only=None, full=True, ledger=None, rooms=None):
    """A student's attempts in one room, and one attempt in full: {attempts, attempt, summary, questions}.
    session: the opening's id (None: the latest the student took part in). only: one puzzle id (the board's responses).
    full: False for the summary only. Nothing is filtered here: _quest_review_for_student does that."""
    tid = mod.TOPIC["id"]
    pre = "quest-%s-" % tid
    sessions = _quest_sessions(prac, qs, tid, now, rooms)
    lines = sorted((a for a in _quest_answers(prac, user) if str(a.get("id", "")).startswith(pre)), key=lambda a: float(a.get("ts", 0)))
    led = [e for e in (ledger if ledger is not None else prac.ledger())
           if e.get("user") == user and e.get("kind") == "clear" and str(e.get("sid", "")).startswith(pre)]
    leg_d = _quest_legacy(prac)
    leg = {i: r for i, r in ((leg_d.get("users") or {}).get(user) or {}).items() if i.startswith(pre)}
    _all, cur_id = _quest_log_of(qs, tid, (rooms if rooms is not None else _quest_rooms(prac)).get(tid) or {})
    leg_s = _quest_session_of(sessions, QUEST_ANSWERS_FROM) if leg and sessions else None
    if leg_s is not None and not (float(leg_s["opens_at"]) <= QUEST_ANSWERS_FROM):
        leg_s = None
    per = {s["id"]: {"lines": [], "led": []} for s in sessions}
    for a in lines:
        s = _quest_session_of(sessions, a.get("ts", 0), a.get("session"))
        if s is not None:
            per[s["id"]]["lines"].append(a)
    for e in led:
        s = _quest_session_of(sessions, e.get("ts", 0))
        if s is not None:
            per[s["id"]]["led"].append(e)
    taken = [s for s in sessions if per[s["id"]]["lines"] or per[s["id"]]["led"] or (leg_s is not None and s["id"] == leg_s["id"])]
    puzzles = _quest_puzzles(qs, mod)
    runs = prac.runs(user)
    first = {}            # puzzle -> when it was first cleared (only that clear pays XP), whatever session it was in
    for e in led:
        if e["sid"] not in first or float(e["ts"]) < first[e["sid"]]:
            first[e["sid"]] = float(e["ts"])
    attempts, built, out = [], [], None
    for n, s in enumerate(taken, 1):
        p = per[s["id"]]
        is_leg = leg_s is not None and s["id"] == leg_s["id"]
        qrows, xp = [], 0
        for e in p["led"]:
            if abs(float(e["ts"]) - first.get(e["sid"], -1.0)) < 1e-6:
                xp += prac.first_clear_xp(int(e.get("base", 0)), "quest", int(e.get("hints", 0)), bool(e.get("late")), False)
        times = [float(a["ts"]) for a in p["lines"]] + [float(e["ts"]) for e in p["led"]]
        for li, sg, pid in puzzles:
            if only and pid != only:
                continue
            steps = [a for a in p["lines"] if a.get("id") == pid]
            q = {"n": 2 * li + sg, "id": pid, "level": li, "stage": sg, "steps": steps, "legacy": None}
            right = [a for a in steps if a.get("ok")]
            stars = max([int(a.get("stars", 0)) for a in right] or [0])
            solved = bool(right)
            early = []
            if is_leg and pid in leg:
                r = leg[pid]
                # runs.json keeps every wrong check's reason ("kind: message", cut at 160), over every set of values;
                # the wrong checks stored since are taken off, what is left was never stored
                reasons = {k: int(v) for k, v in (r.get("fails") or {}).items() if int(v) > 0}
                for a in lines:
                    if a.get("id") == pid and not a.get("ok") and float(a.get("ts", 0)) <= float(leg_d.get("taken_at", 0)):
                        m = a.get("msg") or ""
                        for k in list(reasons):
                            rest = k.split(": ", 1)[-1]
                            if rest == m or k == m + ": " or (len(k) >= 160 and m.startswith(rest)):
                                reasons[k] -= 1
                                if reasons[k] <= 0:
                                    del reasons[k]
                                break
                early = [e for e in p["led"] if e.get("sid") == pid and float(e.get("ts", 0)) < QUEST_ANSWERS_FROM
                         and not any(a.get("ok") and abs(float(a.get("ts", 0)) - float(e["ts"])) < 2 for a in steps)]   # a solve with no stored line
                q["legacy"] = {"not_stored": sum(reasons.values()),
                               "reasons": sorted(([k.split(": ", 1)[-1] or k, int(v)] for k, v in reasons.items()), key=lambda x: -x[1]),
                               "solved_ts": early[0]["ts"] if early else None, "stars": int(early[0].get("stars", 0)) if early else 0,
                               "hint": bool(r.get("hint"))}
                if early:
                    solved = True
                    stars = max(stars, int(r.get("best") or 0), int(early[0].get("stars", 0)))
                elif solved:
                    stars = max(stars, int(r.get("best") or 0))
                if not q["legacy"]["not_stored"] and not early:
                    q["legacy"] = None
            if solved:
                q["state"] = "correct"
            elif steps or (q["legacy"] and q["legacy"]["not_stored"]):
                q["state"] = "incorrect"
            else:
                q["state"] = "none"
            q["_solved_ts"] = min([float(a["ts"]) for a in right] + [float(e["ts"]) for e in early]) if solved else None
            q["stars"] = stars
            q["hint"] = any(a.get("hint") for a in steps) or bool(q["legacy"] and q["legacy"]["hint"])
            q["late"] = any(a.get("late") for a in right)
            qrows.append(q)
        if is_leg:
            times += [float(r["started"]) for r in leg.values() if r.get("started") and float(r["started"]) >= float(s["opens_at"])]
        built.append((s, {"n": n, "session": s["id"], "name": s["name"], "periods": s["periods"], "next": s["next"], "opens_at": s["opens_at"],
                          "closes_at": s.get("closes_at"), "late_until": s.get("late_until"), "state": "in progress" if s["live"] else "finished",
                          "max_stars": 3 * len(puzzles) if not only else 3, "total": len(puzzles) if not only else 1, "xp": xp,
                          "started": min(times) if times else None, "last": max(times) if times else None}, qrows))
    # each attempt builds on the earlier ones (as in Moodle): a puzzle solved in another session before this one first
    # opened counts here too, with its stars. A session reopened later does not lend its new solves to the ones between.
    for s, a_row, qrows in built:
        for q in qrows:
            if q["state"] == "correct":
                continue
            prior = [(q2["stars"], a2["n"]) for s2, a2, rows2 in built if s2 is not s for q2 in rows2
                     if q2["id"] == q["id"] and q2["_solved_ts"] is not None and q2["_solved_ts"] < s["opens_at"]]
            if prior:
                best, from_n = max(prior)
                q["carried_from"] = from_n
                q["state"] = "carried" if q["state"] == "none" else q["state"]
                q["stars"] = max(q["stars"], best)
        a_row["stars"] = sum(q["stars"] for q in qrows)
        a_row["cleared"] = sum(1 for q in qrows if q["state"] in ("correct", "carried") or q.get("carried_from"))
        attempts.append(a_row)
    for _s, _a, rows in built:
        for q in rows:
            q.pop("_solved_ts", None)
    if taken:
        dflt = cur_id if cur_id is not None and _quest_find(taken, cur_id) else taken[-1]["id"]   # the session open now, else the latest
        want = float(session) if session is not None else dflt
        out = next(({"attempt": a, "questions": rows} for s, a, rows in built if abs(want - s["id"]) < 0.5), None)

    if out is None:
        return {"attempts": attempts, "attempt": None, "questions": []}
    if not full:   # the board's Results: each puzzle's state and stars only
        return {"attempts": attempts, "attempt": out["attempt"],
                "questions": [{"id": q["id"], "n": q["n"], "state": q["state"], "stars": q["stars"]} for q in out["questions"]]}
    # the puzzles themselves: each set of values a step used (and the one in use now), the explanation and a right answer
    for q in out["questions"]:
        lv, sg = q["level"], q["stage"]
        used = sorted({int(a.get("attempt", 1)) for a in q["steps"]} or {int((runs.get(q["id"]) or {}).get("attempt", 1))})
        q["values"], q["now_values"] = {}, used[-1]
        run = runs.get(q["id"]) or {}
        ra = int(run.get("attempt", 1))   # new values come only after a solve: every set before the one in use was solved
        q["solved_values"] = [att for att in used if att < ra or (att == ra and bool(run.get("solved")))]
        q["now_solved"] = used[-1] in q["solved_values"]
        for att in used:
            st = qs.stage_for(mod, lv, sg, user, att - 1)
            q["values"][str(att)] = qs.public(st)
            if att == used[-1]:
                q["general"] = (st.get("hint") or {}).get("text", "")
                q["right"] = _quest_right_view(qs, st)
        q["level_title"] = mod.LEVELS[lv]["title"]
        q["steps"] = [{"n": k, "ts": a.get("ts"), "ok": bool(a.get("ok")), "stars": int(a.get("stars", 0)), "msg": a.get("msg", ""),
                       "attempt": int(a.get("attempt", 1)), "again": bool(a.get("again")), "hint": bool(a.get("hint")),
                       "late": bool(a.get("late")), "answer": a.get("answer")} for k, a in enumerate(q["steps"], 1)]
    return {"attempts": attempts, "attempt": out["attempt"], "questions": out["questions"], "answers_from": QUEST_ANSWERS_FROM}


def _quest_strip_rights(view):
    if isinstance(view, dict) and view.get("rows") and view.get("kind") in ("predict", "classify"):
        view = dict(view, rows=[{k: v for k, v in r.items() if k != "right"} for r in view["rows"]])
    return view


def _quest_review_for_student(rv, opts, when="closed"):
    """What a student may see of their own attempt, by the room's review options (opts: one column of them). A student
    keeps their values from one session to the next (a session reopened, or a new one), so whatever the column, a right
    answer, the explanation and which parts were wrong show only for values the student has solved: otherwise they would
    give the answer away for the next session (Moodle can show them because a new attempt gets new questions)."""
    for x in rv.get("attempts") or []:
        if not opts["marks"]:
            for k in ("stars", "max_stars", "xp"):
                x.pop(k, None)
    for q in rv.get("questions") or []:
        if not q.get("now_solved"):
            q.pop("right", None)
            q.pop("general", None)
        for s in q.get("steps") or []:
            if s.get("attempt") not in (q.get("solved_values") or []):
                s["answer"] = _quest_strip_rights(s.get("answer"))
        if not opts["right"]:
            q.pop("right", None)
        if not opts["general"]:
            q.pop("general", None)
        if not opts["marks"]:
            q.pop("stars", None)
            if q.get("legacy"):
                q["legacy"].pop("stars", None)
        if not opts["correct"]:
            q["state"] = {"correct": "answered", "incorrect": "answered", "carried": "answered earlier"}.get(q["state"], q["state"])
            if q.get("legacy"):
                q["legacy"].pop("solved_ts", None)
        if not opts["specific"] and q.get("legacy"):
            q["legacy"].pop("reasons", None)
        for s in q.get("steps") or []:
            if not opts["attempt"]:
                s.pop("answer", None)
            elif not opts["correct"]:
                s["answer"] = _quest_strip_rights(s.get("answer"))
            if not opts["correct"]:
                s.pop("ok", None)
            if not opts["marks"]:
                s.pop("stars", None)
            if not opts["specific"]:
                s.pop("msg", None)
    rv["options"] = opts
    return rv


def _quest_progress(prac, qs, mod, user, st=None):
    runs = prac.runs(user)
    st = st or prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    tid, levels = mod.TOPIC["id"], []
    for lv in mod.LEVELS:
        row = {"id": lv["id"], "title": lv["title"], "tag": lv.get("tag", ""), "stages": {}}
        for sg in (1, 2):
            i = qs.sid(tid, lv["id"], sg)
            r = runs.get(i) or {}
            row["stages"][str(sg)] = {"best": int(r.get("best", 0)), "cleared": i in st["cleared"], "xp": qs.XP[sg],
                                      "started": bool(r.get("attempt"))}
        levels.append(row)
    return levels


def _quest_run_view(qs, run, now):
    left = max(0.0, float(run.get("wait_until", 0)) - now)
    return {"attempt": int(run.get("attempt", 1)), "hint": bool(run.get("hint")), "wrong": int(run.get("wrong", 0)),
            "checks": int(run.get("checks", 0)), "best": int(run.get("best", 0)), "wait_s": round(left, 1)}


# Individual tests share the quiz gateway and login, but never the XP ledger.
def _test_rooms():
    try:
        import testrooms
        return testrooms
    except ImportError:
        return None   # existing installations can still run games before the upgrade


def _test_sessions(user=None):
    tests = _test_rooms()
    return tests.sessions(user) if tests else []


@app.route("/api/practice/tests/<action>", methods=["POST"])
@auth_required
def route_practice_tests(action):
    common, prac = _practice_mods()
    tests = _test_rooms() if prac else None
    if not tests:
        return jsonify(error="Test mode is not installed."), 503
    user, err = _practice_target()
    if err:
        return jsonify(error=err[0]), err[1]
    try:
        data = tests.student(common, _quiz_gate, _practice_open, user, _practice_body(), action)
        return jsonify(data), 200, {"Cache-Control": "no-store"}
    except tests.Refused as exc:
        return jsonify(error=str(exc)), exc.status


@app.route("/api/admin/practice/tests/<action>", methods=["POST"])
@admin_required
def route_admin_practice_tests(action):
    common, prac = _practice_mods()
    tests = _test_rooms() if prac else None
    if not tests:
        return jsonify(error="Install the test module and private bank on the course server."), 503
    roster = {v["user"]: dict(id=k, name=v["name"]) for k, v in sorted(STUDENTS.items())}
    try:
        data = tests.instructor(roster, request._session["username"], _practice_body(), action)
        return jsonify(data), 200, {"Cache-Control": "no-store"}
    except tests.Refused as exc:
        return jsonify(error=str(exc)), exc.status


@app.route("/api/practice/quests")
@auth_required
def route_practice_quests():
    """Every quiz room with its schedule and the student's progress, for quiz-rooms.html."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"quests": []})
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    now = time.time()
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    out = []
    ledger, rooms = prac.ledger(), _quest_rooms(prac)
    for tid, mod in qs.catalog().items():
        lv = _quest_progress(prac, qs, mod, user, st)
        when = "open" if qs.room_state(tid, now)["state"] in ("open", "late") else "closed"
        opts = _quest_review_options(prac, tid, rooms)[when]
        attempts = _quest_review_for_student(_quest_review(prac, qs, mod, user, now, full=False, ledger=ledger, rooms=rooms), opts, when)["attempts"]
        done = sum(1 for x in lv for s in x["stages"].values() if s["cleared"])
        xp = sum(s["xp"] for x in lv for s in x["stages"].values() if s["cleared"])
        row = {"id": tid, "title": mod.TOPIC["title"], "lecture": mod.TOPIC.get("lecture", ""), "page": mod.TOPIC["page"],
               "schedule": _quest_schedule_view(qs.room_state(tid, now)), "closed_why": _quest_closed(common, qs, tid, now), "cleared": done,
               "total": 2 * len(lv), "levels": len(lv), "stars": sum(s["best"] for x in lv for s in x["stages"].values()),
               "max_stars": 6 * len(lv), "attempts": attempts}
        if mod.TOPIC.get("kind") == "escape":   # an escape room: locks opened (by any team this student was in), no stars
            locks = getattr(mod, "LOCKS", [])
            row.update(kind="escape", levels=len(locks), total=len(locks), stars=None, max_stars=None, attempts=[],
                       cleared=sum(1 for l in locks if "quest-%s-%s" % (tid, l["id"]) in st["cleared"]))
        elif mod.TOPIC.get("kind") == "playground":   # a playground: missions, in the student's own terminal or on the page; no stars
            row.update(kind="playground", terminal=hasattr(mod, "WORKSPACE"), levels=len(mod.MISSIONS), total=len(mod.MISSIONS), stars=None, max_stars=None, attempts=[],
                       cleared=sum(1 for m in mod.MISSIONS if "quest-%s-%s" % (tid, m["id"]) in st["cleared"]))
        out.append(row)
    return jsonify({"quests": out, "tests": _test_sessions(user), "now": now, "me": {"id": _USER_TO_SID.get(user, ""), "user": user}})


@app.route("/api/practice/quest")
@auth_required
def route_practice_quest():
    common, prac, qs, user, mod, _l, _s, err = _quest_target(need_stage=False)
    if err:
        return err
    tid = mod.TOPIC["id"]
    entries, allm, profs = prac.ledger(), prac.all_metas(), prac.profiles()
    profile, st = _practice_profile(prac, user, entries, allm, profs)
    room = prac.runs(user).get(qs.room_sid(tid)) or {}
    p = profs.get(user) or {}
    now = time.time()
    return jsonify({"topic": dict(mod.TOPIC), "levels": _quest_progress(prac, qs, mod, user, st), "schedule": _quest_schedule_view(qs.room_state(tid, now)),
                    "closed_why": _quest_closed(common, qs, tid, now), "now": now, "profile": {k: profile[k] for k in ("xp", "rank", "next", "week")},
                    "room": {"open": bool(room.get("open")), "attempt": int(room.get("attempt", 0))},
                    "me": {"id": _USER_TO_SID[user], "nick": p.get("nick", "")},
                    "rules": {"waits": list(qs.WAITS), "xp": qs.XP, "late_share": prac.LATE_SHARE, "hint_share": prac.HINT_SHARE[1]}})


@app.route("/api/practice/quest/enter", methods=["POST"])
@auth_required
def route_practice_quest_enter():
    common, prac, qs, user, mod, _l, _s, err = _quest_target(need_stage=False)
    if err:
        return err
    why = _quest_closed(common, qs, mod.TOPIC["id"])
    if why:
        return jsonify({"error": why}), 409
    rid = qs.room_sid(mod.TOPIC["id"])
    with prac.locked():
        runs = prac.runs(user)
        room = runs.get(rid) or {}
        room.update(attempt=int(room.get("attempt", 0)) + 1, open=True, entered=time.time())
        runs[rid] = room
        prac.save_runs(user, runs)
    return jsonify({"room": {"open": True, "attempt": room["attempt"]}})


@app.route("/api/practice/quest/leave", methods=["POST"])
@auth_required
def route_practice_quest_leave():
    common, prac, qs, user, mod, _l, _s, err = _quest_target(need_stage=False)
    if err:
        return err
    rid = qs.room_sid(mod.TOPIC["id"])
    with prac.locked():
        runs = prac.runs(user)
        if rid in runs:
            runs[rid]["open"] = False
            prac.save_runs(user, runs)
    return jsonify({"ok": True})


@app.route("/api/practice/quest/ticket", methods=["POST"])
@auth_required
def route_practice_quest_ticket():
    """A quiz socket for the room (no shell): the gateway holds the lock and the heartbeat that _quiz_gate reads."""
    common, prac, qs, user, mod, _l, _s, err = _quest_target(need_stage=False)
    if err:
        return err
    why = _quest_closed(common, qs, mod.TOPIC["id"])
    if why:
        return jsonify({"error": why}), 409
    rid = qs.room_sid(mod.TOPIC["id"])
    room = prac.runs(user).get(rid) or {}
    if not room.get("open"):
        return jsonify({"error": "Enter the room first."}), 409
    try:
        ticket = common.make_ticket(user, common.PRACTICE_ID, extra={"s": rid, "a": int(room["attempt"]), "k": "quiz"})
    except (OSError, ValueError) as exc:
        print("[practice] quest ticket:", exc, flush=True)
        return jsonify({"error": "The practice room is not ready (ticket key)."}), 503
    return jsonify({"ticket": ticket, "url": (common.load_practice() or {}).get("gateway_url", ""), "ttl": common.TICKET_TTL})


def _quest_room_gate(common, prac, qs, user, tid, now):
    room = prac.runs(user).get(qs.room_sid(tid)) or {}
    if not room.get("open"):
        return {"why": "room", "left": 0, "message": "Enter the room first."}
    return _quiz_gate(common, user, qs.room_sid(tid), room, now)


@app.route("/api/practice/quest/stage", methods=["POST"])
@auth_required
def route_practice_quest_stage():
    """A stage's puzzle with the student's own values (remix: new values, once the stage is solved)."""
    common, prac, qs, user, mod, level, stage, err = _quest_target()
    if err:
        return err
    tid = mod.TOPIC["id"]
    why = _quest_closed(common, qs, tid)
    if why:
        return jsonify({"error": why}), 409
    i = qs.sid(tid, mod.LEVELS[level]["id"], stage)
    now = time.time()
    with prac.locked():
        runs = prac.runs(user)
        r = runs.get(i) or {}
        if _practice_body().get("remix"):
            if not r.get("best"):
                return jsonify({"error": "Solve it first: new values come after a solve."}), 409
            r = {"attempt": int(r.get("attempt", 1)) + 1, "best": int(r.get("best", 0)), "fails": r.get("fails", {})}
        if not r.get("attempt"):
            r.update(attempt=1, started=now)
        runs[i] = r
        runs.setdefault(qs.room_sid(tid), {}).update(at=i, at_ts=now)   # the puzzle open now, for the board's Live table
        prac.save_runs(user, runs)
    st = qs.stage_for(mod, level, stage, user, int(r["attempt"]) - 1)
    return jsonify({"id": i, "stage": qs.public(st), "run": _quest_run_view(qs, r, now)})


@app.route("/api/practice/quest/hint", methods=["POST"])
@auth_required
def route_practice_quest_hint():
    common, prac, qs, user, mod, level, stage, err = _quest_target()
    if err:
        return err
    tid = mod.TOPIC["id"]
    now = time.time()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    gate = _quest_room_gate(common, prac, qs, user, tid, now)
    if gate:
        return jsonify({"error": gate["message"], "gate": gate}), 423
    i = qs.sid(tid, mod.LEVELS[level]["id"], stage)
    with prac.locked():
        runs = prac.runs(user)
        r = runs.get(i)
        if not r:
            return jsonify({"error": "Open the stage first."}), 409
        r["hint"] = True
        runs[i] = r
        prac.save_runs(user, runs)
    st = qs.stage_for(mod, level, stage, user, int(r["attempt"]) - 1)
    return jsonify({"hint": st.get("hint") or {"text": ""}, "run": _quest_run_view(qs, r, now)})


@app.route("/api/practice/quest/check", methods=["POST"])
@auth_required
def route_practice_quest_check():
    common, prac, qs, user, mod, level, stage, err = _quest_target()
    if err:
        return err
    tid = mod.TOPIC["id"]
    now = time.time()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    gate = _quest_room_gate(common, prac, qs, user, tid, now)
    if gate:
        return jsonify({"error": gate["message"], "gate": gate}), 423
    i = qs.sid(tid, mod.LEVELS[level]["id"], stage)
    metas = prac.all_metas()
    award = None
    _quest_legacy(prac)   # the counts kept before answers were stored, copied before this check adds to them
    with prac.locked():
        runs = prac.runs(user)
        r = runs.get(i)
        if not r:
            return jsonify({"error": "Open the stage first."}), 409
        left = float(r.get("wait_until", 0)) - now
        if left > 0:
            return jsonify({"error": "Think first: wait %d s." % math.ceil(left), "run": _quest_run_view(qs, r, now)}), 429
        st = qs.stage_for(mod, level, stage, user, int(r["attempt"]) - 1)
        try:
            res = qs.verify(st, _practice_body().get("answer"))
        except ValueError as e:
            return jsonify({"error": "That answer cannot be read (%s)." % e}), 400
        if res.get("kind") == "invalid":
            return jsonify({"result": res, "run": _quest_run_view(qs, r, now)})
        r["checks"] = int(r.get("checks", 0)) + 1
        again = bool(res["ok"] and r.get("solved"))
        if res["ok"] and r.get("solved"):
            # solved before with these values: nothing new for the ledger (a check again must not add a line each time)
            res["stars"] = qs.stars(st, r, res.get("tiles", 0))
            r["best"] = max(int(r.get("best", 0)), res["stars"])
            award = {"xp": 0, "first": False, "rank_up": False, "late": False}
        elif res["ok"]:
            stars = qs.stars(st, r, res.get("tiles", 0))
            r["best"] = max(int(r.get("best", 0)), stars)
            r["solved"] = now
            res["stars"] = stars
            entries = prac.ledger()
            before = prac.standings(entries, metas).get(user) or prac.empty_standing()
            first = i not in before["cleared"]
            e = qs.clear_entry(user, metas[i], r, qs.room_state(tid, now)["late"], now)
            prac.append_ledger(e)
            after = prac.standings(prac.ledger(), metas)[user]
            ri0, ri1 = prac.rank_of(before), prac.rank_of(after)
            gained = after["xp"] - before["xp"]
            award = {"xp": gained, "total": after["xp"], "first": first, "rank": prac.RANKS[ri1][0], "rank_up": ri1 > ri0,
                     "late": bool(e["late"])}
        else:
            r["wrong"] = int(r.get("wrong", 0)) + 1
            r["wait_until"] = now + qs.wait_after(r["wrong"])
            k = (res.get("kind") or "") + ": " + (res.get("msg") or "")
            fails = r.get("fails") or {}
            fails[k[:160]] = int(fails.get(k[:160], 0)) + 1
            r["fails"] = fails
        runs[i] = r
        msg = "" if res["ok"] else (res.get("msg") or res.get("kind") or "")[:200]
        runs.setdefault(qs.room_sid(tid), {}).update(last={"id": i, "ok": bool(res["ok"]), "msg": msg, "ts": round(now, 1),
                                                          "stars": int(res.get("stars", 0)) if res["ok"] else 0})
        prac.save_runs(user, runs)
        raw = _quest_raw(qs, st, _practice_body().get("answer"))
        keep = True
        if again:   # a solved puzzle checked again (no wait on it): kept unless it repeats the last answer, up to a cap
            prev = [a for a in _quest_answers(prac, user) if a.get("id") == i and int(a.get("attempt", 1)) == int(r.get("attempt", 1))]
            keep = not (prev and prev[-1].get("raw") == raw) and sum(1 for a in prev if a.get("again")) < QUEST_AGAIN_CAP
        if keep:
            sess_id = _quest_current_id(prac, qs, tid, now)
            rec = {"id": i, "level": level, "stage": stage, "attempt": int(r.get("attempt", 1)), "ts": round(now, 1),
                   "ok": bool(res["ok"]), "stars": int(res.get("stars", 0)) if res["ok"] else 0,
                   "msg": "" if res["ok"] else (res.get("msg") or res.get("kind") or "")[:200], "hint": bool(r.get("hint")),
                   "late": bool(award and award.get("late")), "answer": _quest_answer_view(qs, st, _practice_body().get("answer")),
                   "raw": raw, "session": sess_id}
            if again:
                rec["again"] = True
            _quest_record_answer(prac, user, rec)
    return jsonify({"result": res, "award": award, "run": _quest_run_view(qs, r, now)})


@app.route("/api/admin/practice/quests")
@admin_required
def route_admin_practice_quests():
    """The quiz board: each room's schedule, who is in it, every student's stars, and each puzzle's numbers."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"quests": [], "errors": ["quests.py not loaded"]})
    now = time.time()
    out = []
    for tid, mod in qs.catalog().items():
        rid = qs.room_sid(tid)
        stages = [(lv["id"], sg, qs.sid(tid, lv["id"], sg)) for lv in mod.LEVELS for sg in (1, 2)]
        play = list(getattr(mod, "MISSIONS", [])) if mod.TOPIC.get("kind") == "playground" else []   # a playground room's missions
        socket = {rid} | ({mod.WORKSPACE.META["id"]} if play and hasattr(mod, "WORKSPACE") else set())   # its socket may be a terminal
        stats = {i: {"started": 0, "solved": 0, "wrong": 0, "hints": 0, "fails": {}} for _l, _s, i in stages}
        students = []
        for sid_student, info in sorted(STUDENTS.items()):
            user = info["user"]
            runs = prac.runs(user)
            room = runs.get(rid) or {}
            row = {"id": sid_student, "name": info["name"], "user": user, "stars": {}, "connected": False, "locked": False, "current": "",
                   "at": room.get("at", ""), "at_ts": room.get("at_ts"), "last": room.get("last"), "last_seen": None, "lock_left": 0,
                   "lock_wait": False, "in_room": bool(room.get("open"))}
            for _l, _s, i in stages:
                r = runs.get(i)
                if not r:
                    continue
                s = stats[i]
                s["started"] += 1
                s["solved"] += 1 if r.get("best") else 0
                s["wrong"] += int(r.get("wrong", 0))
                s["hints"] += 1 if r.get("hint") else 0
                for k, n in (r.get("fails") or {}).items():
                    s["fails"][k] = s["fails"].get(k, 0) + n
                row["stars"][i] = int(r.get("best", 0))
                if not r.get("best"):
                    row["current"] = i
            if play:
                import playground   # in server/practice, on the path since _quest_mods()
                got = playground.board(room.get("play"))
                row["missions"] = {k: {"done": bool(x.get("done")), "hints": int(x.get("hints", 0)), "wrong": int(x.get("wrong", 0))} for k, x in got.items()}
                row["current"] = row["at"]
            status = common.read_json(common.room_dir(user, "practice") / "status.json", {}) or {}
            if status.get("scenario") in socket:
                row["connected"] = bool(status.get("connected")) and now - float(status.get("last_seen", 0)) < 20
                row["last_seen"] = status.get("last_seen")
                lock = common.read_lock(user, common.PRACTICE_ID, "practice")
                row["locked"] = bool(lock.get("locked"))
                row["lock_left"] = common.lock_left(lock)
                row["lock_wait"] = lock.get("mode") == "wait"
            recent = max(float(row["last_seen"] or 0), float(row["at_ts"] or 0), float((row["last"] or {}).get("ts") or 0))
            row["recent"] = now - recent < 3600
            if row["stars"] or row.get("missions") or row["connected"] or row["recent"]:
                students.append(row)
        puzzles = []
        for lid, sg, i in stages:
            s = stats[i]
            top = sorted(s["fails"].items(), key=lambda x: -x[1])[:1]
            puzzles.append({"id": i, "level": lid, "stage": qs.STAGE_NAME[sg], "started": s["started"], "solved": s["solved"],
                            "wrong_avg": round(s["wrong"] / s["started"], 1) if s["started"] else None, "hints": s["hints"],
                            "top_fail": top[0][0] if top else "", "top_fail_n": top[0][1] if top else 0})
        rooms = _quest_rooms(prac)
        out.append({"id": tid, "title": mod.TOPIC["title"], "lecture": mod.TOPIC.get("lecture", ""), "page": mod.TOPIC["page"],
                    "schedule": qs.room_state(tid, now), "kind": mod.TOPIC.get("kind", "quest"), "levels": [{"id": lv["id"], "title": lv["title"]} for lv in mod.LEVELS],
                    "puzzles": puzzles, "missions": [{"id": m["id"], "n": m["n"], "title": m["title"]} for m in play], "students": students, "sessions": _quest_sessions_count(prac, qs, mod, now, rooms),
                    "review": _quest_review_options(prac, tid, rooms)})
    _quest_legacy(prac)
    return jsonify({"quests": out, "tests": _test_sessions(), "errors": qs.errors(), "now": now})


@app.route("/api/admin/practice/quests/answers")
@admin_required
def route_admin_practice_quests_answers():
    """The answers students sent in a quiz room, for the quiz board: ?topic=&student=<id> (every check of one student) or
    ?topic=&puzzle=<exercise id> (every student's checks of one puzzle). Newest first."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    tid = request.args.get("topic", "")
    mod = qs.catalog().get(tid)
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    student, puzzle = request.args.get("student", ""), request.args.get("puzzle", "")
    if student and student not in STUDENTS:
        return jsonify({"error": "Unknown student."}), 404
    who = [(student, STUDENTS[student])] if student else sorted(STUDENTS.items())
    titles = {qs.sid(tid, lv["id"], sg): {"level": i + 1, "title": lv["title"], "stage": qs.STAGE_NAME[sg]}
              for i, lv in enumerate(mod.LEVELS) for sg in (1, 2)}
    out = []
    for sid_student, info in who:
        for a in _quest_answers(prac, info["user"]):
            if a.get("id") not in titles or (puzzle and a["id"] != puzzle):
                continue
            out.append(dict({k: v for k, v in a.items() if k != "raw"}, student=sid_student, name=info["name"], **titles[a["id"]]))   # raw: for the view only
    out.sort(key=lambda a: -float(a.get("ts", 0)))
    earlier = []   # one student: what runs.json kept before answers were stored (the reasons wrong checks were given)
    if student:
        runs = prac.runs(STUDENTS[student]["user"])
        for i, t in titles.items():
            r = runs.get(i) or {}
            if r.get("fails") or r.get("checks"):
                earlier.append(dict(t, id=i, checks=int(r.get("checks", 0)), wrong=int(r.get("wrong", 0)), best=int(r.get("best", 0)),
                                    hint=bool(r.get("hint")), fails=sorted(((k, int(n)) for k, n in (r.get("fails") or {}).items()), key=lambda x: -x[1])))
        earlier.sort(key=lambda e: (e["level"], e["stage"] != "try"))
    return jsonify({"answers": out[:500], "total": len(out), "puzzles": titles, "earlier": earlier})


@app.route("/api/admin/practice/quests/view")
@admin_required
def route_admin_practice_quests_view():
    """A student's screen, read-only (semaphore-quest.html?view=): ?topic=&student=<id>&puzzle=<exercise id>[&at=<ts>].
    The puzzle with the student's own values for the chosen stored check (the latest when at is not given), the answer
    they sent, so the page can place it, and the list of their checks on that puzzle. With no stored check: the puzzle
    as they have it now, and no answer."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    tid = request.args.get("topic", "")
    mod = qs.catalog().get(tid)
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    student, puzzle = request.args.get("student", ""), request.args.get("puzzle", "")
    if student not in STUDENTS:
        return jsonify({"error": "Unknown student."}), 404
    where = {qs.sid(tid, lv["id"], sg): (li, sg) for li, lv in enumerate(mod.LEVELS) for sg in (1, 2)}
    user = STUDENTS[student]["user"]
    runs = prac.runs(user)
    if puzzle not in where:   # no puzzle given: the one open now, or the last one checked
        room = runs.get(qs.room_sid(tid)) or {}
        puzzle = room.get("at") or (room.get("last") or {}).get("id") or ""
        if puzzle not in where:
            return jsonify({"error": "This student has not opened a puzzle in this room yet."}), 404
    level, stage = where[puzzle]
    checks = sorted((a for a in _quest_answers(prac, user) if a.get("id") == puzzle), key=lambda a: float(a.get("ts", 0)))
    rec = None
    if checks:
        try:
            at = float(request.args.get("at", ""))
            rec = min(checks, key=lambda a: abs(float(a.get("ts", 0)) - at))
        except ValueError:
            rec = checks[-1]
    run = runs.get(puzzle) or {}
    attempt = int(rec.get("attempt", 1)) if rec else int(run.get("attempt", 1))
    st = qs.stage_for(mod, level, stage, user, attempt - 1)
    raw = None
    if rec:
        raw = rec.get("raw") or _quest_raw_from_view(qs, st, rec.get("answer"))
    now = time.time()
    return jsonify({"student": {"id": student, "name": STUDENTS[student]["name"]}, "puzzle": puzzle, "level": level, "stage": stage,
                    "title": mod.LEVELS[level]["title"], "attempt": attempt, "public": qs.public(st), "answer": raw,
                    "record": {k: rec.get(k) for k in ("ts", "ok", "stars", "msg", "hint", "late", "attempt")} if rec else None,
                    "checks": [{"ts": a.get("ts"), "ok": bool(a.get("ok")), "attempt": a.get("attempt")} for a in checks],
                    "levels": _quest_progress(prac, qs, mod, user), "run": _quest_run_view(qs, run, now), "now": now})


def _quest_room_info(mod):
    return {"id": mod.TOPIC["id"], "title": mod.TOPIC["title"], "lecture": mod.TOPIC.get("lecture", ""), "page": mod.TOPIC["page"],
            "levels": [{"id": lv["id"], "title": lv["title"]} for lv in mod.LEVELS]}


def _quest_session_arg():
    try:
        v = request.args.get("session", "")
        return float(v) if v else None
    except ValueError:
        return None


def _quest_sessions_view(prac, qs, tid, now, rooms=None, future=False):
    """The sessions, oldest first, numbered: state open (a period running), reopens (a period to come), closed, or
    scheduled (none begun yet: only with future=True); current: the room's window belongs to it."""
    rooms = rooms if rooms is not None else _quest_rooms(prac)
    ss, cur = _quest_log_of(qs, tid, rooms.get(tid) or {})
    begun = {s["id"]: s for s in _quest_sessions(prac, qs, tid, now, rooms)}
    out, k = [], 0
    for s in ss:
        b = begun.get(s["id"])
        if b is None and not future:
            continue
        k += 1 if b is not None else 0
        if b is None:
            v = dict(s, n=None, state="scheduled", live=False, opens_at=float(s["periods"][0]["opens_at"]), closes_at=s["periods"][-1].get("closes_at"),
                     late_until=s["periods"][-1].get("late_until"), next=s["periods"][0], all_periods=s["periods"])
        else:
            v = dict(b, n=k, state="open" if b["live"] else "reopens" if b["next"] else "closed", all_periods=s["periods"])
        v["current"] = cur is not None and abs(cur - s["id"]) < 0.5
        out.append(v)
    return out


def _quest_sessions_count(prac, qs, mod, now, rooms):
    """The board's list of sessions, each with how many students took part in it."""
    ss = _quest_sessions_view(prac, qs, mod.TOPIC["id"], now, rooms, future=True)
    ledger, took = prac.ledger(), {}
    for info in STUDENTS.values():
        if mod.TOPIC.get("kind") == "playground":   # the sessions in which the student entered the room
            for x in ((prac.runs(info["user"]).get(qs.room_sid(mod.TOPIC["id"])) or {}).get("play") or {}).get("sessions", []):
                took[x] = took.get(x, 0) + 1
            continue
        for a in _quest_review(prac, qs, mod, info["user"], now, full=False, ledger=ledger, rooms=rooms)["attempts"]:
            took[a["session"]] = took.get(a["session"], 0) + 1
    for s in ss:
        s["students"] = took.get(s["id"], 0)
    return ss


def _quest_default_session(sessions):
    """The session the board and the reviews show first: the one the room's window belongs to, else the latest."""
    return next((x for x in sessions if x.get("current")), sessions[-1] if sessions else None)


@app.route("/api/practice/quests/review")
@auth_required
def route_practice_quests_review():
    """A student's own attempt in a quiz room (quiz-review.html): ?topic=&session=<opening id, or none for the latest>.
    Only what the room's review options allow now (one column while the room is open, the other after it closes)."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    mod = qs.catalog().get(request.args.get("topic", ""))
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    tid, now = mod.TOPIC["id"], time.time()
    rooms = _quest_rooms(prac)
    when = "open" if qs.room_state(tid, now)["state"] in ("open", "late") else "closed"
    rv = _quest_review(prac, qs, mod, user, now, session=_quest_session_arg(), rooms=rooms)
    rv = _quest_review_for_student(rv, _quest_review_options(prac, tid, rooms)[when], when)
    sid_student = _USER_TO_SID[user]
    return jsonify(dict(rv, student={"id": sid_student, "name": STUDENTS[sid_student]["name"]}, room=_quest_room_info(mod),
                        when=when, teacher=False, now=now))


@app.route("/api/admin/practice/quests/review")
@admin_required
def route_admin_practice_quests_review():
    """One student's attempt in full, for the instructor (quiz-review.html?student=): ?topic=&student=<id>&session=."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    mod = qs.catalog().get(request.args.get("topic", ""))
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    student = request.args.get("student", "")
    if student not in STUDENTS:
        return jsonify({"error": "Unknown student."}), 404
    tid, now = mod.TOPIC["id"], time.time()
    rooms = _quest_rooms(prac)
    rv = _quest_review(prac, qs, mod, STUDENTS[student]["user"], now, session=_quest_session_arg(), rooms=rooms)
    rv["options"] = {k: True for k in QUEST_REVIEW_ITEMS}
    return jsonify(dict(rv, student={"id": student, "name": STUDENTS[student]["name"]}, room=_quest_room_info(mod),
                        sessions=_quest_sessions_view(prac, qs, tid, now, rooms), teacher=True, now=now))


@app.route("/api/admin/practice/quests/results")
@admin_required
def route_admin_practice_quests_results():
    """The quiz board's Results, like Moodle's grades report: one row per student who took part in an opening of the
    room (?topic=&session=; the latest opening when none is given), with each puzzle's state and stars."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    mod = qs.catalog().get(request.args.get("topic", ""))
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    tid, now = mod.TOPIC["id"], time.time()
    rooms, ledger = _quest_rooms(prac), prac.ledger()
    sessions = _quest_sessions_view(prac, qs, tid, now, rooms)
    want = _quest_session_arg()
    s = next((x for x in sessions if want is not None and abs(x["id"] - want) < 0.5), None) or _quest_default_session(sessions)
    rows = []
    if s is not None:
        for sid_student, info in sorted(STUDENTS.items()):
            rv = _quest_review(prac, qs, mod, info["user"], now, session=s["id"], full=False, ledger=ledger, rooms=rooms)
            if rv["attempt"] and abs(rv["attempt"]["session"] - s["id"]) < 0.5:
                rows.append(dict(rv["attempt"], student=sid_student, name=STUDENTS[sid_student]["name"], attempts=len(rv["attempts"]),
                                 puzzles=rv["questions"]))
    return jsonify({"room": _quest_room_info(mod), "sessions": sessions, "session": s["id"] if s else None, "rows": rows,
                    "students": len(STUDENTS), "now": now})


@app.route("/api/admin/practice/quests/responses")
@admin_required
def route_admin_practice_quests_responses():
    """Every student's response to one puzzle in one opening, like Moodle's responses report:
    ?topic=&puzzle=<exercise id>&session=."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    mod = qs.catalog().get(request.args.get("topic", ""))
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    tid, now = mod.TOPIC["id"], time.time()
    puzzle = request.args.get("puzzle", "")
    if puzzle not in {pid for _l, _s, pid in _quest_puzzles(qs, mod)}:
        return jsonify({"error": "Unknown puzzle."}), 404
    rooms, ledger = _quest_rooms(prac), prac.ledger()
    sessions = _quest_sessions_view(prac, qs, tid, now, rooms)
    want = _quest_session_arg()
    s = next((x for x in sessions if want is not None and abs(x["id"] - want) < 0.5), None) or _quest_default_session(sessions)
    rows = []
    if s is not None:
        for sid_student, info in sorted(STUDENTS.items()):
            rv = _quest_review(prac, qs, mod, info["user"], now, session=s["id"], only=puzzle, ledger=ledger, rooms=rooms)
            if rv["attempt"] and abs(rv["attempt"]["session"] - s["id"]) < 0.5 and rv["questions"]:
                rows.append({"student": sid_student, "name": STUDENTS[sid_student]["name"], "attempt": rv["attempt"]["n"],
                             "question": rv["questions"][0]})
    return jsonify({"room": _quest_room_info(mod), "sessions": sessions, "session": s["id"] if s else None, "puzzle": puzzle,
                    "rows": rows, "now": now})


@app.route("/api/admin/practice/quests/review-options", methods=["POST"])
@admin_required
def route_admin_practice_quests_review_options():
    """What students may see when they review an attempt: {topic, open: {item: bool}, closed: {item: bool}}, items
    attempt, correct, marks, specific, general, right (Moodle's review options)."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    body = _practice_body()
    tid = str(body.get("topic", ""))
    if tid not in qs.catalog():
        return jsonify({"error": "Unknown quest."}), 404
    got = {}
    for w in ("open", "closed"):
        col = body.get(w)
        if not isinstance(col, dict) or any(not isinstance(col.get(k), bool) for k in QUEST_REVIEW_ITEMS):
            return jsonify({"error": "Send every review option as true or false."}), 400
        got[w] = {k: col[k] for k in QUEST_REVIEW_ITEMS}
    with prac.locked():
        rooms = _quest_rooms(prac)
        room = rooms.setdefault(tid, {})
        room.update(review=got, review_by=request._session["username"], review_at=time.time())  # type: ignore
        prac.write_json(_quest_rooms_path(prac), rooms)
    return jsonify({"review": _quest_review_options(prac, tid)})


def _quest_settings_view(prac, qs, mod, now):
    tid = mod.TOPIC["id"]
    rooms = _quest_rooms(prac)
    return {"room": _quest_room_info(mod), "schedule": qs.room_state(tid, now), "sessions": _quest_sessions_view(prac, qs, tid, now, rooms, future=True),
            "review": _quest_review_options(prac, tid, rooms), "rules": {"waits": list(qs.WAITS), "xp": qs.XP, "late_share": prac.LATE_SHARE,
            "hint_share": prac.HINT_SHARE[1]}, "now": now}


@app.route("/api/admin/practice/quests/settings", methods=["GET", "POST"])
@admin_required
def route_admin_practice_quests_settings():
    """A quiz room's settings, like a Moodle quiz's (quiz-settings.html). GET ?topic=. POST {topic, session: "new" or a
    session id, name, timing: {opens_at, closes_at, late_until} or null, review: {open: {...}, closed: {...}} or null}.
    Times on an existing session reopen it or change its window: students carry on the same attempt. A new session
    needs times: it is a new attempt. Nothing is saved when a part is refused."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    body = _practice_body() if request.method == "POST" else {}
    mod = qs.catalog().get(str(body.get("topic") or request.args.get("topic", "")))
    if not mod:
        return jsonify({"error": "Unknown quest."}), 404
    tid = mod.TOPIC["id"]
    if request.method == "GET":
        return jsonify(_quest_settings_view(prac, qs, mod, time.time()))
    target, name, timing, review = body.get("session"), body.get("name"), body.get("timing"), body.get("review")
    if name is not None and not isinstance(name, str):
        return jsonify({"error": "The name is text."}), 400
    if review is not None:
        if not isinstance(review, dict) or any(not isinstance(review.get(w), dict) or any(not isinstance(review[w].get(k), bool) for k in QUEST_REVIEW_ITEMS)
                                               for w in ("open", "closed")):
            return jsonify({"error": "Send every review option as true or false."}), 400
    if timing is not None and not isinstance(timing, dict):
        return jsonify({"error": "timing is {opens_at, closes_at, late_until}."}), 400
    if target == "new" and not timing:
        return jsonify({"error": "A new session needs its opening and closing times."}), 400
    with prac.locked():
        now = time.time()
        if target != "new" and not _quest_find(_quest_log_of(qs, tid, _quest_rooms(prac).get(tid) or {})[0], target):
            return jsonify({"error": "There is no such session."}), 404
        if timing:
            old = dict(qs.schedules().get(tid) or {})
            try:
                qs.set_schedule(tid, {k: timing.get(k) for k in ("opens_at", "closes_at", "late_until")}, now, request._session["username"])  # type: ignore
            except ValueError as e:
                return jsonify({"error": str(e)}), 400
            target = _quest_log_schedule(prac, qs, tid, old, now, target=target, name=name)
        elif name is not None:
            _quest_rename(prac, qs, tid, target, name)
        if review is not None:
            rooms = _quest_rooms(prac)
            rooms.setdefault(tid, {}).update(review={w: {k: review[w][k] for k in QUEST_REVIEW_ITEMS} for w in ("open", "closed")},
                                             review_by=request._session["username"], review_at=now)  # type: ignore
            prac.write_json(_quest_rooms_path(prac), rooms)
    return jsonify(dict(_quest_settings_view(prac, qs, mod, time.time()), saved=target))


@app.route("/api/admin/practice/quests/schedule", methods=["POST"])
@admin_required
def route_admin_practice_quests_schedule():
    """Set a quiz room's session: {topic, opens_at, closes_at, late_until} in seconds, or {topic, now: open|close|clear}."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Lecture quests are not installed on this server."}), 503
    body = _practice_body()
    tid = str(body.get("topic", ""))
    if tid not in qs.catalog():
        return jsonify({"error": "Unknown quest."}), 404
    target = body.get("session")
    with prac.locked():
        now = time.time()
        old = dict(qs.schedules().get(tid) or {})
        if target not in (None, "", "new") and not _quest_find(_quest_log_of(qs, tid, _quest_rooms(prac).get(tid) or {})[0], target):
            return jsonify({"error": "There is no such session."}), 404
        try:
            st = qs.set_schedule(tid, {k: v for k, v in body.items() if k != "session"}, now, request._session["username"])  # type: ignore
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
        sid = _quest_log_schedule(prac, qs, tid, old, now, target=target or None)   # a session is an attempt in the review
    return jsonify({"schedule": st, "session": sid})


# ── Escape rooms (server/practice/escape.py): a lecture quest played by teams ──────────────────────────────────────────
# The room page (e.g. lectures/visualizations/seatbot-escape.html?room=seatbot) asks for its team's state, makes or joins
# a team, enters (full screen, a socket to the gateway: the Operator's is the terminal, a partner's has no shell), and
# sends lock answers here. Typed answers are checked here; the terminal locks by the runner, in the Operator's folder.

def _escape_target():
    """(common, prac, qs, esc, user, mod, err)."""
    none = (None,) * 6
    common, prac, qs = _quest_mods()
    esc = None
    if qs:
        import importlib
        try:
            esc = importlib.import_module("escape")
        except Exception as exc:
            print("[practice] escape rooms not loaded:", exc, flush=True)
    if not esc:
        return none + ((jsonify({"error": "Escape rooms are not installed on this server."}), 503),)
    user, err = _practice_target()
    if err:
        return none + ((jsonify({"error": err[0]}), err[1]),)
    src = request.args if request.method == "GET" else _practice_body()
    mod = qs.catalog().get(str(src.get("topic", "")))
    if not mod or not esc.is_escape(mod):
        return none + ((jsonify({"error": "Unknown escape room."}), 404),)
    return common, prac, qs, esc, user, mod, None


def _escape_skey(prac, qs, tid, now):
    """The quiz-board session the teams belong to (a new session starts with no teams)."""
    cur = _quest_current_id(prac, qs, tid, now)
    return "none" if cur is None else str(int(round(float(cur))))


def _escape_values(prac, mod, t):
    return prac.values(mod.WORKSPACE, t["operator"], int(t["attempt"]))


def _escape_name(user):
    sid = _USER_TO_SID.get(user, "")
    return (STUDENTS.get(sid) or {}).get("name") or user


def _escape_gate(common, qs, mod, user, now):
    """The page must hold a live socket to the gateway for this room (the Operator's terminal, or the no-shell socket of
    a partner or of a playground without a terminal), and the practice lock must be off. None when it may go on."""
    st = common.read_json(common.room_dir(user, "practice") / "status.json", {}) or {}
    try:
        fresh = now - float(st.get("last_seen", 0) or 0) <= QUIZ_LIVE_S
    except (TypeError, ValueError):
        fresh = False
    mine = [qs.room_sid(mod.TOPIC["id"])] + ([mod.WORKSPACE.META["id"]] if hasattr(mod, "WORKSPACE") else [])
    if not (st.get("connected") and fresh and st.get("scenario") in mine):
        return {"why": "socket", "left": 0, "message": "This page is not connected to the room. Press “Enter the room” (full screen) first."}
    lock = common.read_lock(user, common.PRACTICE_ID, "practice")
    if lock.get("locked"):
        return {"why": "locked", "left": common.lock_left(lock), "message": "The room is locked: you left full screen. Wait for the countdown, then go back."}
    return None


def _escape_view(common, prac, qs, esc, mod, user, s, t, now):
    tid = mod.TOPIC["id"]
    out = {"topic": dict(mod.TOPIC), "schedule": _quest_schedule_view(qs.room_state(tid, now)), "closed_why": _quest_closed(common, qs, tid, now),
           "now": now, "me": {"id": _USER_TO_SID.get(user, ""), "user": user, "name": _escape_name(user)},
           "rules": {"hint_penalty_s": esc.HINT_PENALTY_S, "waits": list(esc.WAITS), "max_members": esc.MAX_MEMBERS,
                     "hints_team": esc.HINTS_TEAM, "hints_solo": esc.HINTS_SOLO, "late_share": prac.LATE_SHARE,
                     "hint_share": list(prac.HINT_SHARE), "no_hint_bonus": prac.NO_HINT_BONUS},
           "locks": [{k: l[k] for k in ("n", "id", "title", "where", "skill", "xp")} for l in mod.LOCKS],
           "escape_xp": mod.ESCAPE_XP, "bonus_xp": mod.BONUS_XP, "team": None}
    if not t:
        return out
    v = _escape_values(prac, mod, t)
    cur = esc.current(mod, t)
    last = dict(t["last"]) if t.get("last") else None
    if last:
        last["by_name"] = _escape_name(last.get("by"))
    tv = {"id": t["id"], "name": t["name"], "code": t["code"], "role": "operator" if user == t["operator"] else "navigator",
          "operator": _escape_name(t["operator"]), "solo": len(t["members"]) == 1, "ready": bool(t.get("ready")),
          "members": [{"name": _escape_name(u), "id": _USER_TO_SID.get(u, ""), "operator": u == t["operator"], "me": u == user,
                       "joined": t["joined"].get(u)} for u in t["members"]],
          "current": cur, "locks": t["locks"], "escaped": t.get("escaped"), "created": t["created"],
          "elapsed": esc.elapsed(t, now), "penalty": esc.penalty(t), "last": last,
          "hints": {str(l["n"]): esc.hints_shown(mod, t, l["n"], v) for l in mod.LOCKS},
          "hint_limit": esc.hint_limit(t), "wrong": t["wrong"],
          "wait": {k: round(esc.wait_left(t, k, now), 1) for k in t["wait_until"] if esc.wait_left(t, k, now) > 0},
          "bonus": t["bonus"],
          "values": {"seats": v["seats"], "left": v["left"], "folder": mod.FOLDER, "build": mod.BUILD},
          "lock2": {"steps": mod.STEP_TEXT, "code": mod.CODE_LINES}}
    if t.get("escaped"):
        tv["bonus_q"] = [{k: b[k] for k in ("n", "id", "title", "task", "q", "choices")} for b in mod.BONUS]
        tv["bonus_why"] = {str(b["n"]): b["why"] for b in mod.BONUS if str(b["n"]) in t["bonus"]}
    out["team"] = tv
    return out


def _escape_state(prac, qs, esc, mod, now):
    tid = mod.TOPIC["id"]
    d = esc.load(tid)
    s = esc.session(d, _escape_skey(prac, qs, tid, now))
    return d, s


@app.route("/api/practice/escape")
@auth_required
def route_practice_escape():
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    now = time.time()
    _d, s = _escape_state(prac, qs, esc, mod, now)
    return jsonify(_escape_view(common, prac, qs, esc, mod, user, s, esc.team_of(s, user), now))


def _escape_setup(prac, esc, mod, user, t):
    """Make the Operator's folder (~/practice/<workspace id>) for the team's attempt. Returns an error message or ""."""
    _info, e = _practice_setup(prac, user, mod.WORKSPACE.META["id"], int(t["attempt"]))
    return e or ""


@app.route("/api/practice/escape/team", methods=["POST"])
@auth_required
def route_practice_escape_team():
    """action: create (this student is the Operator: the terminal is in their account), join (code), leave."""
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    tid, now, body = mod.TOPIC["id"], time.time(), _practice_body()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    action = body.get("action")
    with prac.locked():
        d, s = _escape_state(prac, qs, esc, mod, now)
        try:
            if action == "create":
                t = esc.create(d, s, user, now)
            elif action == "join":
                t = esc.join(s, user, body.get("code"), now)
            elif action == "leave":
                esc.leave(s, user)
                t = None
            else:
                return jsonify({"error": "action is create, join or leave"}), 400
        except esc.Refused as e:
            return jsonify({"error": str(e)}), 409
        esc.save(tid, d)
    if action == "create":
        e = _escape_setup(prac, esc, mod, user, t)
        with prac.locked():
            d, s = _escape_state(prac, qs, esc, mod, now)
            t = esc.team_of(s, user)
            if t and not e:
                t["ready"] = True
                esc.save(tid, d)
        if e:
            return jsonify({"error": "Your team is made, but its folder is not ready: %s Press “Enter the room” to try again." % e,
                            "view": _escape_view(common, prac, qs, esc, mod, user, s, t, now)}), 503
    return jsonify(_escape_view(common, prac, qs, esc, mod, user, s, t, now))


@app.route("/api/practice/escape/enter", methods=["POST"])
@auth_required
def route_practice_escape_enter():
    """Before the page goes full screen and connects: the Operator's folder is made again if it is missing."""
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    tid, now = mod.TOPIC["id"], time.time()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    _d, s = _escape_state(prac, qs, esc, mod, now)
    t = esc.team_of(s, user)
    if not t:
        return jsonify({"error": "Start or join a team first."}), 409
    if user == t["operator"] and (not t.get("ready") or _practice_workspace_gone(user, mod.WORKSPACE.META["id"])):
        e = _escape_setup(prac, esc, mod, user, t)
        if e:
            return jsonify({"error": "Your team's folder is not ready: %s" % e}), 503
        with prac.locked():
            d, s = _escape_state(prac, qs, esc, mod, now)
            t = esc.team_of(s, user)
            t["ready"] = True
            esc.save(tid, d)
    return jsonify(_escape_view(common, prac, qs, esc, mod, user, s, t, now))


@app.route("/api/practice/escape/ticket", methods=["POST"])
@auth_required
def route_practice_escape_ticket():
    """The Operator's socket is the terminal (in their folder); a partner's has no shell (the lock and the status only)."""
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    tid, now = mod.TOPIC["id"], time.time()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    _d, s = _escape_state(prac, qs, esc, mod, now)
    t = esc.team_of(s, user)
    if not t:
        return jsonify({"error": "Start or join a team first."}), 409
    if user == t["operator"]:
        extra = {"s": mod.WORKSPACE.META["id"], "a": int(t["attempt"])}
    else:
        extra = {"s": qs.room_sid(tid), "a": 1, "k": "quiz"}
    try:
        ticket = common.make_ticket(user, common.PRACTICE_ID, extra=extra)
    except (OSError, ValueError) as exc:
        print("[practice] escape ticket:", exc, flush=True)
        return jsonify({"error": "The practice room is not ready (ticket key)."}), 503
    return jsonify({"ticket": ticket, "url": (common.load_practice() or {}).get("gateway_url", ""), "ttl": common.TICKET_TTL,
                    "shell": user == t["operator"]})


@app.route("/api/practice/escape/hint", methods=["POST"])
@auth_required
def route_practice_escape_hint():
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    tid, now = mod.TOPIC["id"], time.time()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    gate = _escape_gate(common, qs, mod, user, now)
    if gate:
        return jsonify({"error": gate["message"], "gate": gate}), 423
    try:
        n = int(_practice_body().get("lock"))
    except (TypeError, ValueError):
        return jsonify({"error": "Which lock?"}), 400
    with prac.locked():
        d, s = _escape_state(prac, qs, esc, mod, now)
        t = esc.team_of(s, user)
        if not t:
            return jsonify({"error": "Start or join a team first."}), 409
        try:
            esc.take_hint(mod, t, n, _escape_values(prac, mod, t))
        except esc.Refused as e:
            return jsonify({"error": str(e)}), 409
        esc.save(tid, d)
    return jsonify(_escape_view(common, prac, qs, esc, mod, user, s, t, now))


_ESCAPE_TERMINAL = {3: "l3-", 4: "l4-"}   # the locks the runner checks, and the ids of their checks


@app.route("/api/practice/escape/check", methods=["POST"])
@auth_required
def route_practice_escape_check():
    """lock: 1 to 4, or b1 to b3 (a bonus question after the escape); answer: the typed answer (locks 1 and 2, bonus)."""
    common, prac, qs, esc, user, mod, err = _escape_target()
    if err:
        return err
    tid, now, body = mod.TOPIC["id"], time.time(), _practice_body()
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    gate = _escape_gate(common, qs, mod, user, now)
    if gate:
        return jsonify({"error": gate["message"], "gate": gate}), 423
    key = str(body.get("lock", ""))
    bonus = key.startswith("b")
    try:
        n = int(key[1:] if bonus else key)
    except ValueError:
        return jsonify({"error": "Which lock?"}), 400
    late = qs.room_state(tid, now)["late"]
    _d, s = _escape_state(prac, qs, esc, mod, now)
    t = esc.team_of(s, user)
    if not t:
        return jsonify({"error": "Start or join a team first."}), 409
    checks = None
    if not bonus and n in _ESCAPE_TERMINAL:
        if n != esc.current(mod, t):
            return jsonify({"error": "Open lock %d first." % esc.current(mod, t) if esc.current(mod, t) else "Every lock is open."}), 409
        op = t["operator"]
        with _PRACTICE_MU:
            left = _PRACTICE_GAP - (time.time() - _PRACTICE_LAST.get(op, 0))
            if left > 0:
                return jsonify({"error": "Wait %d s before the next check of the terminal." % math.ceil(left), "retry_s": math.ceil(left)}), 429
            _PRACTICE_LAST[op] = time.time()
        res = prac.runner_call({"op": "check", "user": op, "sid": mod.WORKSPACE.META["id"], "attempt": int(t["attempt"]), "info": {}})
        if res.get("error") == "wait":
            return jsonify({"error": "Wait a few seconds before the next check.", "retry_s": res.get("retry_s", 5)}), 429
        if res.get("error"):
            msg = "The practice runner is not running; tell the instructor." if res.get("unavailable") else res["error"]
            return jsonify({"error": msg}), 503
        checks = [c for c in res.get("checks", []) if str(c.get("id", "")).startswith(_ESCAPE_TERMINAL[n])]
        ok = bool(checks) and all(c["ok"] for c in checks)
        bad = next((c for c in checks if not c["ok"]), None)
        msg = ("Lock %d is open." % n) if ok else (bad["why"] if bad else "The check found nothing to judge.")
    with prac.locked():
        d, s = _escape_state(prac, qs, esc, mod, now)
        t = esc.team_of(s, user)
        if bonus:
            if not t.get("escaped"):
                return jsonify({"error": "The bonus room opens after the last lock."}), 409
            if not 1 <= n <= len(mod.BONUS):
                return jsonify({"error": "Unknown bonus question."}), 404
            if str(n) in t["bonus"]:
                return jsonify({"ok": True, "msg": "Already answered.", "view": _escape_view(common, prac, qs, esc, mod, user, s, t, now)})
            wkey = "b%d" % n
            left = esc.wait_left(t, wkey, now)
            if left > 0:
                return jsonify({"error": "Think first: wait %d s." % math.ceil(left), "retry_s": math.ceil(left)}), 429
            ok, msg = mod.check_bonus(n, body.get("answer"))
            t["checks"] = int(t.get("checks", 0)) + 1
            if ok:
                esc.open_bonus(tid, t, n, user, now, late, msg)
            else:
                esc.wrong(t, wkey, now, msg, user)
        else:
            cur = esc.current(mod, t)
            if n != cur:
                return jsonify({"error": ("Open lock %d first." % cur) if cur else "Every lock is open: try the bonus room."}), 409
            t["checks"] = int(t.get("checks", 0)) + 1
            if checks is None:          # a typed answer (locks 1 and 2)
                left = esc.wait_left(t, str(n), now)
                if left > 0:
                    return jsonify({"error": "Think first: wait %d s." % math.ceil(left), "retry_s": math.ceil(left)}), 429
                v = _escape_values(prac, mod, t)
                ok, msg = (mod.check_lock1 if n == 1 else mod.check_lock2)(v, body.get("answer"))
                if not ok:
                    esc.wrong(t, str(n), now, msg, user)
            elif not ok:
                t["last"] = {"key": str(n), "ok": False, "msg": msg, "at": now, "by": user}
            if ok:
                esc.open_lock(mod, tid, t, n, user, now, late, msg)
        esc.save(tid, d)
        view = _escape_view(common, prac, qs, esc, mod, user, s, t, now)
    out = {"ok": ok, "msg": msg, "view": view}
    if checks is not None:
        out["checks"] = checks
    return jsonify(out)


@app.route("/api/admin/practice/escape/board")
@admin_required
def route_admin_practice_escape_board():
    """The escape board: every team of the room's current session. names=1 adds the members' names (the instructor's own
    screen; the projected board shows team names only)."""
    common, prac, qs = _quest_mods()
    if not qs:
        return jsonify({"error": "Escape rooms are not installed on this server."}), 503
    import importlib
    try:
        esc = importlib.import_module("escape")
    except Exception as exc:
        return jsonify({"error": "Escape rooms are not loaded: %s" % exc}), 503
    mod = qs.catalog().get(request.args.get("topic", ""))
    if not mod or not esc.is_escape(mod):
        return jsonify({"error": "Unknown escape room."}), 404
    now, tid = time.time(), mod.TOPIC["id"]
    _d, s = _escape_state(prac, qs, esc, mod, now)
    names = {info["user"]: info["name"] for info in STUDENTS.values()} if request.args.get("names") == "1" else None
    out = esc.board(mod, s, now, names)
    out.update(topic=dict(mod.TOPIC), schedule=_quest_schedule_view(qs.room_state(tid, now)),
               locks=[{k: l[k] for k in ("n", "title")} for l in mod.LOCKS], hint_penalty_s=esc.HINT_PENALTY_S)
    return jsonify(out)


# ── Playground rooms (server/practice/playground.py): one student, small missions, a terminal ─────────────────────────
# The room page (lectures/visualizations/permission-playground.html?room=permissions) enters (the folder is made, full
# screen, a terminal in the student's own account), asks for hints and has its missions checked here: typed answers by
# the topic's check_answer, the others by the runner in ~/practice/<workspace id>.

def _playground_target(student=True):
    """(common, prac, qs, pg, user, mod, err). student=False: a route of the instructor, who is not on the roster."""
    none = (None,) * 6
    common, prac, qs = _quest_mods()
    pg = None
    if qs:
        import importlib
        try:
            pg = importlib.import_module("playground")
        except Exception as exc:
            print("[practice] playground rooms not loaded:", exc, flush=True)
    if not pg:
        return none + ((jsonify({"error": "Playground rooms are not installed on this server."}), 503),)
    user, err = _practice_target() if student else (None, None)
    if err:
        return none + ((jsonify({"error": err[0]}), err[1]),)
    src = request.args if request.method == "GET" else _practice_body()
    mod = qs.catalog().get(str(src.get("topic", "")))
    if not mod or not pg.is_playground(mod):
        return none + ((jsonify({"error": "Unknown playground room."}), 404),)
    return common, prac, qs, pg, user, mod, None


def _playground_view(common, prac, qs, pg, mod, user, now, room=None):
    tid = mod.TOPIC["id"]
    room = room if room is not None else (prac.runs(user).get(qs.room_sid(tid)) or {})
    p = pg.state(room)
    st = prac.standings(prac.ledger(), prac.all_metas()).get(user) or prac.empty_standing()
    return {"topic": dict(mod.TOPIC), "folder": getattr(mod, "FOLDER", ""), "terminal": bool(pg.terminal(mod)), "schedule": _quest_schedule_view(qs.room_state(tid, now)), "closed_why": _quest_closed(common, qs, tid, now),
            "now": now, "me": {"id": _USER_TO_SID.get(user, ""), "user": user, "name": _escape_name(user)}, "xp": st["xp"],
            "rules": {"waits": list(pg.WAITS), "max_hints": pg.MAX_HINTS, "late_share": prac.LATE_SHARE, "hint_share": list(prac.HINT_SHARE), "no_hint_bonus": prac.NO_HINT_BONUS},
            "attempt": int(p["attempt"]), "ready": bool(p["ready"]), "missions": pg.view(mod, p, now), "values": mod.public(pg.values(mod, user, p))}


def _playground_save(prac, qs, tid, user, change):
    """Load the room's run record, let change(room) edit it, and save it. Returns the record."""
    with prac.locked():
        runs = prac.runs(user)
        room = runs.setdefault(qs.room_sid(tid), {})
        change(room)
        prac.save_runs(user, runs)
    return room


def _playground_folder(prac, qs, pg, mod, user, attempt):
    """Make the student's folder for this attempt (the old one is removed). Returns an error message or "".
    A room without a terminal has no folder: it is ready at once."""
    e = _practice_setup(prac, user, mod.WORKSPACE.META["id"], int(attempt))[1] if pg.terminal(mod) else ""
    if not e:
        _playground_save(prac, qs, mod.TOPIC["id"], user, lambda room: pg.state(room).update(ready=True) if int(pg.state(room)["attempt"]) == int(attempt) else None)
    return e or ""


def _playground_board_rows(prac, qs, pg, mod, session):
    """One row per student of this session, by name: {"name", "done": [the missions done]} and nothing else, because the
    board is projected. A student belongs to it by entering during the session, or by a check or a hint during it (the
    page may have stayed open since the session before). Two students with one name also get the end of their ID."""
    rows = []
    for sid, info in STUDENTS.items():
        room = prac.runs(info["user"]).get(qs.room_sid(mod.TOPIC["id"])) or {}
        play = room.get("play") or {}
        if not (any(abs(float(x) - session["id"]) < 0.5 for x in play.get("sessions", [])) or _quest_live(session, float(room.get("at_ts") or 0))):
            continue
        got = pg.board(play)
        rows.append((info["name"], sid, [m["id"] for m in mod.MISSIONS if (got.get(m["id"]) or {}).get("done")]))
    names = [n for n, _sid, _done in rows]
    out = [{"name": n if names.count(n) == 1 else "%s (%s)" % (n, sid[-3:]), "done": done} for n, sid, done in rows]
    return sorted(out, key=lambda r: r["name"].casefold())


@app.route("/api/admin/practice/playground/board")
@admin_required
def route_admin_practice_playground_board():
    """The mission board (mission-board.html, for the projector): the students of the room's current session, or of the
    latest one, and the missions each has done. Hints and wrong checks stay on the quiz board."""
    common, prac, qs, pg, _user, mod, err = _playground_target(student=False)
    if err:
        return err
    now, tid = time.time(), mod.TOPIC["id"]
    sessions = _quest_sessions_view(prac, qs, tid, now, future=True)
    session = _quest_default_session(sessions)
    return jsonify({"topic": {k: mod.TOPIC[k] for k in ("id", "title")}, "now": now, "schedule": _quest_schedule_view(qs.room_state(tid, now)),
                    "session": session["name"] if session else "", "missions": [{k: m[k] for k in ("id", "n", "title")} for m in mod.MISSIONS],
                    "students": _playground_board_rows(prac, qs, pg, mod, session) if session else []})


@app.route("/api/practice/playground")
@auth_required
def route_practice_playground():
    common, prac, qs, pg, user, mod, err = _playground_target()
    return err or jsonify(_playground_view(common, prac, qs, pg, mod, user, time.time()))


@app.route("/api/practice/playground/<action>", methods=["POST"])
@auth_required
def route_practice_playground_do(action):
    """enter, leave, ticket, hint {mission}, check {mission, answer}, reset (the folder), again (new values, all done)."""
    common, prac, qs, pg, user, mod, err = _playground_target()
    if err:
        return err
    if action not in ("enter", "leave", "ticket", "hint", "check", "reset", "again"):
        return jsonify({"error": "Unknown action."}), 404
    tid, now, body = mod.TOPIC["id"], time.time(), _practice_body()
    ws = pg.terminal(mod).META["id"] if pg.terminal(mod) else ""   # "" : a room without a terminal
    if action == "reset" and not ws:
        return jsonify({"error": "This room has no folder to reset."}), 400
    save = lambda change: _playground_save(prac, qs, tid, user, change)
    if action == "leave":
        save(lambda room: room.update(open=False))
        return jsonify({"ok": True})
    why = _quest_closed(common, qs, tid, now)
    if why:
        return jsonify({"error": why}), 409
    p = pg.state(prac.runs(user).get(qs.room_sid(tid)) or {})
    view = lambda room=None: _playground_view(common, prac, qs, pg, mod, user, now, room)

    if action == "enter":
        if not p["ready"] or (ws and _practice_workspace_gone(user, ws)):
            e = _playground_folder(prac, qs, pg, mod, user, p["attempt"])
            if e:
                return jsonify({"error": "Your folder is not ready: %s" % e}), 503
        session = _quest_current_id(prac, qs, tid, now)

        def entered(room):
            q = pg.state(room)
            room.update(open=True, entered=now, at_ts=now)
            if session is not None and session not in q.setdefault("sessions", []):
                q["sessions"].append(session)
        return jsonify(view(save(entered)))

    if action == "ticket":
        if not p["ready"]:
            return jsonify({"error": "Enter the room first."}), 409
        try:
            extra = {"s": ws, "a": int(p["attempt"])} if ws else {"s": qs.room_sid(tid), "a": int(p["attempt"]), "k": "quiz"}   # no shell
            ticket = common.make_ticket(user, common.PRACTICE_ID, extra=extra)
        except (OSError, ValueError) as exc:
            print("[practice] playground ticket:", exc, flush=True)
            return jsonify({"error": "The practice room is not ready (ticket key)."}), 503
        return jsonify({"ticket": ticket, "url": (common.load_practice() or {}).get("gateway_url", ""), "ttl": common.TICKET_TTL})

    gate = _escape_gate(common, qs, mod, user, now)
    if gate:
        return jsonify({"error": gate["message"], "gate": gate}), 423

    if action in ("reset", "again"):
        if action == "again":
            try:
                p = pg.state(save(lambda room: pg.again(mod, pg.state(room))))
            except pg.Refused as e:
                return jsonify({"error": str(e)}), 409
        e = _playground_folder(prac, qs, pg, mod, user, p["attempt"])
        if e:
            return jsonify({"error": "Your folder is not ready: %s" % e, "view": view()}), 503
        return jsonify(view())

    m = pg.mission(mod, str(body.get("mission", "")))
    if not m:
        return jsonify({"error": "Unknown mission."}), 404
    mid, i = m["id"], pg.sid(tid, m["id"])
    if action == "hint":
        try:
            room = save(lambda room: (pg.take_hint(pg.state(room), mid), room.update(at=i, at_ts=now)))
        except pg.Refused as e:
            return jsonify({"error": str(e)}), 409
        return jsonify(view(room))

    # check: judge first (the runner may take seconds, so not inside the lock), then write it down
    attempt, typed, checks, marks = int(p["attempt"]), m["kind"] == "answer", None, None
    if typed:
        left = pg.wait_left(p, mid, now)
        if left > 0:
            return jsonify({"error": "Think first: wait %d s." % math.ceil(left), "retry_s": math.ceil(left)}), 429
        try:
            ok, msg, marks = mod.check_answer(mid, pg.values(mod, user, p), body.get("answer"))
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
    else:
        with _PRACTICE_MU:
            left = _PRACTICE_GAP - (time.time() - _PRACTICE_LAST.get(user, 0))
            if left > 0:
                return jsonify({"error": "Wait %d s before the next check." % math.ceil(left), "retry_s": math.ceil(left)}), 429
            _PRACTICE_LAST[user] = time.time()
        res = prac.runner_call({"op": "check", "user": user, "sid": ws, "attempt": attempt, "info": {}})
        if res.get("error") == "wait":
            return jsonify({"error": "Wait a few seconds before the next check.", "retry_s": res.get("retry_s", 5)}), 429
        if res.get("error"):
            return jsonify({"error": "The practice runner is not running; tell the instructor." if res.get("unavailable") else res["error"]}), 503
        checks = [c for c in res.get("checks", []) if str(c.get("id", "")).startswith(mid + "-")]
        ok = bool(checks) and all(c["ok"] for c in checks)
        msg = "Mission %d is done." % m["n"] if ok else next((c["why"] for c in checks if not c["ok"]), "The check found nothing to judge.")
    late, meta = qs.room_state(tid, now)["late"], pg.metas()[i]
    paid = {"xp": 0, "first": False}

    def note(room):
        q = pg.state(room)
        r = pg.of(q, mid)
        if int(q["attempt"]) != attempt:      # "play again" in another tab during the check
            raise pg.Refused("The room has new values now; check again.")
        r["checks"] = int(r["checks"]) + 1
        if ok and not r["done"]:
            paid["xp"] = pg.clear(tid, q, mid, user, now, late, prac.ledger(), meta)
            paid["first"] = True
        elif not ok and not r["done"]:
            if typed and pg.wait_left(q, mid, now) > 0:     # two checks sent at once: only the first one counts
                raise pg.Refused("Think first: wait a few seconds.")
            pg.wrong(q, mid, now, typed)
        room.update(at=i, at_ts=now, last={"id": i, "ok": ok, "msg": "" if ok else msg[:200], "ts": round(now, 1), "stars": 0})
    try:
        room = save(note)
    except pg.Refused as e:
        return jsonify({"error": str(e)}), 409
    out = {"ok": ok, "msg": msg, "view": view(room), "award": paid if paid["first"] else None}
    if checks is not None:
        out["checks"] = checks
    if marks is not None:
        out["marks"] = marks
    return jsonify(out)


@app.route("/api/practice/nick", methods=["POST"])
@auth_required
def route_practice_nick():
    _common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    try:
        nick = prac.clean_nick(_practice_body().get("nick", ""))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    with prac.locked():
        profs = prac.profiles()
        p = profs.get(user) or {}
        p.update(nick=nick, nick_cleared=False)
        profs[user] = p
        prac.save_profiles(profs)
    return jsonify({"nick": nick})


def _practice_casts(common, user, sid):
    folder = common.room_dir(user, "practice") / sid
    out = []
    try:
        for p in sorted(folder.iterdir()):
            if common.CAST_RE.match(p.name):
                out.append({"name": p.name, "size": p.stat().st_size, "start": int(p.name.split(".")[0].split("-")[0])})
    except OSError:
        pass
    return out


def _practice_cast_file(common, user, sid, name):
    if not common.SCENARIO_RE.match(str(sid)) or not common.CAST_RE.match(str(name)):
        return None
    try:
        with open(common.room_dir(user, "practice") / sid / name, "rb") as f:
            return f.read(25 * 1024 * 1024)
    except OSError:
        return None


@app.route("/api/practice/replays")
@auth_required
def route_practice_replays():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    sid = request.args.get("id", "")
    if not common.SCENARIO_RE.match(sid):
        return jsonify({"error": "Unknown scenario."}), 404
    return jsonify({"casts": _practice_casts(common, user, sid), "keep_days": 14})


@app.route("/api/practice/cast")
@auth_required
def route_practice_cast():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    user, err = _practice_target()
    if err:
        return jsonify({"error": err[0]}), err[1]
    data = _practice_cast_file(common, user, request.args.get("id", ""), request.args.get("name", ""))
    if data is None:
        return jsonify({"error": "Unknown recording."}), 404
    return app.response_class(data, mimetype="application/x-asciicast")


# instructor

def _practice_user_arg(value):
    user = str(value or "")
    return user if user in _USER_TO_SID else None


@app.route("/api/admin/practice/overview")
@admin_required
def route_admin_practice_overview():
    common, prac = _practice_mods()
    if not prac:
        return jsonify({"error": "Practice is not installed on this server."}), 503
    from statistics import median
    entries, metas, profs = prac.ledger(), prac.metas(), prac.profiles()   # metas: the scenarios
    allm = prac.all_metas()                                                # scenarios, drills and quizzes
    st = prac.standings(entries, allm)
    b = prac.bonus_settings()
    firsts = {}
    seen = set()
    for e in sorted(entries, key=lambda x: x.get("ts", 0)):
        if e.get("kind") == "clear" and (e.get("user"), e.get("sid")) not in seen:
            seen.add((e.get("user"), e.get("sid")))
            firsts.setdefault(e.get("sid"), []).append(e)
    started = {}
    stuck = {}          # drill id -> {step number: students whose last check left them on that step}
    drill_mods = prac.exercises()   # drills and scenarios: any guided exercise has steps
    students, live = [], []
    now = time.time()
    for sid_student, info in sorted(STUDENTS.items()):
        user = info["user"]
        runs = prac.runs(user)
        for s in runs:
            started[s] = started.get(s, 0) + 1
        for sid_x, r_x in runs.items():
            mod_x = drill_mods.get(sid_x)
            lastrun = r_x.get("last") if isinstance(r_x, dict) else None   # a quiz's "last" is "pass" or "fail"
            last = lastrun.get("checks") if isinstance(lastrun, dict) else None
            if mod_x is not None and getattr(mod_x, "steps", None) and last and not r_x.get("cleared"):
                att = int(r_x.get("attempt", 1))
                cur_step = prac.step_progress(prac.steps_of(mod_x, prac.values(mod_x, user, att), att), last)["current"] + 1
                stuck.setdefault(sid_x, {})
                stuck[sid_x][cur_step] = stuck[sid_x].get(cur_step, 0) + 1
        s = st.get(user) or prac.empty_standing()
        p = profs.get(user) or {}
        students.append({"id": sid_student, "name": info["name"], "user": user, "xp": s["xp"], "week": s["week"],
                         "rank": prac.RANKS[prac.rank_of(s)][0], "clears": len(s["cleared"]), "supers": len(s["supers"]),
                         "skills": len(s["skills"]),
                         "last": s["last"] or None, "nick": p.get("nick", ""), "nick_cleared": bool(p.get("nick_cleared")),
                         "author": bool(p.get("author")), "bonus": prac.bonus_for(user, entries, allm, b)["amount"],
                         "corrections": s["corrections"]})
        pdir = common.room_dir(user, "practice")
        status = common.read_json(pdir / "status.json", {}) or {}
        if status.get("scenario"):
            lock = common.read_lock(user, common.PRACTICE_ID, "practice")
            connected = bool(status.get("connected")) and now - float(status.get("last_seen", 0)) < 20
            if connected or now - float(status.get("last_seen", 0)) < 3600:
                live.append({"id": sid_student, "name": info["name"], "user": user, "scenario": status.get("scenario"),
                             "attempt": status.get("attempt"), "connected": connected, "last_cmd": status.get("last_cmd", ""),
                             "last_seen": status.get("last_seen"), "locked": bool(lock.get("locked")),
                             "lock_left": common.lock_left(lock), "lock_n_today": lock.get("day_n", 0)})
    scen = []
    for sid, m in sorted(metas.items(), key=lambda x: (prac.TRACK_IDS.index(x[1]["track"]), prac.LEVELS.index(x[1]["level"]))):
        f = firsts.get(sid, [])
        scen.append({"id": sid, "title": m["title"], "track": m["track"], "level": m["level"], "xp": m["xp"],
                     "minutes": m["minutes"], "private": m["private"], "started": started.get(sid, 0), "cleared": len(f),
                     "median_min": round(median(e.get("secs", 0) for e in f) / 60, 1) if f else None,
                     "hints_avg": round(sum(e.get("hints", 0) for e in f) / len(f), 2) if f else None,
                     "hint3": sum(1 for e in f if e.get("hints", 0) >= 3),
                     "checks_avg": round(sum(e.get("checks", 0) for e in f) / len(f), 1) if f else None,
                     "skills": m.get("skills", []), "guided": hasattr(prac.catalog()[sid], "steps"),
                     "stuck": {str(k): v for k, v in sorted((stuck.get(sid) or {}).items())}})
    road = []
    for sid, m in allm.items():
        if not m.get("stage"):
            continue
        f = firsts.get(sid, [])
        road.append({"id": sid, "title": m["title"], "stage": m["stage"], "kind": m["level"], "xp": m["xp"], "minutes": m["minutes"],
                     "started": started.get(sid, 0), "cleared": len(f),
                     "median_min": round(median(e.get("secs", 0) for e in f) / 60, 1) if f and m["level"] != "quiz" else None,
                     "hints_avg": round(sum(e.get("hints", 0) for e in f) / len(f), 2) if f else None,
                     "checks_avg": round(sum(e.get("checks", 0) for e in f) / len(f), 1) if f and m["level"] != "quiz" else None,
                     "stuck": {str(k): v for k, v in sorted((stuck.get(sid) or {}).items())}})
    cfg = common.load_practice()
    ping = prac.runner_call({"op": "ping"}, timeout=3)
    return jsonify({"scenarios": scen, "students": students, "live": live, "errors": prac.catalog_errors(),
                    "roadmap": road, "stages": [{"id": s["id"], "title": s["title"], "badge": s["badge"]} for s in prac.STAGES],
                    "skills_total": len(prac.SKILLS),
                    "settings": ({k: common._get(cfg, k) for k in common.PRACTICE_SETTINGS} if cfg else None),
                    "settings_bounds": {k: list(v[1]) for k, v in common.PRACTICE_SETTINGS.items()},
                    "installed": bool(cfg), "exam_running": common.exam_blocks_practice(),
                    "runner_ok": not ping.get("unavailable"), "bonus": b, "ranks": [r[0] for r in prac.RANKS],
                    "corrections": [e for e in entries if e.get("kind") == "correction"][-30:], "now": now})


@app.route("/api/admin/practice/xp", methods=["POST"])
@admin_required
def route_admin_practice_xp():
    _common, prac = _practice_mods()
    body = _practice_body()
    user = _practice_user_arg(body.get("user"))
    xp, reason = body.get("xp"), str(body.get("reason", "")).strip()
    if not user:
        return jsonify({"error": "Unknown student."}), 404
    if not isinstance(xp, int) or isinstance(xp, bool) or xp == 0 or abs(xp) > 2000:
        return jsonify({"error": "XP must be a whole number from -2000 to 2000, not 0."}), 400
    if not 3 <= len(reason) <= 120 or "\n" in reason:
        return jsonify({"error": "Give a reason (3 to 120 characters)."}), 400
    with prac.locked():
        e = prac.append_ledger({"user": user, "kind": "correction", "xp": xp, "reason": reason,
                                "by": request._session["username"]})  # type: ignore
    return jsonify({"ok": True, "entry": e})


@app.route("/api/admin/practice/nick-clear", methods=["POST"])
@admin_required
def route_admin_practice_nick_clear():
    _common, prac = _practice_mods()
    user = _practice_user_arg(_practice_body().get("user"))
    if not user:
        return jsonify({"error": "Unknown student."}), 404
    with prac.locked():
        profs = prac.profiles()
        p = profs.get(user) or {}
        p.update(nick="", nick_cleared=True)
        profs[user] = p
        prac.save_profiles(profs)
    return jsonify({"ok": True})


@app.route("/api/admin/practice/author", methods=["POST"])
@admin_required
def route_admin_practice_author():
    _common, prac = _practice_mods()
    body = _practice_body()
    user = _practice_user_arg(body.get("user"))
    if not user or not isinstance(body.get("on"), bool):
        return jsonify({"error": "Give a student and on: true or false."}), 400
    with prac.locked():
        profs = prac.profiles()
        p = profs.get(user) or {}
        p["author"] = body["on"]
        profs[user] = p
        prac.save_profiles(profs)
    return jsonify({"ok": True})


@app.route("/api/admin/practice/settings", methods=["POST"])
@admin_required
def route_admin_practice_settings():
    common, prac = _practice_mods()
    try:
        changes = common.clean_settings(_practice_body().get("changes"), False, common.PRACTICE_SETTINGS)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    with prac.locked():
        cur = prac.read_json(prac.var() / "settings.json", {})
        cur.update(changes)
        if int(cur.get("lock.wait_max_s", 300)) < int(cur.get("lock.wait_s", 30)):
            return jsonify({"error": "The longest wait must not be shorter than the first wait."}), 400
        prac.write_json(prac.var() / "settings.json", cur)
    return jsonify({"ok": True, "settings": cur})


@app.route("/api/admin/practice/bonus", methods=["POST"])
@admin_required
def route_admin_practice_bonus():
    _common, prac = _practice_mods()
    body = _practice_body()
    per = body.get("per_rank") if isinstance(body.get("per_rank"), dict) else {}
    clean = {}
    for name, amount in per.items():
        if name not in prac.RANK_NAMES:
            return jsonify({"error": "Unknown rank %s." % str(name)[:30]}), 400
        if amount in (None, ""):
            continue
        if not isinstance(amount, (int, float)) or isinstance(amount, bool) or not 0 <= amount <= 10:
            return jsonify({"error": "A bonus is a number from 0 to 10."}), 400
        clean[name] = round(float(amount), 2)
    cap = body.get("cap", 0)
    if not isinstance(cap, (int, float)) or isinstance(cap, bool) or not 0 <= cap <= 10:
        return jsonify({"error": "The cap is a number from 0 to 10."}), 400
    read_at = str(body.get("read_at") or "")
    if read_at and not re.match(r"^20\d\d-\d\d-\d\d$", read_at):
        return jsonify({"error": "The date is YYYY-MM-DD, or empty for now."}), 400
    with prac.locked():
        b = prac.bonus_settings()
        b.update(per_rank=clean, cap=round(float(cap), 2), read_at=read_at)
        prac.save_bonus(b)
    return jsonify({"ok": True, "bonus": b})


@app.route("/api/admin/practice/bonus/manual", methods=["POST"])
@admin_required
def route_admin_practice_bonus_manual():
    _common, prac = _practice_mods()
    body = _practice_body()
    with prac.locked():
        b = prac.bonus_settings()
        if isinstance(body.get("remove"), int) and not isinstance(body.get("remove"), bool):
            i = body["remove"]
            if not 0 <= i < len(b["manual"]):
                return jsonify({"error": "No such manual bonus."}), 404
            b["manual"].pop(i)
        else:
            user = _practice_user_arg(body.get("user"))
            amount, reason = body.get("amount"), str(body.get("reason", "")).strip()
            if not user:
                return jsonify({"error": "Unknown student."}), 404
            if not isinstance(amount, (int, float)) or isinstance(amount, bool) or not -10 <= amount <= 10 or amount == 0:
                return jsonify({"error": "The amount is a number from -10 to 10, not 0."}), 400
            if not 3 <= len(reason) <= 120 or "\n" in reason:
                return jsonify({"error": "Give a reason (3 to 120 characters)."}), 400
            b["manual"].append({"user": user, "amount": round(float(amount), 2), "reason": reason,
                                "by": request._session["username"], "at": time.time()})  # type: ignore
        prac.save_bonus(b)
    return jsonify({"ok": True, "bonus": b})


@app.route("/api/admin/practice/bonus/publish", methods=["POST"])
@admin_required
def route_admin_practice_bonus_publish():
    _common, prac = _practice_mods()
    on = _practice_body().get("published")
    if not isinstance(on, bool):
        return jsonify({"error": "published: true or false."}), 400
    with prac.locked():
        b = prac.bonus_settings()
        b.update(published=on, published_at=time.time() if on else None)
        prac.save_bonus(b)
    return jsonify({"ok": True, "bonus": b})


@app.route("/api/admin/practice/export.csv")
@admin_required
def route_admin_practice_export():
    import csv
    import io
    _common, prac = _practice_mods()
    entries, metas, profs = prac.ledger(), prac.all_metas(), prac.profiles()
    st = prac.standings(entries, metas)
    b = prac.bonus_settings()
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["id", "name", "user", "nickname", "xp", "xp_this_week", "rank", "clears", "super_clears", "bonus",
                "bonus_rank", "bonus_published"])
    for sid_student, info in sorted(STUDENTS.items()):
        s = st.get(info["user"]) or prac.empty_standing()
        bon = prac.bonus_for(info["user"], entries, metas, b)
        w.writerow([sid_student, info["name"], info["user"], (profs.get(info["user"]) or {}).get("nick", ""), s["xp"], s["week"],
                    prac.RANKS[prac.rank_of(s)][0], len(s["cleared"]), len(s["supers"]), bon["amount"], bon["rank"],
                    "yes" if b.get("published") else "no"])
    resp = app.response_class(out.getvalue(), mimetype="text/csv")
    resp.headers["Content-Disposition"] = 'attachment; filename="practice-xp.csv"'
    return resp


@app.route("/api/admin/practice/unlock", methods=["POST"])
@admin_required
def route_admin_practice_unlock():
    common, _prac = _practice_mods()
    user = _practice_user_arg(_practice_body().get("user"))
    if not user:
        return jsonify({"error": "Unknown student."}), 404
    try:
        common.request_unlock(user, request._session["username"], room="practice")  # type: ignore
    except OSError:
        return jsonify({"error": "The control folder is missing; run examctl install again."}), 500
    return jsonify({"sent": 1})


@app.route("/api/admin/practice/replay")
@admin_required
def route_admin_practice_replay():
    common, _prac = _practice_mods()
    user = _practice_user_arg(request.args.get("user"))
    sid = request.args.get("id", "")
    if not user or not common.SCENARIO_RE.match(sid):
        return jsonify({"error": "Unknown student or scenario."}), 404
    events = []
    path = common.room_dir(user, "practice") / "events.jsonl"
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if isinstance(e, dict) and e.get("s") == sid:
                    events.append(e)
    except OSError:
        pass
    sid_student = _USER_TO_SID[user]
    return jsonify({"user": user, "id": sid_student, "name": STUDENTS[sid_student]["name"], "scenario": sid,
                    "casts": _practice_casts(common, user, sid), "events": events[-2000:]})


@app.route("/api/admin/practice/cast")
@admin_required
def route_admin_practice_cast():
    common, _prac = _practice_mods()
    user = _practice_user_arg(request.args.get("user"))
    data = _practice_cast_file(common, user, request.args.get("id", ""), request.args.get("name", "")) if user else None
    if data is None:
        return jsonify({"error": "Unknown recording."}), 404
    return app.response_class(data, mimetype="application/x-asciicast")


# ── Main ───────────────────────────────────────────────────────


# ── Portfolio hosting (portfolio.py; the root helper is in server/hosting/) ──

portfolio.register(app, auth_required, admin_required, STUDENTS, _USER_TO_SID)
course_calendar.register(app, admin_required)


def main():
    parser = argparse.ArgumentParser(description="ITC-OS Presence Server")
    parser.add_argument(
        "--host", default="0.0.0.0", help="Bind address (default: 0.0.0.0)",
    )
    parser.add_argument(
        "--port", type=int, default=5000, help="Port (default: 5000)",
    )
    args = parser.parse_args()

    print(f"[Presence Server] http://{args.host}:{args.port}")
    print(f"  API endpoints:")
    print(f"    GET  /api/users              — logged-in Linux users")
    print(f"    GET  /api/web/users          — web visitors")
    print(f"    POST /api/web/login          — register web visitor")
    print(f"    POST /api/web/heartbeat      — keep web session alive")
    print(f"    POST /api/web/logout         — unregister web visitor")
    print(f"    POST /api/auth/login         — authenticate Linux user")
    print(f"    POST /api/auth/verify        — validate session token")
    print(f"    POST /api/auth/logout        — end session")
    print(f"    GET  /api/admin/stats        — user statistics (admin)")
    print(f"    GET  /api/admin/grades       — lab grading (admin)")
    print(f"    GET  /api/admin/leaderboard  — leaderboard (admin)")
    print(f"    GET  /api/admin/tree         — student file tree (admin)")
    print(f"    GET  /api/admin/activities   — activity grading (admin)")
    print(f"    GET  /api/admin/activity-tree — activity tree (admin)")
    print(f"    POST /api/admin/deadlines    — set deadlines (admin)")
    print(f"    GET  /api/deadlines          — read deadlines")
    print(f"    GET  /api/my/*               — student self-service")
    print(f"    GET  /api/who                — raw `who` output")
    print(f"    GET  /api/last               — recent login history")
    print(f"    GET  /api/health             — health check")
    print(f"  Press Ctrl+C to stop.\n")

    app.run(host=args.host, port=args.port, threaded=True)


if __name__ == "__main__":
    main()
