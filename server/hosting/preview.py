#!/usr/bin/env python3
"""Local preview of the portfolio pages: the real API and site, made-up students, and a stand-in for the root helper.

    python3 server/hosting/preview.py [--port 8140] [--exam]      # Linux or WSL, needs flask and flask-cors

Log in as `instructor` (admin panel > Portfolios) or as fake01 to fake08 (Profile), password `test`. Nothing here touches a
real server: requests are answered by a thread after a few seconds, and the live numbers are invented.
"""
import argparse
import json
import os
import shutil
import signal
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
MB, GB = 1048576, 1073741824
PEOPLE = {"fake01": "CHAN Dara", "fake02": "KEO Sina", "fake03": "LIM Sophea", "fake04": "TEP Malis", "fake05": "PHAN Chenda",
          "fake06": "SAMPLE Six", "fake07": "SAMPLE Seven", "fake08": "SAMPLE Eight"}
# Addresses under example.com belong to nobody, on purpose: this file is public.
# user: (address, needs, days ago, request state, helper state, containers, memory MB, disk MB, cpu %, site check, more)
SITES = {
    "fake02": ("sina.example.com", "static", 0, "pending", None, 0, 0, 0, 0, None, {}),
    "fake03": ("sophea.example.com", "database", 1, "pending", None, 0, 0, 0, 0, None, {}),
    "fake04": ("portfolio.malis.example.com", "static", 12, "approved", "ready", 2, 158, 141, 0.4, "online", {"until": "2027-07-31"}),
    "fake05": ("chenda.example.com", "backend", 9, "approved", "ready", 3, 671, 2890, 6.2, "tunnel cannot reach the site", {"until": "2027-07-31"}),
    "fake06": ("six.example.com", "static", 2, "approved", "ready", 0, 71, 1, 0.1, "no DNS record yet", {}),
    "fake07": ("seven.example.com", "backend", 20, "approved", "paused", 0, None, 512, 0, None, {"until": "2027-02-28"}),
    "fake08": ("eight.example.com", "static", 3, "refused", None, 0, 0, 0, 0, None,
               {"reason": "This address belongs to someone else. Please use a domain that you own."}),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8140)
    ap.add_argument("--exam", action="store_true", help="show the pages as they are while the server is hardened")
    a = ap.parse_args()
    for sig in (signal.SIGTERM, signal.SIGHUP):  # stopping the preview still clears its temporary folder
        signal.signal(sig, lambda *_: sys.exit(0))
    tmp = Path(tempfile.mkdtemp(prefix="portfolio-preview-"))
    try:
        serve(a, tmp)
    finally:
        shutil.rmtree(str(tmp), ignore_errors=True)


def serve(a, tmp):
    for d in ("etc", "var/sites", "var/requests/tmp", "var/requests/queue", "var/requests/work", "var/requests/done", "api"):
        (tmp / d).mkdir(parents=True)
    for name in ("app.py", "portfolio.py"):
        shutil.copy(str(REPO / "app/server" / name), str(tmp / "api" / name))
    roster = {"e2099%04d" % (i + 1): {"user": u, "name": n} for i, (u, n) in enumerate(PEOPLE.items())}
    (tmp / "roster.json").write_text(json.dumps(roster))
    (tmp / "etc/config.json").write_text(json.dumps({"roster": str(tmp / "roster.json")}))
    os.environ.update(ITC_HOSTING_ETC=str(tmp / "etc"), ITC_HOSTING_VAR=str(tmp / "var"), ITC_HOSTING_LIB=str(HERE / "hosting.py"),
                      ITC_OS_ROSTER=str(tmp / "roster.json"), ITC_OS_ADMINS="instructor", ITC_EXAM_ETC=str(tmp / "none"),
                      ITC_PORTFOLIO_FILE=str(tmp / "portfolios.json"))
    sys.path.insert(0, str(tmp / "api"))
    import app as api
    import portfolio
    hosting = portfolio.load_hosting()
    now, store, started = int(time.time()), {}, time.time()

    def record(user, state, **more):
        hosting.write_json_atomic(tmp / "var/sites" / (user + ".json"), dict({"user": user, "uid": 1, "state": state}, **more))

    for user, (host, needs, ago, state, helper, *_live, more) in SITES.items():
        store[user] = dict({"host": host, "needs": needs, "at": now - ago * 86400 - 3000, "state": state}, **more)
        if helper:
            record(user, helper)
    (tmp / "portfolios.json").write_text(json.dumps(store))
    if a.exam:
        (tmp / "var/exam-stop.json").write_text("{}")

    def metrics(user, _uid):
        s = SITES.get(user)
        if not s or not s[4]:  # approved a moment ago in this preview: Docker runs, nothing is deployed
            s = (0,) * 5 + (0, 71, 1, 0.1)
        return {"containers": s[5], "memory_used": None if s[6] is None else s[6] * MB, "memory_max": 768 * MB,
                "cpu_usec": int((time.time() - started) * s[8] * 10000), "disk_used": s[7] * MB, "disk_size": int(4.84 * GB)}

    def helper():
        """What hostctl does, without doing it: read the request, wait, write the site record and the answer."""
        after = {"approve": "ready", "resume": "ready", "pause": "paused", "remove": "ended"}
        while True:
            for path in sorted((tmp / "var/requests/queue").glob("*.json")):
                req = json.loads(path.read_text())
                time.sleep(5)
                record(req["params"]["user"], after[req["action"]])
                hosting.write_json_atomic(tmp / "var/requests/done" / path.name, {"id": req["id"], "ok": True, "output": "ready"})
                path.unlink()
            time.sleep(0.3)

    hosting.metrics = metrics
    portfolio.check_site = lambda host: next((s[9] for s in SITES.values() if s[0] == host and s[9]), "no DNS record yet")
    api.verify_password = lambda user, password: password == "test" and (user == "instructor" or user in PEOPLE)
    threading.Thread(target=helper, daemon=True).start()

    from flask import Response, send_from_directory

    @api.app.route("/app/js/env.js")
    def env_js():
        return Response("window.__ENV = {serverUrl: location.origin};", mimetype="text/javascript")

    @api.app.route("/", defaults={"path": "index.html"})
    @api.app.route("/<path:path>")
    def site(path):
        return send_from_directory(str(REPO), path, max_age=0)

    print("http://localhost:%d/  log in as instructor or fake01 to fake08, password test" % a.port, flush=True)
    api.app.run(host="0.0.0.0", port=a.port, threaded=True)


if __name__ == "__main__":
    main()
