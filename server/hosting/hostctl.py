#!/usr/bin/env python3
"""hostctl: portfolio hosting for approved students. Run as root (sudo), from the repository or /opt/itc-os-hosting.

An approved student runs their own rootless Docker, with a fixed-size disk and limits on memory, CPU and processes.
Nobody joins the docker group: that would be root on this server. Only the accounts in the `portfolio` group may start
rootless Docker (permission on rootlesskit, newuidmap and newgidmap), and only this tool adds them.

    sudo python3 server/hosting/hostctl.py install --roster ROSTER [--api-user pisey] [--test-user NAME]
    sudo hostctl approve USER          # group, limits, disk, Docker, starter folder; safe to run again
    sudo hostctl pause USER            # the site stops and cannot be started again; nothing is deleted
    sudo hostctl resume USER
    sudo hostctl remove USER [--delete-storage]     # also closes the account's open terminals
    sudo hostctl status [USER] [--json]
    sudo hostctl uninstall             # only when no site is left
    hostctl agent                      # (systemd, root) run the website's requests
    hostctl exam-stop | exam-start     # called by `examctl harden on` and `off`: every student's Docker stops, then returns

Every command that changes the system prints what it does; add --dry-run to print without doing it.
approve, pause, resume and remove refuse while an exam is open or the server is hardened for one.
"""
import argparse
import contextlib
import fcntl
import grp
import importlib.util
import io
import json
import os
import pwd
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import hosting  # noqa: E402

OPT = Path("/opt/itc-os-hosting")
LINK = Path("/usr/local/sbin/hostctl")
UNITS = Path("/etc/systemd/system")
GROUP_SITES = "portfolio"      # approved students: may start rootless Docker
GROUP_API = "itc-hosting"      # may queue requests and read the site records: the website's API
ROOTLESSKIT = "/usr/bin/rootlesskit"
# Files only the approved group may run: (path, mode for the group, the package's own mode). The two ID-mapping tools are the
# real gate: they are setuid, so a student's own copy is useless, while rootlesskit alone could simply be copied.
GATED = ((ROOTLESSKIT, "750", "755"), ("/usr/bin/newuidmap", "4750", "4755"), ("/usr/bin/newgidmap", "4750", "4755"))
SETUP_TOOL = "/usr/bin/dockerd-rootless-setuptool.sh"
AGENT = "itc-os-hosting"
STAFF_GROUPS = ("root", "sudo", "adm", "docker", "lxd", "shadow", "disk", "itc-exam", GROUP_API)
EXAM_COMMON = Path("/opt/itc-os-exam/common.py")

DRY = False


class Refused(Exception):
    """A request that must not or could not be carried out; the text is shown to the instructor."""


def say(msg):
    print(msg, flush=True)


def plain(text):
    """Tool output without colour codes, for the log and the website."""
    return re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text or "").strip()


QUIET = "(quiet)"  # shown=QUIET: a check in a loop, not a change


def run(cmd, check=True, shown=None, timeout=60, **kw):
    if shown is None or QUIET not in shown:
        say(("[dry-run] " if DRY else "+ ") + (shown or " ".join(cmd)))
    if DRY:
        return subprocess.CompletedProcess(cmd, 0, "", "")
    try:
        r = subprocess.run(cmd, text=True, capture_output=True, timeout=timeout, **kw)
    except subprocess.TimeoutExpired:
        raise Refused("%s did not finish in %d seconds" % (shown or " ".join(cmd[:3]), timeout))
    if check and r.returncode != 0:
        raise Refused("%s failed: %s" % (shown or os.path.basename(cmd[0]), plain(r.stderr or r.stdout)[-600:] or r.returncode))
    return r


def probe(cmd):
    """Read-only command, also run in dry-run."""
    return subprocess.run(cmd, text=True, capture_output=True)


