#!/usr/bin/env python3
"""Checks for the portfolio routes of the website: python3 server/hosting/test_portfolio.py   (Linux or WSL, needs flask)

The real API, its real sign-in, the real shared module and the real request queue of `hostctl agent` run here, in a temporary
folder. Only the steps that change a system (accounts, disk, limits, Docker) are replaced. Nothing leaves this computer: the
online check talks to a small HTTPS server started by the test.
"""
import contextlib
import io
import json
import os
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "app" / "server")]
import hosting  # noqa: E402
import hostctl  # noqa: E402

PEOPLE = {"e1": ("one", "Student One"), "e2": ("two", "Student Two"), "e3": ("three", "Student Three")}
TMP = tempfile.TemporaryDirectory()
ROOT = Path(TMP.name)
(ROOT / "roster.json").write_text(json.dumps({sid: {"user": u, "name": n} for sid, (u, n) in PEOPLE.items()}))
with mock.patch.dict(os.environ, ITC_OS_ROSTER=str(ROOT / "roster.json"), ITC_OS_ADMINS="teacher",
                     ITC_PORTFOLIO_FILE=str(ROOT / "none.json"), ITC_HOSTING_LIB=str(HERE / "hosting.py")), \
        contextlib.redirect_stdout(io.StringIO()):
    import app as api
    import portfolio
api._SESSIONS_FILE = ROOT / "sessions.json"  # never the real sign-ins of this computer
SIGNED_IN = {u: {"Authorization": "Bearer " + api.create_session(u)[0]} for u in ("teacher", "one", "two", "three", "visitor")}


class Base(unittest.TestCase):
    def patch(self, target, name, value):
        p = mock.patch.object(target, name, value)
        p.start()
        self.addCleanup(p.stop)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        for d in ("etc", "var/sites", "var/img", "var/requests/tmp", "var/requests/queue", "var/requests/work", "var/requests/done"):
            (self.base / d).mkdir(parents=True)
        env = mock.patch.dict(os.environ, ITC_HOSTING_ETC=str(self.base / "etc"), ITC_HOSTING_VAR=str(self.base / "var"))
        env.start()
        self.addCleanup(env.stop)
        self.configure(max_sites=2)
        self.looked = []
        self.store = self.base / "portfolios.json"
        self.patch(portfolio, "STORE", self.store)
        self.patch(portfolio, "check_site", lambda host: self.looked.append(host) or "online")
        portfolio._checks.clear()
        portfolio._cpu.clear()
        self.client = api.app.test_client()
        self.helper_setup()

    def configure(self, **settings):
        (self.base / "etc/config.json").write_text(json.dumps(dict({"roster": str(ROOT / "roster.json")}, **settings)))

    # The real helper, without the steps that need root
    def helper_setup(self):
        self.broken = None

        def bring_up(pw, _cfg):
            if self.broken:
                raise hostctl.Refused(self.broken)
            return {"docker": "ok"}

        def run(cmd, **_kw):
            if cmd[0] == "rm":
                for path in cmd[2:]:
                    if str(path).startswith(str(self.base)) and os.path.exists(path):
                        os.unlink(path)

        def account(user, _cfg):
            if user == "three":
                raise hostctl.Refused("there is no account three on this server")
            return types.SimpleNamespace(pw_name=user, pw_uid=1500, pw_gid=1500, pw_dir="/nonexistent")

        for name, value in (("bring_up", bring_up), ("run", run), ("account", account), ("switch_off", lambda pw: None),
                            ("exam_reason", lambda: None)):
            self.patch(hostctl, name, value)
        self.patch(hostctl.shutil, "chown", lambda *a, **k: None)

    def helper(self):
        """What systemd does on the server when a request arrives."""
        with contextlib.redirect_stdout(io.StringIO()):
            while hostctl.agent_once():
                pass

    def call(self, user, path, body=None, status=200):
        headers = SIGNED_IN.get(user, {})
        r = self.client.get(path, headers=headers) if body is None else self.client.post(path, headers=headers, json=body)
        self.assertEqual(r.status_code, status, r.data)
        return r.get_json()

    def ask(self, user="one", host="one.site.dev", status=200, **more):
        return self.call(user, "/api/my/portfolio", dict({"host": host, "needs": "static", "agree": True}, **more), status)

    def mine(self, user="one"):
        return self.call(user, "/api/my/portfolio")["mine"]

    def decide(self, action, user="one", status=200, **more):
        body = dict({"user": user, "action": action}, **more)
        if action == "approve":
            body.setdefault("host", (self.row(user) or {}).get("host"))
        return self.call("teacher", "/api/admin/portfolios", body, status)

    def table(self):
        return self.call("teacher", "/api/admin/portfolios")

    def row(self, user="one"):
        return next((r for r in self.table()["rows"] if r["user"] == user), None)

    def running(self, user="one", host="one.site.dev"):
        self.ask(user, host)
        self.decide("approve", user)
        self.helper()
        self.assertEqual(self.row(user)["state"], "ready")


