"""Shared pieces of portfolio hosting: paths, the config, checked requests, and the live numbers of each site.

Used by the root helper (hostctl.py) and by the API (app/server/portfolio.py). Nothing here needs root.
Python 3.8 or later, standard library only.

Layout on the server (both roots can be moved with environment variables, which the tests do):

    /etc/itc-os-hosting/config.json      ITC_HOSTING_ETC   limits, roster path, test accounts (root:itc-hosting, 0640)
    /srv/hosting/                        ITC_HOSTING_VAR
        sites/<user>.json                one approved student, written by hostctl only
        img/<user>.img                   the student's fixed-size disk (root, 0600)
        data/<user>/                     that disk, mounted; Docker's data-root is data/<user>/docker
        requests/{tmp,queue,work,done}/  requests from the website, run by `hostctl agent` (root:itc-hosting, 2770)
"""
import json
import os
import re
import secrets
import time
from pathlib import Path

USER_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}\Z")
REQ_FILE_RE = re.compile(r"^[0-9a-f]{16}\.json\Z")
REQ_MAX_BYTES = 4096
CGROUP = Path("/sys/fs/cgroup")

# The website may ask for these and nothing else. The only parameters are the account and, for remove, whether to delete.
ACTIONS = ("approve", "pause", "resume", "remove")

DEFAULTS = {
    "roster": "",
    "test_users": [],
    "max_sites": 10,
    "disk_gb": 5,
    "keep_free_gb": 100,   # approve refuses when the server's disk would have less than this left
    "memory": "768M",
    "cpu_percent": 100,
    "tasks": 512,
    "disk_write_mb": 20,   # megabytes per second, on the student's own disk
    "disk_read_mb": 60,
    "disk_iops": 500,      # reads per second, and as many writes: many small ones slow a server more than a few large ones
}


def etc_dir():
    return Path(os.environ.get("ITC_HOSTING_ETC", "/etc/itc-os-hosting"))


def var_dir():
    return Path(os.environ.get("ITC_HOSTING_VAR", "/srv/hosting"))


def read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json_atomic(path, data, mode=0o640):
    path = Path(path)
    tmp = path.with_name(".%s.%s.tmp" % (path.name, secrets.token_hex(4)))
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, sort_keys=True)
        f.write("\n")
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def clean_config(raw):
    """The config with defaults filled in, or ValueError naming the first bad value."""
    if not isinstance(raw, dict):
        raise ValueError("the config is not an object")
    unknown = sorted(set(raw) - set(DEFAULTS))
    if unknown:
        raise ValueError("unknown setting %s" % unknown[0])
    cfg = dict(DEFAULTS, **raw)
    for key, low, high in (("max_sites", 1, 200), ("disk_gb", 1, 50), ("keep_free_gb", 0, 2000),
                           ("cpu_percent", 10, 800), ("tasks", 128, 4096),
                           ("disk_write_mb", 1, 10000), ("disk_read_mb", 1, 10000), ("disk_iops", 50, 1000000)):
        if type(cfg[key]) is not int or not low <= cfg[key] <= high:
            raise ValueError("%s must be a whole number from %d to %d" % (key, low, high))
    if not re.match(r"^[1-9][0-9]{1,4}M\Z", str(cfg["memory"])):
        raise ValueError("memory must look like 768M")
    if not isinstance(cfg["roster"], str):
        raise ValueError("roster must be a path")
    users = cfg["test_users"]
    if not isinstance(users, list) or not all(isinstance(u, str) and USER_RE.match(u) for u in users):
        raise ValueError("test_users must be a list of account names")
    return cfg


def load_config():
    """The checked config, or None when hosting is not installed."""
    raw = read_json(etc_dir() / "config.json")
    return clean_config(raw) if raw is not None else None


# ── Requests from the website ─────────────────────────────────

def clean_request(action, params):
    """(action, params) checked, or ValueError. Checked by the API and again by the root helper."""
    if action not in ACTIONS:
        raise ValueError("unknown action")
    if not isinstance(params, dict):
        raise ValueError("bad parameters")
    allowed = {"user", "delete"} if action == "remove" else {"user"}
    if set(params) - allowed:
        raise ValueError("unknown parameter")
    user = params.get("user")
    if not isinstance(user, str) or not USER_RE.match(user):
        raise ValueError("bad account name")
    out = {"user": user}
    if action == "remove":
        if not isinstance(params.get("delete", False), bool):
            raise ValueError("delete must be true or false")
        out["delete"] = params.get("delete", False)
    return out


