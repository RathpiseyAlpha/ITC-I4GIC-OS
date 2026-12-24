"""Portfolio hosting on the website: a student asks, the instructor decides, the root helper does it.

This module never changes the server itself. It keeps the requests (portfolios.json, private to the service account) and
queues approve, pause, resume and remove for `hostctl` (server/hosting/). Without that helper on the server, the pages show
nothing. A student's Cloudflare tunnel token is never asked for, sent or stored here.
"""
import importlib.util
import ipaddress
import json
import os
import re
import socket
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import jsonify, request

STORE = Path(os.environ.get("ITC_PORTFOLIO_FILE", str(Path(__file__).resolve().parent / "portfolios.json")))
LIB = Path(os.environ.get("ITC_HOSTING_LIB", "/opt/itc-os-hosting/hosting.py"))
NEEDS = ("static", "backend", "database")
HOST_RE = re.compile(r"^(?=.{4,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]\Z")
DATE_RE = re.compile(r"^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\Z")
NOT_OWN = ("trycloudflare.com", "localhost", "local", "internal", "test", "example", "invalid")
CHECK_EVERY_S = 120
SLOW_S = 180      # the helper needs about ten seconds; after this the instructor is told that something is wrong
SLOW_TEXT = "The server's hosting helper has not answered yet. On the server: systemctl status itc-os-hosting.path"
# What the instructor may do in each state
ALLOWED = {"approve": ("pending", "failed"), "refuse": ("pending",), "pause": ("ready",), "resume": ("paused",),
           "remove": ("ready", "paused", "failed")}

_lock = threading.Lock()
_lib = {"mod": None}
_checks = {}      # user -> {"host", "at", "result"}
_checking = threading.Lock()
_cpu = {}         # user -> (time, cpu_usec, percent)


def load_hosting():
    """The shared hosting module when hosting is installed on this server, else None."""
    if _lib["mod"] is None and LIB.is_file():
        spec = importlib.util.spec_from_file_location("itc_hosting", str(LIB))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _lib["mod"] = mod
    mod = _lib["mod"]
    try:
        return mod if mod and mod.load_config() else None
    except ValueError:
        return None


# ── The requests ──────────────────────────────────────────────

def _load():
    """Never hides a damaged file: writing over it would lose every request."""
    if not STORE.exists():
        return {}
    with open(STORE, "r", encoding="utf-8") as f:
        return json.load(f)


def _save(data):
    """Must be called with _lock held."""
    tmp = STORE.with_suffix(".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, sort_keys=True)
    os.replace(str(tmp), str(STORE))


def clean_host(text):
    """'https://Portfolio.Example.com/' -> 'portfolio.example.com', or ValueError with a text for the student."""
    host = str(text or "").strip().lower()
    host = re.sub(r"^https?://", "", host).rstrip("/")
    if not HOST_RE.match(host):
        raise ValueError("Write only the address of your site, such as portfolio.yourdomain.com.")
    if any(host == d or host.endswith("." + d) for d in NOT_OWN):
        raise ValueError("Use an address on your own domain. This one cannot be used for hosting.")
    return host


# ── Is the site online? ───────────────────────────────────────

def check_site(host):
    """'online', or why not. The student controls this name and its DNS, so it must never lead to this server's own network:
    HTTPS on port 443 only, public IPv4 only, connected to the very address that was checked, and no redirect is followed."""
    try:
        found = {i[4][0] for i in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)}
    except (OSError, UnicodeError):
        return "no DNS record yet"
    if not found or not all(ipaddress.ip_address(a).is_global for a in found):
        return "address is not public"
    try:
        with socket.create_connection((sorted(found)[0], 443), timeout=5) as raw:
            with ssl.create_default_context().wrap_socket(raw, server_hostname=host) as s:
                s.settimeout(5)
                s.sendall(("GET / HTTP/1.1\r\nHost: %s\r\nUser-Agent: portfolio-check\r\nConnection: close\r\n\r\n" % host).encode())
                line = s.recv(64)
    except ssl.SSLError:
        return "certificate problem"
    except OSError:
        return "not answering"
    m = re.match(rb"^HTTP/1\.[01] (\d{3})", line)
    code = int(m.group(1)) if m else 0
    if 200 <= code < 400:
        return "online"
    return {530: "tunnel is not running", 502: "tunnel cannot reach the site", 403: "answers 403, files not readable"}.get(
        code, "answers with error %d" % code if code else "not answering")