class WhoMayAsk(Base):
    def test_sign_in_is_needed(self):
        for path in ("/api/my/portfolio", "/api/admin/portfolios"):
            self.call(None, path, status=403)
            self.call(None, path, {}, 403)

    def test_a_student_cannot_decide_or_see_the_table(self):
        self.ask()
        self.call("one", "/api/admin/portfolios", status=403)
        self.call("one", "/api/admin/portfolios", {"user": "one", "action": "approve", "host": "one.site.dev"}, 403)
        self.assertEqual(self.mine()["state"], "pending")

    def test_only_roster_students_have_the_section(self):
        for user in ("teacher", "visitor"):
            self.assertEqual(self.call(user, "/api/my/portfolio"), {"available": False})
            self.ask(user, status=404)

    def test_nothing_is_shown_without_hosting_on_the_server(self):
        for text in (None, "{", '{"memory": "lots"}'):
            (self.base / "etc/config.json").unlink()
            if text is not None:
                (self.base / "etc/config.json").write_text(text)
            self.assertEqual(self.call("one", "/api/my/portfolio"), {"available": False}, text)
            self.assertEqual(self.table(), {"available": False}, text)
            self.ask(status=404)
            self.call("teacher", "/api/admin/portfolios", {"user": "one", "action": "approve"}, 404)
            self.configure()

    def test_a_student_sees_only_their_own(self):
        self.ask("two", "secret-plan.dev")
        self.decide("refuse", "two", reason="Private words")
        self.ask("one")
        text = json.dumps(self.call("one", "/api/my/portfolio"))
        for other in ("secret-plan", "Private words", "Student Two", "e2", '"two"'):
            self.assertNotIn(other, text)


