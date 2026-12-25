"""Tests of the playground rooms: the folder made by the real collector, the missions solved by typing real commands
into bash as an ordinary user, and the room's API from entering to the last XP.

    python3 server/practice/test_playground.py        (Linux; the API tests need flask)

The student's home is a temporary folder. When the test runs as root, the collector and the commands run as `nobody`,
because root may read everything and would solve "Locked out of your own file" without a chmod. The solutions are the
last hints of the missions: they are public, on the room's own page.
"""
import argparse
import json
import os
import pwd
import shutil
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "examroom"), str(HERE.parents[1] / "app" / "server")]
sys.dont_write_bytecode = True
TMP = tempfile.TemporaryDirectory(prefix="playground-test-")
ROOT = Path(TMP.name)
os.environ.update(ITC_PRACTICE_VAR=str(ROOT / "practice"), ITC_EXAM_ETC=str(ROOT), ITC_EXAM_OPT=str(ROOT / "noopt"), ITC_EXAM_VAR=str(ROOT / "exam"),
                  ITC_OS_ROSTER=str(ROOT / "roster.json"), ITC_OS_ADMINS="teacher", ITC_PRACTICE_CHECK_GAP="0",
                  ITC_PRACTICE_QUESTS=str(ROOT / "noquests"))

import playground as pg  # noqa: E402
import practice as prac  # noqa: E402
import quests as qs  # noqa: E402
import runner  # noqa: E402

MOD = qs.catalog()["permissions"]
WS = "play-permissions"
HOME = ROOT / "home"
PY = shutil.which("python3", path="/usr/local/bin:/usr/bin:/bin") or sys.executable   # not a venv in a private folder
UID = pwd.getpwnam("nobody").pw_uid if os.geteuid() == 0 else os.getuid()


def drop():
    if os.geteuid() == 0:
        os.setgroups([])
        os.setgid(UID)
        os.setuid(UID)


def make_home():
    HOME.mkdir(exist_ok=True)
    (ROOT / "lib").mkdir(exist_ok=True)
    shutil.copy(str(HERE / "collect.py"), str(ROOT / "lib"))      # where `nobody` can read it
    os.chmod(str(ROOT), 0o755)
    if os.geteuid() == 0:
        os.chown(str(HOME), UID, UID)


class TestRunner(runner.Runner):
    """The real runner; only its child differs: the collector runs as `nobody`, with the temporary home."""

    def __init__(self):
        super().__init__(argparse.Namespace(dev=True, min_gap=0, no_scope=True))

    def check_user(self, user):
        return types.SimpleNamespace(pw_name=user, pw_dir=str(HOME), pw_uid=UID)

    def child(self, pw, req, timeout=40):
        code = "import sys; sys.path.insert(0, %r); sys.dont_write_bytecode = True; import collect; from pathlib import Path; collect.home = lambda: Path(%r); collect.main()"
        r = subprocess.run([PY, "-c", code % (str(ROOT / "lib"), str(HOME))], input=json.dumps(req) + "\n", capture_output=True, text=True, preexec_fn=drop, cwd="/", timeout=timeout)
        first, last = r.stdout.splitlines()[0], json.loads(r.stdout.splitlines()[-1])
        assert first == "ready", r.stderr
        if last.get("error"):
            raise runner.Refused(last["error"])
        return last