def _refresh_checks(wanted):
    """Look again at sites whose last answer is old, in the background: a page never waits for a student's site."""
    now = time.time()
    stale = [(u, h) for u, h in wanted.items() if _checks.get(u, {}).get("host") != h or now - _checks[u]["at"] > CHECK_EVERY_S]
    if not stale or not _checking.acquire(blocking=False):
        return

    def work():
        try:
            with ThreadPoolExecutor(5) as pool:
                for (user, host), result in zip(stale, pool.map(lambda x: check_site(x[1]), stale)):
                    _checks[user] = {"host": host, "at": time.time(), "result": result}
        finally:
            _checking.release()
    threading.Thread(target=work, daemon=True).start()


# ── One student's hosting, from the request, the helper's record and the live numbers ──

def why(output):
    """The helper's reason: everything after its last 'refused:', without the list of steps before it."""
    text = re.split(r"(?m)^(?:refused|error): ", str(output or ""))[-1]
    return " ".join(text.replace("[ERROR]", " ").split())[:400] or "The server did not say why."


def _state(h, entry, rec):
    """(state, text). The helper's own record decides; a click only says 'working' until the helper has answered."""
    slow = SLOW_TEXT if time.time() - entry.get("asked_at", time.time()) > SLOW_S else ""
    job = h.request_status(entry["rid"]) if entry.get("rid") else None
    if job and job["status"] != "done":
        return "working", slow
    if entry["state"] in ("pending", "refused"):
        return entry["state"], entry.get("reason", "")
    said = ""
    if job and not job.get("ok"):
        said = why(job.get("output"))
    known = {"ready": "ready", "paused": "paused", "ended": "ended", "failed": "failed", "setting up": "working"}
    state = known.get((rec or {}).get("state"))
    if state is None:
        state = "failed" if said else "ended"
    return state, said or (rec or {}).get("note", "") or (slow if state == "working" else "")


def _cpu_percent(user, usec):
    if usec is None:
        return None
    now = time.time()
    last = _cpu.get(user)
    if last and now - last[0] < 2:
        return last[2]
    percent = round(max(0, usec - last[1]) / (now - last[0]) / 10000, 1) if last and usec >= last[1] else None
    _cpu[user] = (now, usec, percent)
    return percent


def view(h, user, entry, rec):
    state, text = _state(h, entry, rec)
    out = {k: entry.get(k) for k in ("host", "needs", "at", "decided_at", "until")}
    out.update(state=state, text=text, action=entry.get("action") if state == "working" else None)
    if state in ("ready", "paused") and rec:
        m = h.metrics(user, int(rec.get("uid") or 0))
        out["live"] = {"containers": m["containers"], "memory": m["memory_used"], "memory_max": m["memory_max"],
                       "disk": m["disk_used"], "disk_size": m["disk_size"], "cpu": _cpu_percent(user, m["cpu_usec"])}
        check = _checks.get(user)
        if state == "ready" and check and check["host"] == entry["host"]:
            out["online"], out["checked_at"] = check["result"], int(check["at"])
    return out


def _all(h):
    records = {r["user"]: r for r in h.site_records()}
    views = {u: view(h, u, e, records.get(u)) for u, e in _load().items()}
    return views


def _facts(h, views):
    cfg = h.load_config()
    return {"places": cfg["max_sites"], "used": sum(1 for v in views.values() if v["state"] in ("ready", "working")),
            "memory": cfg["memory"], "disk_gb": cfg["disk_gb"], "exam": (h.var_dir() / "exam-stop.json").exists()}


def _wanted(views):
    return {u: v["host"] for u, v in views.items() if v["state"] == "ready"}


# ── Routes ────────────────────────────────────────────────────