class Asking(Base):
    def test_addresses(self):
        for good, kept in (("portfolio.site.dev", "portfolio.site.dev"), (" https://Me.Site.DEV/ ", "me.site.dev"),
                           ("site.dev", "site.dev"), ("xn--bcher-kva.example.com", "xn--bcher-kva.example.com")):
            self.ask(host=good)
            self.assertEqual(self.mine()["host"], kept)
        for bad in ("", None, 5, ["a.dev"], "site", "127.0.0.1", "10.0.0.8", "http://[::1]", "site.dev:8080", "site.dev/admin", "a b.dev",
                    "user@site.dev", "-a.dev", "a-.dev", "a..dev", "site.dev\nHost: x", "<b>.dev", "\u17a2.dev", "a" * 64 + ".dev",
                    "x." * 130 + "dev", "my.trycloudflare.com", "server.local", "db.internal", "localhost", "a.localhost"):
            said = self.ask(host=bad, status=400)["error"]
            self.assertRegex(said, "address", bad)
        self.assertEqual(self.mine()["host"], "xn--bcher-kva.example.com")

    def test_the_form_must_be_complete(self):
        for more in ({"needs": ""}, {"needs": "everything"}, {"needs": None}, {"needs": ["static"]}, {"agree": False}, {"agree": "yes"}):
            self.ask(status=400, **more)
        self.assertIsNone(self.mine())
        self.assertFalse(self.store.exists())

    def test_a_body_that_is_not_an_object(self):
        for raw in ("[]", "null", "{", ""):
            r = self.client.post("/api/my/portfolio", headers=SIGNED_IN["one"], data=raw, content_type="application/json")
            self.assertEqual(r.status_code, 400, raw)
            r = self.client.post("/api/admin/portfolios", headers=SIGNED_IN["teacher"], data=raw, content_type="application/json")
            self.assertEqual(r.status_code, 400, raw)

    def test_the_file_is_private_and_never_holds_a_token(self):
        self.ask(token="made-up-token", TUNNEL_TOKEN="made-up-token", state="approved", rid="0" * 16)
        self.assertEqual(stat.S_IMODE(self.store.stat().st_mode), 0o600)
        self.assertEqual(set(json.loads(self.store.read_text())["one"]), {"host", "needs", "at", "state"})
        self.assertEqual(self.mine()["state"], "pending")

    def test_one_address_one_student(self):
        self.ask("one", "shared.dev")
        self.ask("two", "Shared.dev", 409)
        self.decide("refuse", "one", reason="Not yours")
        self.ask("two", "shared.dev")
        self.ask("one", "shared.dev", 409)

    def test_the_same_address_at_the_same_moment(self):
        codes = self.at_once([lambda u=u: self.post_code(u, "/api/my/portfolio", {"host": "race.dev", "needs": "static", "agree": True})
                              for u in ("one", "two", "three")])
        self.assertEqual(sorted(codes), [200, 409, 409])

    def at_once(self, jobs):
        gate, out = threading.Barrier(len(jobs)), []

        def go(job):
            gate.wait()
            out.append(job())
        threads = [threading.Thread(target=go, args=(j,)) for j in jobs]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return out

    def post_code(self, user, path, body):
        return api.app.test_client().post(path, headers=SIGNED_IN[user], json=body).status_code

    def test_the_last_place_at_the_same_moment(self):
        self.configure(max_sites=1)
        self.ask("one", "one.dev")
        self.ask("two", "two.dev")
        codes = self.at_once([lambda u=u: self.post_code("teacher", "/api/admin/portfolios", {"user": u, "action": "approve", "host": u + ".dev"})
                              for u in ("one", "two")])
        self.assertEqual(sorted(codes), [200, 409])

    def test_change_and_withdraw_only_while_waiting(self):
        self.ask(host="first.dev")
        self.ask(host="second.dev", needs="database")
        self.assertEqual((self.mine()["host"], self.mine()["needs"]), ("second.dev", "database"))
        self.call("one", "/api/my/portfolio", {"withdraw": True})
        self.assertIsNone(self.mine())
        self.call("one", "/api/my/portfolio", {"withdraw": True}, 409)
        self.running()
        self.ask(host="other.dev", status=409)
        self.call("one", "/api/my/portfolio", {"withdraw": True}, 409)
        self.assertEqual(self.mine()["host"], "one.site.dev")

    def test_a_damaged_file_is_never_written_over(self):
        self.store.write_text('{"two": {"host": "tw')
        self.patch(api.app.logger, "disabled", True)
        self.ask(status=500)
        self.call("teacher", "/api/admin/portfolios", status=500)
        self.assertEqual(self.store.read_text(), '{"two": {"host": "tw')