def write(path, text, mode=0o644, group="root"):
    path = Path(path)
    say(("[dry-run] write " if DRY else "+ write ") + "%s (%o root:%s)" % (path, mode, group))
    if DRY:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("." + path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(tmp, mode)
    shutil.chown(tmp, "root", group)
    os.replace(tmp, path)


def mkdir(path, mode, group="root"):
    say(("[dry-run] mkdir " if DRY else "+ mkdir ") + "%s (%o root:%s)" % (path, mode, group))
    if DRY:
        return
    Path(path).mkdir(parents=True, exist_ok=True)
    shutil.chown(path, "root", group)
    os.chmod(path, mode)


def need_root():
    if os.geteuid() != 0 and not DRY:
        raise Refused("run with sudo (or add --dry-run to see the plan)")


# ── Who and when ──────────────────────────────────────────────

def config():
    try:
        cfg = hosting.load_config()
    except ValueError as e:
        raise Refused("the config is not valid: %s" % e)
    if not cfg:
        raise Refused("hosting is not installed on this server (no %s)" % (hosting.etc_dir() / "config.json"))
    return cfg


def roster_users(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return {str(v["user"]) for v in data.values() if isinstance(v, dict) and v.get("user")}
    except (OSError, ValueError, AttributeError) as e:
        raise Refused("the roster cannot be read: %s" % e)


def groups_of(user):
    gid = pwd.getpwnam(user).pw_gid
    return {g.gr_name for g in grp.getgrall() if user in g.gr_mem or g.gr_gid == gid}


def account(user, cfg):
    """The account's passwd entry, or Refused. Only roster students and the named test accounts, never staff."""
    if not hosting.USER_RE.match(user or ""):
        raise Refused("bad account name")
    try:
        pw = pwd.getpwnam(user)
    except KeyError:
        raise Refused("there is no account %s on this server" % user)
    if user not in cfg["test_users"] and user not in roster_users(cfg["roster"]):
        raise Refused("%s is not on the roster" % user)
    staff = sorted(groups_of(user) & set(STAFF_GROUPS))
    if not 1000 <= pw.pw_uid < 60000 or staff:
        raise Refused("%s is a staff or system account%s" % (user, " (%s)" % ", ".join(staff) if staff else ""))
    home = Path(pw.pw_dir)
    if home.is_symlink() or not home.is_dir() or home.stat().st_uid != pw.pw_uid:
        raise Refused("the home folder of %s is missing or not its own" % user)
    return pw


def exam_reason():
    """Why hosting must not be touched now, or None. Cannot tell counts as a reason."""
    if not EXAM_COMMON.exists():
        return None
    try:
        spec = importlib.util.spec_from_file_location("itc_exam_common", str(EXAM_COMMON))
        common = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(common)
        harden = common.var_dir() / "harden.json"
        if harden.exists() and json.loads(harden.read_text(encoding="utf-8")).get("on"):
            return "the server is hardened for an exam"
        cfg = common.load_config()
        if cfg and common.exam_running(common.load_state(cfg)):
            return "an exam is open"
    except Exception as e:
        return "the exam state cannot be read (%s)" % e
    return None


def not_during_exam():
    why = exam_reason()
    if why:
        raise Refused("not now: %s" % why)
    if exam_stop_file().exists():
        raise Refused("not now: student Docker is still stopped from an exam. Run `hostctl exam-start`")


@contextlib.contextmanager
def locked():
    """One change at a time, from the command line or the website."""
    if DRY:
        yield
        return
    with open(str(hosting.var_dir() / ".lock"), "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


# ── Acting as the student ─────────────────────────────────────

def as_user(pw, cmd, check=True, stdin=None, shown=None):
    """Run as the account, with a clean environment. Everything inside a home folder goes through here, never root."""
    env = ["HOME=" + pw.pw_dir, "USER=" + pw.pw_name, "LOGNAME=" + pw.pw_name, "SHELL=/bin/bash", "LANG=C.UTF-8",
           "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "XDG_RUNTIME_DIR=/run/user/%d" % pw.pw_uid,
           "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/%d/bus" % pw.pw_uid]
    return run(["runuser", "-u", pw.pw_name, "--", "env", "-i"] + env + cmd, check=check, input=stdin, cwd="/",
               shown="as %s: %s" % (pw.pw_name, shown or " ".join(cmd)))


WRITE_FILES = r"""
import json, os, sys
job = json.load(sys.stdin)
os.umask(0o022)
for item in job:
    path = os.path.join(os.path.expanduser("~"), item["path"])
    if item["keep"] and os.path.lexists(path):
        continue
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".hostctl.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        os.fchmod(f.fileno(), item["mode"])
        f.write(item["text"])
    os.replace(tmp, path)
"""


def write_in_home(pw, items):
    as_user(pw, ["/usr/bin/python3", "-I", "-c", WRITE_FILES], stdin=json.dumps(items),
            shown="write " + ", ".join(i["path"] for i in items))


def home_files(user, cfg):
    """Docker's settings (always ours) and the starter project (never over a student's own file)."""
    # Containers share a lower limit of their own (they live in the session's user.slice). A greedy container is then
    # stopped at that limit; with only the account's limit, the kernel may stop the Docker service instead. The account's
    # limit is root's; this one is a help to the student, who could change it.
    containers = "[Slice]\nMemoryMax=%dM\nMemorySwapMax=0\n" % (int(cfg["memory"][:-1]) * 78 // 100)
    daemon = {"data-root": str(hosting.var_dir() / "data" / user / "docker"),
              "log-driver": "json-file", "log-opts": {"max-size": "5m", "max-file": "2"}}
    starter = _HERE / "starter"
    items = [{"path": ".config/docker/daemon.json", "text": json.dumps(daemon, indent=2) + "\n", "mode": 0o644, "keep": False},
             {"path": ".config/systemd/user/user.slice.d/50-portfolio.conf", "text": containers, "mode": 0o644, "keep": False}]
    for src, dst, mode in (("Dockerfile", "Dockerfile", 0o644), ("compose.yaml", "compose.yaml", 0o644),
                           ("README.md", "README.md", 0o644), ("site/index.html", "site/index.html", 0o644),
                           ("env.txt", ".env", 0o600), ("gitignore.txt", ".gitignore", 0o644)):
        items.append({"path": "portfolio/" + dst, "text": (starter / src).read_text(encoding="utf-8"), "mode": mode, "keep": True})
    return items


# ── The pieces of one site ────────────────────────────────────

def paths(user):
    var = hosting.var_dir()
    return {"img": var / "img" / (user + ".img"), "mount": var / "data" / user, "record": var / "sites" / (user + ".json")}


def mount_unit(user):
    r = probe(["systemd-escape", "-p", "--suffix=mount", str(paths(user)["mount"])])
    if r.returncode != 0 or not r.stdout.strip():
        raise Refused("systemd-escape failed")
    return r.stdout.strip()


def dropin(uid):
    return UNITS / ("user@%d.service.d" % uid) / "50-portfolio.conf"


def make_storage(pw, cfg):
    p = paths(pw.pw_name)
    size = cfg["disk_gb"] * 1024 ** 3
    if not p["img"].exists():
        free = shutil.disk_usage(str(p["img"].parent)).free
        if free - size < cfg["keep_free_gb"] * 1024 ** 3:
            raise Refused("not enough disk: %d GB would be left, and %d GB must stay free"
                          % ((free - size) // 1024 ** 3, cfg["keep_free_gb"]))
        tmp = p["img"].with_suffix(".new")
        run(["fallocate", "-l", str(size), str(tmp)])
        run(["chmod", "600", str(tmp)])
        run(["mkfs.ext4", "-q", "-F", "-m", "0", "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0,root_owner=%d:%d" % (pw.pw_uid, pw.pw_gid), str(tmp)])
        # Real blocks, not a sparse file: the space is taken now, so the server's disk cannot fill up later. Without
        # nodiscard, mkfs gives the blocks back; the second fallocate makes sure none are missing.
        run(["fallocate", "-l", str(size), str(tmp)])
        if not DRY and tmp.stat().st_blocks * 512 < size:
            raise Refused("the disk space could not be reserved")
        run(["mv", "-n", str(tmp), str(p["img"])])
    # The empty folder below the mount belongs to root: with the disk missing, Docker fails instead of filling the server.
    if not os.path.ismount(str(p["mount"])):
        mkdir(p["mount"], 0o755)
    unit = mount_unit(pw.pw_name)
    write(UNITS / unit, """[Unit]
Description=ITC OS hosting: disk of {user}

[Mount]
What={img}
Where={mount}
Type=ext4
Options=loop,nosuid,nodev

[Install]
WantedBy=local-fs.target
""".format(user=pw.pw_name, img=p["img"], mount=p["mount"]))
    run(["systemctl", "daemon-reload"])
    run(["systemctl", "enable", unit])
    if not os.path.ismount(str(p["mount"])):
        run(["systemctl", "start", unit], timeout=30)
    run(["chmod", "700", str(p["mount"])])


def write_limits(pw, cfg):
    # Nothing here may depend on the disk: this unit is also the student's login, which must never wait for hosting.
    # The disk is mounted at boot before any login (local-fs.target); if it is missing, only their Docker fails.
    # The speed limit names the folder, and systemd looks up the disk behind it each time the session starts: loop numbers
    # change after a reboot. It is set on the student's own disk only. A limit on the server's shared disk could make other
    # people wait: on ext4, their fsync may have to wait for the slowed student's data.
    speed, disk = hosting.speed_limit(cfg), paths(pw.pw_name)["mount"]
    write(dropin(pw.pw_uid), """# Portfolio hosting: written by hostctl approve, removed by hostctl remove. Only this account is affected.
[Service]
MemoryMax={memory}
MemorySwapMax=0
CPUQuota={cpu}%
TasksMax={tasks}
IOReadBandwidthMax={disk} {rbps}
IOWriteBandwidthMax={disk} {wbps}
IOReadIOPSMax={disk} {riops}
IOWriteIOPSMax={disk} {wiops}
""".format(memory=cfg["memory"], cpu=cfg["cpu_percent"], tasks=cfg["tasks"], disk=disk, **speed))
    run(["systemctl", "daemon-reload"])


def in_group(user):
    try:
        return user in grp.getgrnam(GROUP_SITES).gr_mem
    except KeyError:
        return False


def restart_manager(pw):
    """Restart the account's background session: a running one keeps the groups it started with."""
    run(["systemctl", "restart", "user@%d.service" % pw.pw_uid])
    if DRY:
        return
    bus = Path("/run/user/%d/bus" % pw.pw_uid)
    for _ in range(50):
        if bus.exists():
            return
        time.sleep(0.2)
    raise Refused("the background session of %s did not start" % pw.pw_name)


def manager_has_group(pw):
    pid = probe(["systemctl", "show", "-p", "MainPID", "--value", "user@%d.service" % pw.pw_uid]).stdout.strip()
    try:
        for line in Path("/proc/%d/status" % int(pid)).read_text().splitlines():
            if line.startswith("Groups:"):
                return str(grp.getgrnam(GROUP_SITES).gr_gid) in line.split()[1:]
    except (OSError, ValueError, KeyError):
        pass
    return False


def docker_info(pw):
    fmt = "{{.DockerRootDir}}|{{.SecurityOptions}}|{{.CgroupDriver}}|{{.MemoryLimit}}|{{.CPUCfsQuota}}|{{.PidsLimit}}"
    sock = "unix:///run/user/%d/docker.sock" % pw.pw_uid
    for _ in range(30):
        r = as_user(pw, ["docker", "-H", sock, "info", "--format", fmt], check=False, shown="docker info")
        if r.returncode == 0:
            return r.stdout.strip().split("|")
        time.sleep(1)
    raise Refused("Docker of %s does not answer: %s" % (pw.pw_name, plain(r.stderr or r.stdout)[-300:]))


def verify(pw, cfg):
    """What must be true before a site is called ready. Read back from the system, not assumed."""
    if DRY:
        return {}
    p = paths(pw.pw_name)
    if not manager_has_group(pw):
        raise Refused("the background session does not have the %s group" % GROUP_SITES)
    if not os.path.ismount(str(p["mount"])):
        raise Refused("the student's disk is not mounted")
    m = hosting.metrics(pw.pw_name, pw.pw_uid)
    if not m["memory_max"]:
        raise Refused("the memory limit is not in force")
    speed = hosting.speed_in_force(pw.pw_name, pw.pw_uid)
    if speed != hosting.speed_limit(cfg):
        raise Refused("the disk speed limit is not in force (found: %s)" % (speed or "none"))
    root, security, driver, mem, cpu, pids = docker_info(pw)
    if "rootless" not in security:
        raise Refused("Docker is not running rootless")
    if root != str(p["mount"] / "docker"):
        raise Refused("Docker stores its data in %s, not on the student's disk" % root)
    return {"memory_max": m["memory_max"], "disk_size": m["disk_size"], "disk_speed": speed, "cgroup_driver": driver,
            "container_limits": {"memory": mem == "true", "cpu": cpu == "true", "pids": pids == "true"}}


def record(user):
    return hosting.read_json(paths(user)["record"])


def save_record(user, **changes):
    if DRY:
        return
    rec = dict(record(user) or {"user": user}, **changes)
    path = paths(user)["record"]
    hosting.write_json_atomic(path, rec)
    shutil.chown(str(path), "root", GROUP_API)


def switch_off(pw):
    """Take the permission away and stop everything the account runs in the background, its containers included."""
    if in_group(pw.pw_name):
        run(["gpasswd", "-d", pw.pw_name, GROUP_SITES])
    run(["loginctl", "disable-linger", pw.pw_name], check=False)
    run(["systemctl", "stop", "user@%d.service" % pw.pw_uid])


# ── Commands on one site ──────────────────────────────────────

def bring_up(pw, cfg):
    if not in_group(pw.pw_name):
        run(["usermod", "-aG", GROUP_SITES, pw.pw_name])
    write_limits(pw, cfg)
    make_storage(pw, cfg)
    run(["loginctl", "enable-linger", pw.pw_name])
    restart_manager(pw)
    write_in_home(pw, home_files(pw.pw_name, cfg))
    as_user(pw, ["systemctl", "--user", "daemon-reload"])
    as_user(pw, [SETUP_TOOL, "install"])
    as_user(pw, ["systemctl", "--user", "restart", "docker.service"])  # a second approve picks up new settings
    return verify(pw, cfg)


def _start(user, by, action):
    cfg = config()
    pw = account(user, cfg)
    not_during_exam()
    old = record(user)
    if action == "resume" and not old:
        raise Refused("%s was never approved" % user)
    active = [r for r in hosting.site_records() if r.get("state") in ("ready", "setting up") and r["user"] != user]
    if len(active) >= cfg["max_sites"]:
        raise Refused("all %d places are taken" % cfg["max_sites"])
    save_record(user, uid=pw.pw_uid, state="setting up", note="", by=by, changed_at=int(time.time()))
    try:
        checks = bring_up(pw, cfg)
    except Refused as e:
        # Never leave a half-made site with permission to run. The disk stays, so nothing of the student's is lost.
        try:
            switch_off(pw)
        finally:
            save_record(user, state="failed", note=str(e)[:600], changed_at=int(time.time()))
        raise
    changes = {"state": "ready", "note": "", "checks": checks, "changed_at": int(time.time())}
    if action == "approve":
        changes.update(approved_by=by, approved_at=int(time.time()))
    save_record(user, **changes)
    say("%s: ready" % user)


def do_approve(p, by):
    _start(p["user"], by, "approve")


def do_resume(p, by):
    _start(p["user"], by, "resume")


def do_pause(p, by):
    pw = account(p["user"], config())
    not_during_exam()
    if not record(p["user"]):
        raise Refused("%s has no site" % p["user"])
    switch_off(pw)
    save_record(p["user"], state="paused", by=by, changed_at=int(time.time()))
    say("%s: paused. An open terminal keeps the old permission until it is closed." % p["user"])


def do_remove(p, by):
    user = p["user"]
    pw = account(user, config())
    not_during_exam()
    if not record(user):
        raise Refused("%s has no site" % user)
    switch_off(pw)
    run(["loginctl", "terminate-user", user], check=False)  # an open terminal still has the group
    unit = mount_unit(user)
    ps = paths(user)
    for _ in range(20):  # the last processes may still hold the disk for a moment
        if DRY or not os.path.ismount(str(ps["mount"])):
            break
        run(["systemctl", "stop", unit], check=False)
        if os.path.ismount(str(ps["mount"])):
            run(["umount", str(ps["mount"])], check=False)
            time.sleep(0.5)
    if not DRY and os.path.ismount(str(ps["mount"])):
        raise Refused("the disk of %s is still in use" % user)
    run(["systemctl", "disable", unit], check=False)
    run(["rm", "-f", str(UNITS / unit), str(dropin(pw.pw_uid))])
    run(["rmdir", "--ignore-fail-on-non-empty", str(dropin(pw.pw_uid).parent)], check=False)
    run(["rmdir", str(ps["mount"])], check=False)
    run(["systemctl", "daemon-reload"])
    if p.get("delete"):
        run(["rm", "-f", str(ps["img"]), str(ps["record"])])
        say("%s: removed, storage deleted" % user)
    else:
        save_record(user, state="ended", by=by, changed_at=int(time.time()))
        say("%s: removed. Its disk image is kept: %s" % (user, ps["img"]))


ACTION_RUN = {"approve": do_approve, "pause": do_pause, "resume": do_resume, "remove": do_remove}


def act(action, params, by):
    params = hosting.clean_request(action, params)
    with locked():
        ACTION_RUN[action](params, by)


# ── Exams: every student's Docker off, and back on ────────────
#
# Not offered to the website: only `examctl harden on` and `off` call these. A plain chmod closes the gate for everybody,
# also for a terminal that was opened before, and it survives a restart in the middle of an exam.

def exam_stop_file():
    return hosting.var_dir() / "exam-stop.json"


def subuid_ranges(user, uid):
    out = []
    for line in Path("/etc/subuid").read_text().splitlines():
        parts = line.strip().split(":")
        if len(parts) == 3 and parts[0] in (user, str(uid)) and parts[1].isdigit() and parts[2].isdigit():
            out.append(range(int(parts[1]), int(parts[1]) + int(parts[2])))
    return out


def container_processes(accounts):
    """Every process of these accounts that lives in a user namespace of its own: rootless Docker and its containers, however
    they were started. An ordinary shell, and the exam terminal, are never in this list."""
    host = os.readlink("/proc/1/ns/user")
    ranges = {pw.pw_name: subuid_ranges(pw.pw_name, pw.pw_uid) for pw in accounts}
    found = []
    for pid in (int(p) for p in os.listdir("/proc") if p.isdigit()):
        try:
            status = Path("/proc/%d/status" % pid).read_text()
            uid = int(re.search(r"^Uid:\t(\d+)", status, re.M).group(1))
            owner = next((pw.pw_name for pw in accounts if uid == pw.pw_uid or any(uid in r for r in ranges[pw.pw_name])), None)
            if owner and os.readlink("/proc/%d/ns/user" % pid) != host:
                found.append((pid, owner))
        except (OSError, AttributeError):
            continue  # it ended while we looked
    return found


def hosting_accounts():
    """Everyone who has, or had, permission: an old terminal may still hold a Docker of a paused student."""
    names = {r["user"] for r in hosting.site_records()}
    with contextlib.suppress(KeyError):
        names |= set(grp.getgrnam(GROUP_SITES).gr_mem)
    out = []
    for name in sorted(names):
        with contextlib.suppress(KeyError):
            out.append(pwd.getpwnam(name))
    return out


def installed():
    """The exam switch needs the site records, not the settings: a broken config.json must not keep student Docker running."""
    if not (hosting.var_dir() / "sites").is_dir():
        raise Refused("hosting is not installed on this server (no %s)" % (hosting.var_dir() / "sites"))


def set_gate(open_):
    for path, mode, _normal in GATED:
        run(["chmod", mode if open_ else mode[:-2] + "00", path])


def cmd_exam_stop(a):
    need_root()
    installed()
    with locked():
        accounts = hosting_accounts()
        ready = {r["user"] for r in hosting.site_records() if r.get("state") == "ready"}
        old = hosting.read_json(exam_stop_file(), {}) or {}  # hardening turned on twice must not forget the first list
        users = sorted(ready | set(old.get("users", [])))
        if not DRY:  # written before anything is stopped, so a crash can still be undone
            hosting.write_json_atomic(exam_stop_file(), {"users": users, "at": old.get("at") or int(time.time())})
        set_gate(False)
        units = ["user@%d.service" % pw.pw_uid for pw in accounts]
        if units:
            try:
                run(["systemctl", "stop"] + units, check=False, timeout=40)
            except Refused:
                run(["systemctl", "kill", "-s", "KILL"] + units, check=False)
        if DRY:
            return
        for _ in range(20):
            left = container_processes(accounts)
            if not left:
                break
            for pid, _owner in left:
                with contextlib.suppress(ProcessLookupError):
                    os.kill(pid, signal.SIGKILL)
            time.sleep(0.25)
        if left:
            raise Refused("student containers are STILL RUNNING for: %s" % ", ".join(sorted({o for _p, o in left})))
        still = [p for p, _m, _n in GATED if os.stat(p).st_mode & 0o077]
        if still:
            raise Refused("students can still start Docker: %s" % ", ".join(still))
        say("student Docker is stopped (%d portfolio sites offline)" % len(users))


def cmd_exam_start(a):
    need_root()
    installed()
    why = exam_reason()
    if why and why != "an exam is open":  # an open exam without hardening allows student Docker; anything else does not
        raise Refused("not now: %s" % why)
    with locked():
        old = hosting.read_json(exam_stop_file(), {}) or {}
        set_gate(True)
        back = []
        for user in old.get("users", []):
            with contextlib.suppress(KeyError):
                if in_group(user) and (record(user) or {}).get("state") == "ready":
                    back.append(pwd.getpwnam(user))
        if back:  # restart, not start: after a reboot during the exam the session runs, with Docker given up
            run(["systemctl", "restart"] + ["user@%d.service" % pw.pw_uid for pw in back], check=False)
        if DRY:
            return
        waiting = list(back)
        for _ in range(40):
            waiting = [pw for pw in waiting if as_user(pw, ["systemctl", "--user", "is-active", "docker.service"], check=False,
                                                       shown=QUIET).stdout.strip() != "active"]
            if not waiting:
                break
            time.sleep(1)
        with contextlib.suppress(FileNotFoundError):
            exam_stop_file().unlink()
        if waiting:
            raise Refused("these portfolio sites did not come back: %s. Try `hostctl resume USER`"
                          % ", ".join(pw.pw_name for pw in waiting))
        say("student Docker is back (%d portfolio sites)" % len(back))


def cmd_exam_status(a):
    ready = sum(1 for r in hosting.site_records() if r.get("state") == "ready")
    if exam_stop_file().exists():
        left = container_processes(hosting_accounts())
        say("student Docker: stopped" + (", BUT %d container processes are running" % len(left) if left else ""))
    else:
        say("student Docker: allowed (%d portfolio sites)" % ready)


# ── Status ────────────────────────────────────────────────────

def cmd_status(a):
    records = [r for r in hosting.site_records() if not a.user or r["user"] == a.user]
    rows = []
    for r in records:
        m = hosting.metrics(r["user"], int(r.get("uid") or 0))
        m["disk_speed"] = hosting.speed_in_force(r["user"], int(r.get("uid") or 0))
        rows.append(dict(r, live=m))
    if a.json:
        say(json.dumps(rows, indent=1, sort_keys=True))
        return
    why = exam_reason()
    say("exam: %s%s" % (why or "none", "; student Docker is stopped" if exam_stop_file().exists() else ""))
    if not rows:
        say("no sites")
    mb = lambda n: "-" if n is None else "%d" % (n // 1048576)  # noqa: E731
    for r in rows:
        m = r["live"]
        say("%-28s %-10s containers %d  memory %s of %s MB  processes %s  disk %s of %s MB, %s%s"
            % (r["user"], r.get("state"), m["containers"], mb(m["memory_used"]), mb(m["memory_max"]),
               "-" if m["tasks"] is None else m["tasks"], mb(m["disk_used"]), mb(m["disk_size"]),
               "at most %d MB/s written" % (m["disk_speed"]["wbps"] // 1000000) if (m["disk_speed"] or {}).get("wbps")
               else "no speed limit" if m["on"] else "off",
               "  " + r["note"] if r.get("note") else ""))


# ── Install and uninstall ─────────────────────────────────────

def statoverride(path):
    return probe(["dpkg-statoverride", "--list", path]).stdout.strip()


def close_gate():
    """Only the approved group may start rootless Docker. dpkg-statoverride keeps this through package updates."""
    for path, mode, _normal in GATED:
        rule = statoverride(path)
        if rule == "root %s %s %s" % (GROUP_SITES, mode, path):
            continue
        if rule:
            raise Refused("another rule already exists for %s: %s" % (path, rule))
        run(["dpkg-statoverride", "--update", "--add", "root", GROUP_SITES, mode, path])


def open_gate():
    for path, _mode, normal in GATED:
        if statoverride(path):
            run(["dpkg-statoverride", "--remove", path])
            run(["chown", "root:root", path])
            run(["chmod", normal, path])


def cmd_install(a):
    need_root()
    for tool, package in ((ROOTLESSKIT, "docker-ce-rootless-extras"), (SETUP_TOOL, "docker-ce-rootless-extras"),
                          ("/usr/bin/newuidmap", "uidmap"), ("/usr/bin/docker", "docker-ce-cli"),
                          ("/usr/sbin/runuser", "util-linux"), ("/usr/sbin/mkfs.ext4", "e2fsprogs")):
        if not os.path.exists(tool):
            raise Refused("%s is missing (apt install %s)" % (tool, package))
    if probe(["stat", "-fc", "%T", "/sys/fs/cgroup"]).stdout.strip() != "cgroup2fs":
        raise Refused("this server does not use cgroup v2, so the limits would not work")
    old = hosting.read_json(hosting.etc_dir() / "config.json", {}) or {}
    raw = dict(old)
    if a.roster:
        raw["roster"] = str(Path(a.roster).resolve())
    if a.test_user is not None:
        raw["test_users"] = sorted(set(a.test_user))
    for key in ("max_sites", "disk_gb", "keep_free_gb"):
        if getattr(a, key) is not None:
            raw[key] = getattr(a, key)
    try:
        cfg = hosting.clean_config(raw)
    except ValueError as e:
        raise Refused(str(e))
    if not cfg["roster"]:
        raise Refused("--roster FILE is needed the first time (the website's roster.json)")
    roster_users(cfg["roster"])

    for g in (GROUP_SITES, GROUP_API):
        if probe(["getent", "group", g]).returncode != 0:
            run(["groupadd", "--system", g])
    if a.api_user:
        run(["usermod", "-aG", GROUP_API, a.api_user])

    if _HERE != OPT:
        mkdir(OPT, 0o755)
        for name in ("hostctl.py", "hosting.py"):
            write(OPT / name, (_HERE / name).read_text(encoding="utf-8"), 0o755 if name == "hostctl.py" else 0o644)
        for src in sorted((_HERE / "starter").rglob("*")):
            if src.is_file():
                write(OPT / "starter" / src.relative_to(_HERE / "starter"), src.read_text(encoding="utf-8"))
    run(["ln", "-sfn", str(OPT / "hostctl.py"), str(LINK)])

    write(hosting.etc_dir() / "config.json", json.dumps(cfg, indent=1, sort_keys=True) + "\n", 0o640, GROUP_API)
    var = hosting.var_dir()
    mkdir(var, 0o755)
    mkdir(var / "sites", 0o750, GROUP_API)
    mkdir(var / "img", 0o700)
    mkdir(var / "data", 0o711)
    mkdir(var / "requests", 0o750, GROUP_API)
    for name in ("tmp", "queue", "work", "done"):
        mkdir(var / "requests" / name, 0o2770, GROUP_API)

    close_gate()

    write(UNITS / (AGENT + ".path"), """[Unit]
Description=ITC OS hosting: requests from the website

[Path]
DirectoryNotEmpty={queue}

[Install]
WantedBy=multi-user.target
""".format(queue=hosting.req_dir("queue")))
    write(UNITS / (AGENT + ".service"), """[Unit]
Description=ITC OS hosting: run requests from the website (root)

[Service]
Type=oneshot
Environment=PYTHONUNBUFFERED=1
ExecStart=/usr/bin/python3 -I {opt}/hostctl.py agent
""".format(opt=OPT))
    run(["systemctl", "daemon-reload"])
    run(["systemctl", "enable", "--now", AGENT + ".path"])
    say("installed. Next: hostctl approve USER")


def cmd_uninstall(a):
    need_root()
    left = [r["user"] for r in hosting.site_records()]
    images = sorted(p.name for p in (hosting.var_dir() / "img").glob("*")) if (hosting.var_dir() / "img").is_dir() else []
    if left or images:
        raise Refused("sites are left: %s. Use `hostctl remove USER --delete-storage` first." % ", ".join(left or images))
    run(["systemctl", "disable", "--now", AGENT + ".path"], check=False)
    run(["rm", "-f", str(UNITS / (AGENT + ".path")), str(UNITS / (AGENT + ".service")), str(LINK)])
    run(["systemctl", "daemon-reload"])
    open_gate()
    run(["rm", "-rf", str(hosting.var_dir()), str(hosting.etc_dir()), str(OPT)])
    for g in (GROUP_SITES, GROUP_API):
        run(["groupdel", g], check=False)
    say("uninstalled. The uidmap package stays.")


# ── The website's root helper ─────────────────────────────────

def run_request(path, rid):
    result = {"id": rid, "action": "", "params": {}, "by": "", "at": None, "ok": False, "output": ""}
    out = io.StringIO()
    try:
        fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_size > hosting.REQ_MAX_BYTES:
                raise ValueError("not a plain request file")
            body = json.loads(f.read(hosting.REQ_MAX_BYTES + 1).decode("utf-8"))
        if not isinstance(body, dict) or body.get("id") != rid:
            raise ValueError("bad request")
        result.update(by=str(body.get("by", ""))[:40], at=body.get("at") if isinstance(body.get("at"), (int, float)) else None)
        result["params"] = hosting.clean_request(body.get("action"), body.get("params"))
        result["action"] = body["action"]
        with contextlib.redirect_stdout(out):
            act(result["action"], result["params"], result["by"])
        result["ok"] = True
    except (Refused, ValueError, OSError) as e:
        out.write("refused: %s\n" % e)
    except Exception as e:  # never leave a request behind: the path unit would start again and again
        out.write("error: %r\n" % (e,))
    result["output"] = out.getvalue()[-4000:]
    result["done_at"] = round(time.time(), 3)
    return result


def _discard(path):
    try:
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
        else:
            os.unlink(path)
    except OSError:
        pass


def agent_once():
    queue = hosting.req_dir("queue")

    def sent(name):  # oldest first: the order the buttons were pressed
        try:
            return (os.lstat(queue / name).st_mtime, name)
        except OSError:
            return (0, name)
    names = sorted(os.listdir(queue), key=sent)
    for name in names:
        src, work = queue / name, hosting.req_dir("work") / name
        if not hosting.REQ_FILE_RE.match(name) or os.path.islink(src) or not os.path.isfile(src):
            _discard(src)
            continue
        try:
            os.replace(src, work)
        except OSError:
            _discard(src)
            continue
        result = run_request(work, name[:-5])
        done = hosting.req_dir("done") / name
        try:
            hosting.write_json_atomic(done, result)
            shutil.chown(str(done), "root", GROUP_API)
        finally:
            _discard(work)
    return bool(names)


def cmd_agent(a):
    need_root()
    if _HERE != OPT:
        raise Refused("the agent runs only from %s, the root-owned copy" % OPT)
    while agent_once():
        pass


def main(argv=None):
    global DRY
    ap = argparse.ArgumentParser(prog="hostctl", description=__doc__.split("\n\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="print the changes without making them")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("install")
    s.add_argument("--roster", help="the website's roster.json")
    s.add_argument("--api-user", help="the account the website's API runs as")
    s.add_argument("--test-user", action="append", help="an account that is not on the roster but may be approved")
    s.add_argument("--max-sites", type=int)
    s.add_argument("--disk-gb", type=int)
    s.add_argument("--keep-free-gb", type=int)
    sub.add_parser("uninstall")
    for name in hosting.ACTIONS:
        s = sub.add_parser(name)
        s.add_argument("user")
        if name == "remove":
            s.add_argument("--delete-storage", action="store_true", help="delete the student's images, volumes and disk")
    s = sub.add_parser("status")
    s.add_argument("user", nargs="?")
    s.add_argument("--json", action="store_true")
    sub.add_parser("agent")
    for name in ("exam-stop", "exam-start", "exam-status"):
        sub.add_parser(name)
    a = ap.parse_args(argv)
    DRY = a.dry_run
    try:
        if a.cmd in hosting.ACTIONS:
            need_root()
            params = {"user": a.user}
            if a.cmd == "remove":
                params["delete"] = a.delete_storage
            act(a.cmd, params, os.environ.get("SUDO_USER") or "root")
        else:
            {"install": cmd_install, "uninstall": cmd_uninstall, "status": cmd_status, "agent": cmd_agent,
             "exam-stop": cmd_exam_stop, "exam-start": cmd_exam_start, "exam-status": cmd_exam_status}[a.cmd](a)
    except (Refused, ValueError) as e:
        sys.exit("hostctl: %s" % e)


if __name__ == "__main__":
    main()