def req_dir(name=""):
    base = var_dir() / "requests"
    return base / name if name else base


def submit_request(action, params, by):
    """Queue a checked request for the root helper. Returns its id."""
    params = clean_request(action, params)
    rid = secrets.token_hex(8)
    tmp = req_dir("tmp") / (rid + ".json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"id": rid, "action": action, "params": params, "by": str(by)[:40], "at": round(time.time(), 3)}, f)
    os.chmod(tmp, 0o660)
    os.replace(tmp, req_dir("queue") / (rid + ".json"))  # appears complete, never half-written
    return rid


def request_status(rid):
    if not re.match(r"^[0-9a-f]{16}\Z", str(rid)):
        return None
    done = read_json(req_dir("done") / (rid + ".json"))
    if isinstance(done, dict):
        return dict(done, status="done")
    for name, status in (("work", "running"), ("queue", "queued")):
        if (req_dir(name) / (rid + ".json")).exists():
            return {"id": rid, "status": status}
    return None


# ── Live numbers, read without root and without touching a student's Docker ──

def site_records():
    try:
        paths = sorted(p for p in (var_dir() / "sites").iterdir() if p.suffix == ".json" and USER_RE.match(p.stem))
    except OSError:
        return []
    return [d for d in (read_json(p) for p in paths) if isinstance(d, dict) and d.get("user")]


def _number(path):
    try:
        text = Path(path).read_text().strip()
        return int(text) if text.isdigit() else None
    except OSError:
        return None


def _stat_value(path, key):
    try:
        for line in Path(path).read_text().splitlines():
            name, _, value = line.partition(" ")
            if name == key:
                return int(value)
    except (OSError, ValueError):
        pass
    return None


def manager_cgroup(uid):
    return CGROUP / "user.slice" / ("user-%d.slice" % uid) / ("user@%d.service" % uid)


def speed_limit(cfg):
    """The disk speed limit of the config, with the names and units the kernel uses in io.max."""
    return {"rbps": cfg["disk_read_mb"] * 1000000, "wbps": cfg["disk_write_mb"] * 1000000,
            "riops": cfg["disk_iops"], "wiops": cfg["disk_iops"]}


def speed_in_force(user, uid):
    """The speed limit the kernel applies now to the student's disk, like speed_limit(), or None when there is none."""
    mount = str(var_dir() / "data" / user)
    try:
        if not os.path.ismount(mount):
            return None
        dev = os.stat(mount).st_dev
        for line in (manager_cgroup(uid) / "io.max").read_text().splitlines():
            name, *values = line.split()
            if name == "%d:%d" % (os.major(dev), os.minor(dev)):
                pairs = (v.partition("=") for v in values)
                return {k: int(v) if v.isdigit() else None for k, _, v in pairs}
    except (OSError, ValueError):
        pass
    return None


def metrics(user, uid):
    """Containers, memory, CPU, processes and disk of one student's hosting. None where a number is not available."""
    cg = manager_cgroup(uid)
    containers = 0
    for _root, dirs, _files in os.walk(str(cg)):
        containers += sum(1 for d in dirs if re.match(r"^docker-[0-9a-f]{64}\.scope\Z", d))
    out = {"on": cg.is_dir(), "containers": containers,
           # anon is what the programs really hold; memory.current also counts file cache the kernel can take back
           "memory_used": _stat_value(cg / "memory.stat", "anon"), "memory_with_cache": _number(cg / "memory.current"),
           "memory_max": _number(cg / "memory.max"), "cpu_usec": _stat_value(cg / "cpu.stat", "usage_usec"),
           "tasks": _number(cg / "pids.current"), "disk_used": None, "disk_size": None}
    mount = var_dir() / "data" / user
    if os.path.ismount(str(mount)):
        st = os.statvfs(str(mount))
        out["disk_size"] = st.f_blocks * st.f_frsize
        out["disk_used"] = (st.f_blocks - st.f_bfree) * st.f_frsize
    return out