class Deciding(Base):
    def test_the_whole_life_of_a_site(self):
        self.ask()
        self.decide("approve", until="2027-07-31")
        self.assertEqual((self.row()["state"], self.row()["action"]), ("working", "approve"))
        self.helper()
        self.assertEqual((self.row()["state"], self.row()["until"], self.mine()["state"]), ("ready", "2027-07-31", "ready"))
        for action, during, after in (("pause", "working", "paused"), ("resume", "working", "ready"), ("remove", "working", "ended")):
            self.decide(action)
            self.assertEqual((self.row()["state"], self.row()["action"]), (during, action))
            self.helper()
            self.assertEqual((self.row()["state"], self.mine()["state"]), (after, after))
        self.ask(host="again.dev")
        self.assertEqual((self.mine()["state"], self.mine()["host"], self.mine()["until"]), ("pending", "again.dev", None))

    def test_the_table_names_the_student(self):
        self.ask()
        row = self.row()
        self.assertEqual((row["id"], row["name"], row["user"], row["host"]), ("e1", "Student One", "one", "one.site.dev"))

    def test_each_action_only_in_its_state(self):
        allowed = {"pending": {"approve", "refuse"}, "refused": set(), "working": set(), "ready": {"pause", "remove"},
                   "paused": {"resume", "remove"}, "failed": {"approve", "remove"}, "ended": set()}
        reach = {"pending": [], "refused": ["refuse"], "working": ["approve"], "ready": ["approve", "helper"],
                 "paused": ["approve", "helper", "pause", "helper"], "ended": ["approve", "helper", "remove", "helper"], "failed": ["break", "approve", "helper"]}
        for state, steps in reach.items():
            for action in ("approve", "refuse", "pause", "resume", "remove"):
                with self.subTest(state=state, action=action):
                    self.setUp()
                    self.ask()
                    for step in steps:
                        if step == "break":
                            self.broken = "no"
                        elif step == "helper":
                            self.helper()
                        else:
                            self.decide(step, reason="No")
                    self.assertEqual(self.row()["state"], state)
                    self.decide(action, reason="No", status=200 if action in allowed[state] else 409)

    def test_the_approved_address_is_the_one_on_screen(self):
        self.ask(host="seen.dev")
        self.ask(host="changed.dev")
        self.assertIn("changed.dev", self.decide("approve", host="seen.dev", status=409)["error"])
        self.decide("approve", host=None, status=409)
        self.assertEqual(self.row()["state"], "pending")
        self.assertEqual(os.listdir(hosting.req_dir("queue")), [])
        self.decide("approve", host="changed.dev")

    def test_the_end_date(self):
        self.ask()
        for bad in ("31/07/2027", "2027-13-01", "2027-07-31\n", 20270731, ["2027-07-31"], {"a": 1}):
            self.decide("approve", until=bad, status=400)
        self.assertEqual(self.row()["state"], "pending")
        self.decide("approve", until="")
        self.assertIsNone(self.row()["until"])

    def test_a_refusal_needs_a_reason_and_can_be_answered(self):
        self.ask()
        for empty in (None, "", "   "):
            self.decide("refuse", reason=empty, status=400)
        self.decide("refuse", reason="x" * 900)
        self.assertEqual(len(self.mine()["text"]), 300)
        self.ask(host="better.dev")
        self.assertEqual((self.mine()["state"], self.mine()["text"]), ("pending", ""))

    def test_remove_keeps_the_storage_unless_ticked(self):
        for sent, asked in ((None, False), ("yes", False), (1, False), (True, True)):
            self.setUp()
            self.running()
            self.decide("remove", **({} if sent is None else {"delete": sent}))
            req = json.loads(next(hosting.req_dir("queue").iterdir()).read_text())
            self.assertEqual((req["action"], req["params"]), ("remove", {"user": "one", "delete": asked}))
            self.helper()
            self.assertEqual(self.row()["state"], "ended")
            self.assertEqual((self.base / "var/sites/one.json").exists(), not asked)

    def test_strange_requests_reach_nobody(self):
        self.ask()
        for body, status in (({"user": "one", "action": "shell"}, 400), ({"user": "one", "action": ["approve"]}, 400), ({"user": "one"}, 400),
                             ({"user": "one", "action": "exam-stop"}, 400), ({"user": "root", "action": "approve"}, 404),
                             ({"user": ["one"], "action": "approve"}, 404), ({"action": "approve"}, 404)):
            self.call("teacher", "/api/admin/portfolios", body, status)
        self.assertEqual(os.listdir(hosting.req_dir("queue")), [])

    def test_places(self):
        self.running("one")
        self.running("two", "two.dev")
        facts = self.table()["facts"]
        self.assertEqual((facts["used"], facts["places"]), (2, 2))
        self.ask("three", "three.dev")
        self.assertIn("All 2 places", self.decide("approve", "three", status=409)["error"])
        self.decide("pause", "one")  # frees a place, as the message says; the helper counts the same way
        self.helper()
        self.decide("approve", "three")
        self.decide("resume", "one", status=409)