def sh(*lines):
    """What a student types in the room's terminal (a new shell each time, in the workspace)."""
    r = subprocess.run(["bash", "--norc", "-c", "umask 022; cd ~/practice/%s\n%s" % (WS, "\n".join(lines))], capture_output=True, text=True, stdin=subprocess.DEVNULL,
                       preexec_fn=drop, env={"HOME": str(HOME), "PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
    return r.stdout + r.stderr


def solution(mid, v):
    return {
        "numbers": ["chmod %o 2-numbers/%s" % (m, n) for n, m in v["numbers"]],
        "run": ["cd 3-run", "chmod u+x hello.sh", "./hello.sh"],
        "owner": ["cd 4-owner", "chmod u+r locked.txt", "cat locked.txt > word.txt"],
        "doors": ["cd 5-doors", "cat tunnel/%s.txt > tunnel.txt" % v["doors"]["tunnel"][0], "chmod u+x window", "cat window/%s.txt > window.txt" % v["doors"]["window"][0]],
        "delete": ["cd 7-delete", "chmod u+w shelf", "rm -f shelf/%s.txt" % v["delete"]["old"], "chmod u-w shelf"],
        "umask": ["cd 8-umask", "umask %03o" % v["umask"], "mkdir vault", "echo secret > vault/key.txt"],
        "audit": ["cd 9-audit", "find . -perm -o=w -exec chmod o-w {} +"],
    }[mid]


def answer(mid, v):
    return ["%o" % m for _n, m in v["read"]] if mid == "read" else ["yes" if MOD.may(v["kernel"], *q) else "no" for q in v["kernel"]["ask"]]


class Folder(unittest.TestCase):
    """The folder and the checks, through the runner, the collector and a real shell."""

    def setUp(self):
        make_home()
        self.r = TestRunner()

    def setup_folder(self, user, attempt=1):
        out = self.r.handle({"op": "setup", "user": user, "sid": WS, "attempt": attempt})
        self.assertTrue(out["ok"])
        return prac.values(MOD.WORKSPACE, user, attempt)

    def check(self, user, mid, attempt=1):
        out = self.r.handle({"op": "check", "user": user, "sid": WS, "attempt": attempt})
        got = [c for c in out["checks"] if c["id"].startswith(mid + "-")]
        self.assertGreater(len(got), 1)
        return got

    def test_every_mission(self):
        for user in ("one", "two", "three"):
            v = self.setup_folder(user)
            todo = [m["id"] for m in MOD.MISSIONS if m["kind"] == "terminal"]
            for mid in todo:
                self.assertTrue(any(not c["ok"] for c in self.check(user, mid)), mid + " starts solved")
            for mid in todo:
                said = sh(*solution(mid, v))
                bad = [c for c in self.check(user, mid) if not c["ok"]]
                self.assertEqual(bad, [], "%s: %s" % (mid, said))
            for mid in todo:                                    # and none undoes another
                self.assertTrue(all(c["ok"] for c in self.check(user, mid)), mid)

    def test_the_traps_are_real(self):
        v = self.setup_folder("one")
        self.assertIn("Permission denied", sh("3-run/hello.sh"))
        self.assertIn("Permission denied", sh("cat 4-owner/locked.txt"))
        self.assertIn("Permission denied", sh("cat 5-doors/window/%s.txt" % v["doors"]["window"][0]))
        self.assertIn(v["doors"]["window"][0], sh("ls 5-doors/window"))
        self.assertIn("Permission denied", sh("ls 5-doors/tunnel"))
        self.assertEqual(sh("cat 5-doors/tunnel/%s.txt" % v["doors"]["tunnel"][0]).strip(), v["doors"]["tunnel"][1])
        old = "7-delete/shelf/%s.txt" % v["delete"]["old"]
        self.assertIn("Permission denied", sh("chmod u+w " + old, "rm " + old))
        self.assertIn("Operation not permitted", sh("chown root START.txt"))
        names = sh("find 9-audit -perm -o=w").split()
        self.assertEqual(len(names), 4)

    def test_wrong_ways(self):
        v = self.setup_folder("one")
        for mid, lines in (("run", ["chmod +x 3-run/hello.sh", "3-run/hello.sh"]), ("owner", ["chmod 644 4-owner/locked.txt", "cat 4-owner/locked.txt > 4-owner/word.txt"]),
                           ("umask", ["mkdir 8-umask/vault", "touch 8-umask/vault/key.txt"]), ("audit", ["chmod -R 755 9-audit"]),
                           ("delete", ["chmod 755 7-delete/shelf", "rm -f 7-delete/shelf/*"]), ("numbers", ["chmod 777 2-numbers/*"])):
            sh(*lines)
            bad = [c for c in self.check("one", mid) if not c["ok"]]
            self.assertTrue(bad, mid)
            self.assertTrue(all(c["why"] for c in bad), bad)
        self.assertTrue(v)

    def test_a_folder_the_student_closed(self):
        """A check still answers, and a reset works, whatever the student did to the modes."""
        self.setup_folder("one")
        sh("chmod 000 9-audit/web 7-delete 5-doors/window", "chmod 300 8-umask", "ln -s /etc 3-run/link")
        self.assertTrue(any(not c["ok"] for c in self.check("one", "audit")))
        before = os.stat("/etc").st_mode
        v = self.setup_folder("one", 2)
        self.assertEqual(os.stat("/etc").st_mode, before)
        self.assertIn(v["delete"]["keep"], sh("ls 7-delete/shelf"))
        sh("chmod 000 .")
        self.setup_folder("one")
        self.assertIn("1-read", sh("ls"))

    def test_the_runner_gives_this_folder_no_acl(self):
        sent = {}

        class Spy(TestRunner):
            def staff(self):
                return {"teacher"}

            def child(self, pw, req, timeout=40):
                sent.update(req)
                return {"inodes": {}, "root": ""}
        r = Spy()
        r.dev = False          # as on the server, where the staff gets an ACL on the other workspaces
        r.handle({"op": "setup", "user": "one", "sid": WS, "attempt": 1})
        self.assertEqual((sent["staff"], sent["plain"]), ([], True))
        self.assertEqual(sent["modes"]["5-doors/tunnel"], 0o111)
        r.handle({"op": "setup", "user": "one", "sid": "links-easy", "attempt": 1})
        self.assertEqual((sent["staff"], sent["plain"]), (["teacher"], False))


class Rules(unittest.TestCase):
    def test_hints_and_waits(self):
        p = pg.state({})
        for n in (1, 2, 3):
            self.assertEqual(pg.take_hint(p, "run"), n)
        with self.assertRaises(pg.Refused):
            pg.take_hint(p, "run")
        for w in pg.WAITS + (pg.WAITS[-1],):
            pg.wrong(p, "read", 1000, True)
            self.assertAlmostEqual(pg.wait_left(p, "read", 1000), w)
        pg.wrong(p, "run", 1000, False)                         # the terminal: no wait of ours
        self.assertEqual(pg.wait_left(p, "run", 1000), 0)
        with self.assertRaises(pg.Refused):
            pg.again(MOD, p)

    def test_answers(self):
        v = prac.values(MOD.WORKSPACE, "one", 1)
        self.assertTrue(MOD.check_answer("read", v, ["0" + a for a in answer("read", v)])[0])
        for bad in (None, [], ["1", "2"], [1, 2, 3], ["x" * 20] * 3):
            with self.assertRaises(ValueError):
                MOD.check_answer("read", v, bad)
        for bad in (None, ["yes"], [True] * 6, ["maybe"] * 6):
            with self.assertRaises(ValueError):
                MOD.check_answer("kernel", v, bad)
        ok, msg, marks = MOD.check_answer("read", v, [answer("read", v)[0], "999", "1"])
        self.assertEqual((ok, marks), (False, [True, False, False]))

    def test_metas(self):
        got = {k: m["xp"] for k, m in prac.all_metas().items() if k.startswith("quest-permissions-")}
        self.assertEqual((len(got), sum(got.values())), (9, 100))
        self.assertEqual(qs.errors(), [])
        self.assertIsNotNone(prac.exercise(WS))
        self.assertIsNone(prac.exercise("play-nothing"))


try:
    import flask  # noqa: F401
    HAS_FLASK = True
except ImportError:
    HAS_FLASK = False


@unittest.skipUnless(HAS_FLASK, "flask is not installed")
class Api(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        make_home()
        (ROOT / "practice.json").write_text('{"gateway_url":"wss://example/term"}')
        (ROOT / "ticket.key").write_bytes(os.urandom(40))
        (ROOT / "roster.json").write_text(json.dumps({u: {"name": u.upper(), "user": u} for u in ("one", "two", "three")}))
        import app
        cls.app = app
        cls.client = app.app.test_client()
        cls.head = {u: {"Authorization": "Bearer " + app.create_session(u)[0]} for u in ("teacher", "one", "two", "three")}
        cls.runner = TestRunner()

    def setUp(self):
        def call(req):
            try:
                return self.runner.handle(req)
            except runner.Refused as e:
                return {"error": str(e)}
        p = patch.object(prac, "runner_call", call)
        p.start()
        self.addCleanup(p.stop)
        self.schedule(now="open", minutes=60)

    def schedule(self, **body):
        r = self.client.post("/api/admin/practice/quests/schedule", headers=self.head["teacher"], json=dict(body, topic="permissions", session=body.get("session", "new")))
        self.assertEqual(r.status_code, 200, r.data)

    def do(self, action, user="one", status=200, **body):
        r = self.client.post("/api/practice/playground/" + action, headers=self.head[user], json=dict(body, topic="permissions"))
        self.assertEqual(r.status_code, status, r.data)
        return r.get_json()

    def get(self, path, user="one"):
        r = self.client.get(path, headers=self.head[user])
        self.assertEqual(r.status_code, 200, r.data)
        return r.get_json()

    def live(self, user="one", locked=False, connected=True):
        import common
        d = common.room_dir(user, "practice")
        d.mkdir(parents=True, exist_ok=True)
        (d / "status.json").write_text(json.dumps(dict(scenario=WS, attempt=1, last_seen=time.time(), connected=connected)))

    def test_the_whole_room(self):
        st = self.get("/api/practice/playground?topic=permissions")
        self.assertEqual((len(st["missions"]), st["ready"], st["closed_why"]), (9, False, ""))
        self.do("ticket", status=409)                           # not before entering
        st = self.do("enter")
        self.assertTrue(st["ready"])
        self.assertIn("1-read", sh("ls"))
        v = prac.values(MOD.WORKSPACE, "one", 1)
        shown = json.dumps(st)
        for secret in (v["run"], v["owner"], v["doors"]["window"][1], v["doors"]["tunnel"][1]):
            self.assertNotIn('"%s"' % secret, shown)
        self.assertEqual(st["values"]["read"], ["letter.txt", "timetable.txt", "tool.sh"])
        self.assertEqual(self.do("ticket")["url"], "wss://example/term")
        self.do("check", status=423, mission="numbers")         # no socket yet
        self.live(connected=False)
        self.do("hint", status=423, mission="run")
        self.live()
        # a wrong typed answer makes the student wait; a wrong shape costs nothing
        self.do("check", status=400, mission="read", answer="640")
        out = self.do("check", mission="read", answer=["1", "2", "3"])
        self.assertEqual((out["ok"], out["marks"], out["award"]), (False, [False] * 3, None))
        self.do("check", status=429, mission="read", answer=answer("read", v))
        self.do("check", status=404, mission="nothing")
        with prac.locked():
            runs = prac.runs("one")
            runs["quest-permissions"]["play"]["m"]["read"]["wait_until"] = 0
            prac.save_runs("one", runs)
        out = self.do("check", mission="read", answer=answer("read", v))
        self.assertEqual(out["award"], {"xp": 11, "first": True})
        out = self.do("check", mission="run")
        self.assertFalse(out["ok"])
        self.assertEqual([c["id"] for c in out["checks"]], ["run-x", "run-ran"])
        self.do("again", status=409)
        self.assertEqual(self.do("hint", mission="run")["missions"][2]["hints"], 1)
        total = 11
        for m in MOD.MISSIONS[1:]:
            if m["kind"] == "terminal":
                sh(*solution(m["id"], v))
            out = self.do("check", mission=m["id"], answer=answer("kernel", v) if m["id"] == "kernel" else None)
            self.assertTrue(out["ok"], out)
            want = {"run": 9, "audit": 22}.get(m["id"], 11)
            self.assertEqual(out["award"]["xp"], want, m["id"])
            total += want
        self.assertEqual(self.do("check", mission="run")["award"], None)     # done already: no second line
        st = self.get("/api/practice/playground?topic=permissions")
        self.assertTrue(all(x["done"] for x in st["missions"]))
        self.assertEqual(st["xp"], total)
        # play again: new values, a new folder, no more XP
        st = self.do("again")
        row = next(x for x in next(x for x in self.get("/api/admin/practice/quests", "teacher")["quests"] if x["id"] == "permissions")["students"] if x["missions"])
        self.assertEqual(sum(1 for m in row["missions"].values() if m["done"]), 9)   # the board keeps the round that counted
        self.assertEqual((st["attempt"], any(x["done"] for x in st["missions"])), (2, False))
        v2 = prac.values(MOD.WORKSPACE, "one", 2)
        self.assertNotEqual(v, v2)
        self.live()
        out = self.do("check", mission="kernel", answer=answer("kernel", v2))
        self.assertEqual(out["award"], {"xp": 0, "first": True})
        self.assertEqual(self.get("/api/practice/playground?topic=permissions")["xp"], total)
        # the lists of rooms: the student's card and the instructor's board
        row = next(x for x in self.get("/api/practice/quests")["quests"] if x["id"] == "permissions")
        self.assertEqual((row["kind"], row["cleared"], row["total"], row["stars"]), ("playground", 9, 9, None))
        board = next(x for x in self.get("/api/admin/practice/quests", "teacher")["quests"] if x["id"] == "permissions")
        self.assertEqual((board["kind"], len(board["missions"])), ("playground", 9))
        me = next(x for x in board["students"] if x["user"] == "one")
        self.assertTrue(me["connected"] and me["missions"]["kernel"]["done"])
        self.assertEqual([s["students"] for s in board["sessions"] if s["current"]], [1])
        shown = self.get("/api/admin/practice/playground/board?topic=permissions", "teacher")["students"]     # the projector: the round that counted
        self.assertEqual(shown, [{"name": "ONE", "done": [m["id"] for m in MOD.MISSIONS]}])

    def test_reset_keeps_the_progress(self):
        self.do("enter", "two")
        self.live("two")
        v = prac.values(MOD.WORKSPACE, "two", 1)
        self.do("check", "two", mission="kernel", answer=answer("kernel", v))
        sh("rm -rf 3-run")
        st = self.do("reset", "two")
        self.assertIn("hello.sh", sh("ls 3-run"))
        self.assertTrue(next(x for x in st["missions"] if x["id"] == "kernel")["done"])

    def test_closed_and_locked(self):
        import common
        self.do("enter", "three")
        self.live("three")
        with patch.object(common, "read_lock", lambda *a: {"locked": True}), patch.object(common, "lock_left", lambda *a: 30):
            self.assertEqual(self.do("check", "three", 423, mission="run")["gate"]["why"], "locked")
        r = self.client.post("/api/admin/practice/quests/schedule", headers=self.head["teacher"], json={"topic": "permissions", "now": "close"})
        self.assertEqual(r.status_code, 200, r.data)
        for action in ("enter", "ticket", "hint", "check", "reset", "again"):
            self.do(action, "three", 409, mission="run")
        self.do("leave", "three")
        self.assertIn("closed", self.get("/api/practice/playground?topic=permissions", "three")["closed_why"])
        self.assertEqual(self.client.get("/api/practice/playground?topic=permissions").status_code, 403)     # not signed in
        self.assertEqual(self.client.get("/api/practice/playground?topic=nothing", headers=self.head["three"]).status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=1)