def register(app, auth_required, admin_required, students, user_to_sid):
    def body():
        b = request.get_json(silent=True)
        return b if isinstance(b, dict) else {}

    def fail(text, code=400):
        return jsonify({"error": text}), code

    def me():
        user = request._session["username"]
        return user if user in user_to_sid else None

    @app.route("/api/my/portfolio")
    @auth_required
    def route_my_portfolio():
        h, user = load_hosting(), me()
        if not h or not user:
            return jsonify({"available": False})
        views = _all(h)
        _refresh_checks({u: x for u, x in _wanted(views).items() if u == user})
        mine = views.get(user)
        if mine and mine["state"] != "refused":
            mine["text"] = ""  # the helper's own words are for the instructor
        return jsonify({"available": True, "mine": mine, "user": user, "facts": _facts(h, views)})

    @app.route("/api/my/portfolio", methods=["POST"])
    @auth_required
    def route_my_portfolio_post():
        h, user = load_hosting(), me()
        if not h or not user:
            return fail("Hosting is not available for this account.", 404)
        b = body()
        with _lock:
            data, views = _load(), _all(h)
            mine = views.get(user)
            if b.get("withdraw") is True:
                if not mine or mine["state"] != "pending":
                    return fail("There is no waiting request to withdraw.", 409)
                del data[user]
                _save(data)
                return jsonify({"ok": True})
            if mine and mine["state"] not in ("pending", "refused", "ended"):
                return fail("Your hosting is already approved. Ask your instructor for a change.", 409)
            try:
                host = clean_host(b.get("host"))
            except ValueError as e:
                return fail(str(e))
            if b.get("needs") not in NEEDS:
                return fail("Choose what your site needs.")
            if b.get("agree") is not True:
                return fail("Read the rules and tick the box first.")
            if any(v["host"] == host and v["state"] not in ("refused", "ended") for u, v in views.items() if u != user):
                return fail("Another student already asked for this address.", 409)
            data[user] = {"host": host, "needs": b["needs"], "at": int(time.time()), "state": "pending"}
            _save(data)
        return jsonify({"ok": True})

    @app.route("/api/admin/portfolios")
    @admin_required
    def route_admin_portfolios():
        h = load_hosting()
        if not h:
            return jsonify({"available": False})
        views = _all(h)
        _refresh_checks(_wanted(views))
        rows = []
        for user, v in views.items():
            sid = user_to_sid.get(user, "")
            rows.append(dict(v, user=user, id=sid, name=students.get(sid, {}).get("name", user)))
        return jsonify({"available": True, "rows": rows, "facts": _facts(h, views)})

    @app.route("/api/admin/portfolios", methods=["POST"])
    @admin_required
    def route_admin_portfolios_post():
        h = load_hosting()
        if not h:
            return fail("Hosting is not installed on this server.", 404)
        b = body()
        user, action = b.get("user"), b.get("action")
        if not isinstance(action, str) or action not in ALLOWED:
            return fail("Unknown action.")
        with _lock:
            data, views = _load(), _all(h)
            if not isinstance(user, str) or user not in views:
                return fail("This student has no request.", 404)
            facts, state, entry = _facts(h, views), views[user]["state"], data[user]
            if state not in ALLOWED[action]:
                return fail("This request changed in the meantime. Cancel to see the newest state.", 409)
            if action == "approve" and b.get("host") != entry["host"]:  # the student can still change a waiting request
                return fail("The student changed the address to %s. Cancel, then look at it again." % entry["host"], 409)
            if facts["exam"] and action != "refuse":
                return fail("Student Docker is stopped for an exam. Turn hardening off first.", 409)
            now = int(time.time())
            if action == "refuse":
                reason = str(b.get("reason") or "").strip()[:300]
                if not reason:
                    return fail("Write a reason. The student sees it.")
                entry.update(state="refused", reason=reason, decided_at=now)
                entry.pop("rid", None)
            else:
                if action in ("approve", "resume") and facts["used"] >= facts["places"]:
                    return fail("All %d places are taken. Pause or remove a site first." % facts["places"], 409)
                params = {"user": user}
                if action == "approve":
                    until = b.get("until") or None
                    if until is not None and not (isinstance(until, str) and DATE_RE.match(until)):
                        return fail("The end date is not valid.")
                    entry.update(until=until, decided_at=now)
                if action == "remove":
                    params["delete"] = b.get("delete") is True
                try:
                    rid = h.submit_request(action, params, request._session["username"])
                except OSError:
                    return fail("The server's hosting helper cannot be reached.", 500)
                entry.update(state="approved", rid=rid, action=action, asked_at=now)
            _save(data)
        return jsonify({"ok": True})