class WhenSomethingGoesWrong(Base):
    def test_a_failed_setup_tells_the_instructor_not_the_student(self):
        self.ask()
        self.broken = "the memory limit is not in force"
        self.decide("approve")
        self.helper()
        self.assertEqual((self.row()["state"], self.row()["text"]), ("failed", "the memory limit is not in force"))
        self.assertEqual((self.mine()["state"], self.mine()["text"]), ("failed", ""))
        self.broken = None
        self.decide("approve")
        self.helper()
        self.assertEqual((self.row()["state"], self.row()["text"]), ("ready", ""))

    def test_the_reason_is_shown_whole_without_the_steps(self):
        self.ask()
        self.broken = "setuptool failed: [ERROR] Missing system requirements.\n[ERROR] Alternatively skip the check."
        self.decide("approve")
        self.helper()
        self.assertEqual(self.row()["text"], "setuptool failed: Missing system requirements. Alternatively skip the check.")
        self.assertEqual(portfolio.why("+ step one\n+ step two\nrefused: no room\n"), "no room")
        self.assertEqual(portfolio.why(None), "The server did not say why.")
        self.assertEqual(len(portfolio.why("refused: " + "x" * 9000)), 400)

    def test_the_helper_refuses_before_it_starts(self):
        self.ask("three", "three.dev")
        self.decide("approve", "three")
        self.helper()
        self.assertEqual((self.row("three")["state"], self.row("three")["text"]), ("failed", "there is no account three on this server"))

    def test_a_pause_that_fails_leaves_a_running_site_running(self):
        self.running()
        self.patch(hostctl, "exam_reason", lambda: "an exam is open")
        self.decide("pause")
        self.helper()
        self.assertEqual(self.row()["state"], "ready")
        self.assertIn("an exam is open", self.row()["text"])

    def test_a_helper_that_never_answers_is_named(self):
        self.ask()
        self.decide("approve")
        self.assertEqual((self.row()["state"], self.row()["text"]), ("working", ""))
        later = time.time() + portfolio.SLOW_S + 5
        with mock.patch.object(portfolio, "time", types.SimpleNamespace(time=lambda: later)):
            self.assertEqual((self.row()["state"], self.row()["text"]), ("working", portfolio.SLOW_TEXT))
            self.assertEqual(self.mine()["text"], "")

    def test_a_queue_that_cannot_be_written(self):
        self.ask()
        before = self.store.read_text()
        shutil.rmtree(str(hosting.req_dir("tmp")))
        self.assertIn("cannot be reached", self.decide("approve", until="2027-07-31", status=500)["error"])
        self.assertEqual(self.store.read_text(), before)
        self.assertEqual(self.row()["state"], "pending")

    def test_during_an_exam_only_a_refusal(self):
        self.running("one")
        self.ask("two", "two.dev")
        hosting.write_json_atomic(self.base / "var/exam-stop.json", {"users": ["one"]})
        self.assertTrue(self.table()["facts"]["exam"])
        self.assertTrue(self.call("one", "/api/my/portfolio")["facts"]["exam"])
        for action, user in (("approve", "two"), ("pause", "one"), ("remove", "one")):
            self.assertIn("exam", self.decide(action, user, status=409)["error"])
        self.assertEqual(os.listdir(hosting.req_dir("queue")), [])
        self.decide("refuse", "two", reason="No")
        (self.base / "var/exam-stop.json").unlink()
        self.decide("pause", "one")


class LiveNumbers(Base):
    def test_cpu_needs_two_readings(self):
        clock = types.SimpleNamespace(now=1000.0)
        with mock.patch.object(portfolio, "time", types.SimpleNamespace(time=lambda: clock.now)):
            self.assertIsNone(portfolio._cpu_percent("one", 5000000))
            clock.now += 10
            self.assertEqual(portfolio._cpu_percent("one", 7000000), 20.0)  # 2 s of work in 10 s
            clock.now += 1
            self.assertEqual(portfolio._cpu_percent("one", 9000000), 20.0)  # too soon: the last answer
            clock.now += 10
            self.assertIsNone(portfolio._cpu_percent("one", 100))           # Docker started again, the counter too
            self.assertIsNone(portfolio._cpu_percent("one", None))

    def test_only_running_sites_are_looked_at_and_not_too_often(self):
        self.running("one", "one.dev")
        self.ask("two", "two.dev")
        self.looked.clear()
        portfolio._checks.clear()
        for _ in range(4):
            self.table()
            self.settle()
        self.assertEqual(self.looked, ["one.dev"])
        self.assertEqual((self.row()["online"], self.row("two").get("online")), ("online", None))
        portfolio._checks["one"]["at"] -= portfolio.CHECK_EVERY_S + 1
        self.table()
        self.settle()
        self.assertEqual(self.looked, ["one.dev"] * 2)

    def test_a_slow_site_does_not_slow_the_page(self):
        release = threading.Event()
        self.addCleanup(release.set)
        self.running()
        self.settle()
        portfolio._checks.clear()
        self.patch(portfolio, "check_site", lambda host: release.wait(20) and "online")
        start = time.time()
        for _ in range(3):
            self.assertNotIn("online", self.row())
        self.assertLess(time.time() - start, 2)
        release.set()
        self.settle()

    def settle(self):
        with portfolio._checking:
            pass


class OnlineCheck(unittest.TestCase):
    """check_site itself. The student controls the name and its DNS, so most of this is about where it must not go."""

    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cert, key = cls.folder.name + "/cert.pem", cls.folder.name + "/key.pem"
        conf = Path(cls.folder.name) / "c.cnf"
        conf.write_text("[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=site.dev\n[e]\nsubjectAltName=DNS:site.dev\n")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", str(conf), "-keyout", key,
                        "-out", cert], check=True, capture_output=True)
        cls.trust = lambda: ssl.create_default_context(cafile=cert)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        cls.answer, cls.got = b"", []
        cls.listener = socket.create_server(("127.0.0.1", 0))

        def serve():
            while True:
                try:
                    raw, _ = cls.listener.accept()
                except OSError:
                    return
                with contextlib.suppress(OSError), raw, ctx.wrap_socket(raw, server_side=True) as s:
                    cls.got.append(s.recv(2000))
                    s.sendall(cls.answer)
        threading.Thread(target=serve, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.listener.close()
        cls.folder.cleanup()

    def check(self, addresses, answer=b"", host="site.dev", trusted=True):
        """check_site with this DNS answer. Connections to a public address end at the test's own server."""
        type(self).answer = answer
        self.got.clear()
        self.lookups, self.connected = [], []
        real = socket.create_connection

        def lookup(name, port, *_a):
            self.lookups.append(name)
            if addresses is None:
                raise socket.gaierror("no such name")
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (a, port)) for a in addresses]

        def connect(where, timeout=None):
            self.connected.append(where)
            return real(self.listener.getsockname(), timeout=timeout)

        fake_socket = types.SimpleNamespace(getaddrinfo=lookup, create_connection=connect, AF_INET=socket.AF_INET, SOCK_STREAM=socket.SOCK_STREAM)
        context = type(self).trust() if trusted else ssl.create_default_context()
        fake_ssl = types.SimpleNamespace(create_default_context=lambda: context, SSLError=ssl.SSLError)
        with mock.patch.object(portfolio, "socket", fake_socket), mock.patch.object(portfolio, "ssl", fake_ssl):
            return portfolio.check_site(host)

    def test_never_connects_to_a_private_address(self):
        for inside in ("127.0.0.1", "127.8.8.8", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.169.254",
                       "100.64.0.1", "192.0.2.1", "198.18.0.1", "255.255.255.255"):
            self.assertEqual(self.check([inside]), "address is not public", inside)
            self.assertEqual(self.check(["104.16.1.1", inside]), "address is not public", inside)
            self.assertEqual(self.connected, [])
        self.assertEqual(self.check(None), "no DNS record yet")
        self.assertEqual(self.check([]), "address is not public")
        self.assertEqual(self.connected, [])

    def test_connects_to_the_very_address_it_checked(self):
        self.assertEqual(self.check(["104.16.1.2", "104.16.1.1"], b"HTTP/1.1 200 OK\r\n\r\n"), "online")
        self.assertEqual(self.connected, [("104.16.1.1", 443)])
        self.assertEqual(self.lookups, ["site.dev"])  # one lookup: a second answer could be a different address
        self.assertIn(b"\r\nHost: site.dev\r\n", self.got[0])

    def test_answers(self):
        for code, said in ((200, "online"), (204, "online"), (404, "answers with error 404"), (500, "answers with error 500"),
                           (403, "answers 403, files not readable"), (502, "tunnel cannot reach the site"), (530, "tunnel is not running")):
            self.assertEqual(self.check(["104.16.1.1"], b"HTTP/1.1 %d X\r\n\r\n" % code), said)
        for junk in (b"", b"SSH-2.0-x\r\n", b"HTTP/1.1 abc\r\n", b"\x00" * 64):
            self.assertEqual(self.check(["104.16.1.1"], junk), "not answering")

    def test_a_redirect_is_not_followed(self):
        self.assertEqual(self.check(["104.16.1.1"], b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:5000/\r\n\r\n"), "online")
        self.assertEqual((len(self.connected), len(self.got)), (1, 1))

    def test_certificates(self):
        self.assertEqual(self.check(["104.16.1.1"], b"HTTP/1.1 200 OK\r\n\r\n", trusted=False), "certificate problem")
        self.assertEqual(self.check(["104.16.1.1"], b"HTTP/1.1 200 OK\r\n\r\n", host="other.dev"), "certificate problem")

    def test_nobody_listens(self):
        with mock.patch.object(portfolio.socket, "getaddrinfo", lambda *a: [(2, 1, 6, "", ("104.16.1.1", 443))]), \
                mock.patch.object(portfolio.socket, "create_connection", side_effect=ConnectionRefusedError):
            self.assertEqual(portfolio.check_site("site.dev"), "not answering")


if __name__ == "__main__":
    unittest.main()
