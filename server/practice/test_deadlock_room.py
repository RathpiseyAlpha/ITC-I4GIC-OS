"""Tests of the Deadlock Control Room (playgrounds/deadlock.py), a room without a terminal.

    python3 server/practice/test_deadlock_room.py        (Linux; the API tests need flask, the page tests need node)

The missions are solved here in another way than the room judges them: by trying every order, or every state that the
programs can reach. So a mistake in the room's own arithmetic shows up as a "right" answer that it refuses.
"""
import importlib.util
import itertools
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from functools import lru_cache
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "examroom"), str(HERE.parents[1] / "app" / "server")]
sys.dont_write_bytecode = True
TMP = tempfile.TemporaryDirectory(prefix="deadlock-test-")
ROOT = Path(TMP.name)
os.environ.update(ITC_PRACTICE_VAR=str(ROOT / "practice"), ITC_EXAM_ETC=str(ROOT), ITC_EXAM_OPT=str(ROOT / "noopt"), ITC_EXAM_VAR=str(ROOT / "exam"),
                  ITC_OS_ROSTER=str(ROOT / "roster.json"), ITC_OS_ADMINS="teacher", ITC_PRACTICE_CHECK_GAP="0", ITC_PRACTICE_QUESTS=str(ROOT / "noquests"))

import playground as pg  # noqa: E402
import practice as prac  # noqa: E402
import quests as qs  # noqa: E402

MOD = qs.catalog()["deadlock"]
VIZ = HERE.parents[1] / "lectures" / "visualizations"
STUDENTS = ["student%03d" % i for i in range(200)]
IDS = [m["id"] for m in MOD.MISSIONS]


def vals(user, attempt=1):
    return MOD.public(pg.values(MOD, user, {"attempt": attempt}))


# ── the other way to the answers ─────────────────────────────────────────────────────────────────────────────────────

def le(a, b):
    return all(x <= y for x, y in zip(a, b))


def plus(a, b):
    return tuple(x + y for x, y in zip(a, b))


def minus(a, b):
    return tuple(x - y for x, y in zip(a, b))


def runs_through(order, avail, want, alloc):
    for i in order:
        if not le(want[i], avail):
            return False
        avail = plus(avail, alloc[i])
    return True


def safe_orders(avail, want, alloc):
    return [p for p in itertools.permutations(range(len(alloc))) if runs_through(p, avail, want, alloc)]


def can_finish(avail, want, alloc):
    """The rows that finish in some order: every partial order is tried."""
    n = len(alloc)
    return {p[-1] for k in range(1, n + 1) for p in itertools.permutations(range(n), k) if runs_through(p, avail, want, alloc)}


def reachable(progs):
    """Every state (line numbers) that the programs can reach with locks of one unit; and the deadlocked ones."""
    def holds(i, at):
        out = set()
        for line in progs[i][:at]:
            w, _, x = line.partition(" ")
            if w == "lock":
                out.add(x)
            elif w == "unlock":
                out.discard(x)
        return out
    seen, todo, dead = set(), [tuple(0 for _ in progs)], set()
    while todo:
        s = todo.pop()
        if s in seen:
            continue
        seen.add(s)
        moved = False
        for i, at in enumerate(s):
            if at == len(progs[i]):
                continue
            w, _, x = progs[i][at].partition(" ")
            if w == "lock" and any(x in holds(j, s[j]) for j in range(len(s)) if j != i):
                continue
            moved = True
            todo.append(s[:i] + (at + 1,) + s[i + 1:])
        if not moved and any(at < len(p) for at, p in zip(s, progs)):
            dead.add(s)
    return seen, dead, holds


def pool_can_deadlock(needs, units):
    """Somebody still needs a unit, nothing is left, and nobody has all: is there such a moment? Every split is tried."""
    return any(sum(h) == units for h in itertools.product(*[range(k) for k in needs]))


def solve(v):
    """One right answer for every mission."""
    out = {}
    r = v["read"]
    cells = []
    for t in r["threads"]:
        done, now = t["lines"][:t["at"]], t["lines"][t["at"]]
        for x in r["locks"]:
            cells.append("holds" if done.count("lock " + x) > done.count("unlock " + x) else "asks" if now == "lock " + x else "none")
    out["read"] = cells
    out["cycle"] = []
    for g in v["cycle"]:
        free = [n - sum(a[k] for a in g["alloc"]) for k, n in enumerate(g["inst"])]
        stuck = set(range(4)) - can_finish(free, g["req"], g["alloc"])
        out["cycle"].append("yes" if any(any(g["alloc"][t]) for t in stuck) else "no")
    out["pool"] = [str(next(m for m in itertools.count(1) if not pool_can_deadlock(needs, m) and m >= max(needs))) for needs in v["pool"]]
    o = v["order"]
    out["order"] = next(list(p) + [x for x in p if x in o["mine"][1]] for p in itertools.permutations(o["locks"]) if all(p.index(a) < p.index(b) for _n, (a, b) in o["fixed"]))
    n = v["need"]
    free = [t - sum(a[k] for a in n["alloc"]) for k, t in enumerate(n["total"])]
    out["need"] = [str(x) for x in free] + [str(m[k] - a[k]) for m, a in list(zip(n["max"], n["alloc"]))[1:] for k in range(3)]
    s = v["safe"]
    out["safe"] = ["T%d" % i for i in random.Random(1).choice(safe_orders(s["avail"], s["need"], s["alloc"]))]
    out["ask"] = [judge(v["ask"], t, r) for t, r in v["ask"]["asks"]]
    d = v["stuck"]
    ok = can_finish(d["avail"], d["req"], d["alloc"])
    out["stuck"] = ["no" if i in ok else "yes" for i in range(5)]
    b = v["night"]
    st = {"avail": [t - sum(a[k] for a in b["alloc"]) for k, t in enumerate(b["total"])], "alloc": [tuple(a) for a in b["alloc"]], "need": [minus(m, a) for m, a in zip(b["max"], b["alloc"])]}
    out["night"] = []
    for t, r in b["asks"]:
        out["night"].append(judge(st, t, r))
        if out["night"][-1] == "grant":
            st = given(st, t, r)
    out["night"] += [str(x) for x in st["avail"]]
    return out


def given(st, t, r):
    return {"avail": minus(st["avail"], r), "alloc": [plus(a, r) if i == t else a for i, a in enumerate(st["alloc"])], "need": [minus(n, r) if i == t else n for i, n in enumerate(st["need"])]}


def judge(st, t, r):
    if not le(r, st["avail"]):
        return "free"
    n = given(st, t, r)
    return "grant" if safe_orders(n["avail"], n["need"], n["alloc"]) else "unsafe"


@lru_cache(maxsize=None)
def solved(user, attempt=1):
    return solve(vals(user, attempt))


def spoiled(rng, mid, v, right):
    """A wrong or odd, but well-formed answer."""
    a = list(right)
    words = {"read": ("holds", "asks", "none"), "cycle": ("yes", "no"), "stuck": ("yes", "no"), "ask": ("grant", "free", "unsafe")}
    if mid == "order":
        a = rng.sample(a[:4], 4) + rng.sample(a[4:], 3)
    elif mid == "safe":
        rng.shuffle(a)
    elif mid == "night":
        i = rng.randrange(9)
        a[i] = rng.choice(words["ask"]) if i < 6 else str(rng.randrange(6))
    elif mid in words:
        for i in rng.sample(range(len(a)), rng.randrange(1, len(a) + 1)):
            a[i] = rng.choice(words[mid])
    else:
        a[rng.randrange(len(a))] = str(rng.randrange(12))
    return a


class TestMissions(unittest.TestCase):
    def test_solved_another_way(self):
        for u in STUDENTS:
            v = vals(u)
            for mid, a in solved(u).items():
                ok, msg, marks = MOD.check_answer(mid, v, a)
                self.assertTrue(ok, (u, mid, a, msg))
                self.assertTrue(marks is None or all(marks))

    def test_only_right_answers_count(self):
        """Every possible answer of the missions with few of them, for some students."""
        for u in STUDENTS[:25]:
            v, right = vals(u), solved(u)
            for mid, words, n in (("cycle", ("yes", "no"), 4), ("stuck", ("yes", "no"), 5), ("ask", ("grant", "free", "unsafe"), 3)):
                good = [list(a) for a in itertools.product(words, repeat=n) if MOD.check_answer(mid, v, list(a))[0]]
                self.assertEqual(good, [right[mid]], (u, mid))
            s = v["safe"]
            good = {a for a in itertools.permutations(range(4)) if MOD.check_answer("safe", v, ["T%d" % i for i in a])[0]}
            self.assertEqual(good, set(safe_orders(s["avail"], s["need"], s["alloc"])))
            o, n = v["order"], 0
            for rule in itertools.permutations(o["locks"]):
                for mine in itertools.permutations(o["mine"][1]):
                    if MOD.check_answer("order", v, list(rule) + list(mine))[0]:
                        n += 1
                        progs = [["lock " + x for x in f[1]] + ["work"] + ["unlock " + x for x in f[1]] for f in o["fixed"]] + [["lock " + x for x in mine] + ["work"] + ["unlock " + x for x in mine]]
                        self.assertFalse(reachable(progs)[1], (u, rule, mine))
            self.assertEqual(n, 4)
            self.assertFalse(MOD.check_answer("order", v, sorted(o["locks"]) + sorted(o["mine"][1]))[0])   # from A to Z is no way out

    def test_the_problems(self):
        """What each mission is meant to show is really in every student's numbers."""
        for u in STUDENTS:
            v, right = vals(u), solved(u)
            r = v["read"]
            seen, _dead, holds = reachable([t["lines"] for t in r["threads"]])
            self.assertIn(tuple(t["at"] for t in r["threads"]), seen, u)
            for i, t in enumerate(r["threads"]):       # who stands at a lock line really waits
                w, _, x = t["lines"][t["at"]].partition(" ")
                self.assertTrue(w != "lock" or any(x in holds(j, q["at"]) for j, q in enumerate(r["threads"]) if j != i), u)
            self.assertTrue({"yes", "no"} == set(right["cycle"]))
            self.assertEqual(len({json.dumps(g) for g in v["cycle"]}), 4)
            for g in v["cycle"]:
                self.assertEqual([sum(a[k] for a in g["alloc"]) for k in range(3)], g["inst"])
                self.assertTrue(all(sum(q) <= 1 and not any(x and y for x, y in zip(q, a)) for q, a in zip(g["req"], g["alloc"])))
            o = v["order"]
            self.assertTrue(reachable([["lock " + x for x in p[1]] for p in o["fixed"] + [o["mine"]]])[1], u)   # today they can lock each other
            self.assertTrue(pool_can_deadlock(v["pool"][0], int(right["pool"][0]) - 1))
            self.assertIn("unsafe", right["ask"])
            self.assertIn("grant", right["ask"])
            b = v["night"]
            told = set()
            for (t, _r), word in zip(b["asks"], right["night"]):
                self.assertNotIn(t, told, "a thread that waits asks again")
                told |= {t} if word != "grant" else set()
            self.assertTrue({"grant", "free", "unsafe"} == set(right["night"][:6]))
            st = {"avail": [t - sum(a[k] for a in b["alloc"]) for k, t in enumerate(b["total"])], "alloc": b["alloc"], "need": [minus(m, a) for m, a in zip(b["max"], b["alloc"])]}
            self.assertNotEqual([judge(st, t, q) for t, q in b["asks"]], right["night"][:6], "it works without updating the table")
            d = v["stuck"]
            self.assertTrue(all(map(any, d["alloc"])) and all(le(q, n) for q, n in zip(d["req"], d["need"])))
            self.assertGreater(5 - len(can_finish(d["avail"], d["need"], d["alloc"])), right["stuck"].count("yes"))
            for mid in ("need", "night"):
                self.assertTrue(all(le(m, v[mid]["total"]) and le(a, m) for m, a in zip(v[mid]["max"], v[mid]["alloc"])))

    def test_no_graded_data(self):
        """Class Activity 7, its programs and the ring of Lab 9 never come out, whatever the names are."""
        ring3 = {"inst": [1, 1, 1], "alloc": 3}
        for u in STUDENTS:
            for attempt in (1, 2):
                v = vals(u, attempt)
                for mid in ("need", "night"):
                    self.assertNotIn(tuple(v[mid]["total"]), MOD.BANNED)
                for mid in ("safe", "ask", "stuck"):
                    t = tuple(v[mid]["avail"])
                    for a in v[mid]["alloc"]:
                        t = plus(t, a)
                    self.assertNotIn(t, MOD.BANNED)
                for g in v["cycle"]:       # four threads each: never a graph with the three of the class activity
                    self.assertEqual(len(g["alloc"]), 4)
                    busy = [t for t in range(4) if any(g["alloc"][t]) and any(g["req"][t])]
                    self.assertFalse(g["inst"] == ring3["inst"] and len(busy) == 3 and sum(map(sum, g["req"])) == 3)
                r = v["read"]
                self.assertFalse(all(t["lines"][t["at"]].startswith("lock") for t in r["threads"]))   # not three workers in a ring

    def test_everybody_has_other_numbers(self):
        for mid in IDS:
            n = len({json.dumps(vals(u)[mid]) for u in STUDENTS})
            self.assertGreater(n, 180, "%s: only %d different ones" % (mid, n))
        self.assertNotEqual(vals("student001", 1), vals("student001", 2))
        self.assertEqual(vals("student001", 1), vals("student001", 1))

    def test_making_them_is_quick(self):
        tries = []
        real = MOD.until

        def counted(make):
            n = [0]

            def one():
                n[0] += 1
                return make()
            v = real(one)
            tries.append(n[0])
            return v
        with patch.object(MOD, "until", counted):
            t = time.time()
            for u in STUDENTS:
                MOD.values(prac.oslab.picker(u, "speed", "1"))
        self.assertLess(max(tries), MOD.TRIES / 5)
        self.assertLess((time.time() - t) / len(STUDENTS), 0.2)

    def test_malformed(self):
        v = vals("student007")
        for mid, right in solve(v).items():
            for a in (None, {}, "x", [], right[:-1], right + ["1"], [1] * len(right), [None] * len(right), ["x"] * len(right), ["9" * 30] * len(right), ["²"] * len(right), [["T0"]] * len(right)):
                with self.assertRaises(ValueError, msg=(mid, a)):
                    MOD.check_answer(mid, v, a)
        with self.assertRaises(ValueError):
            MOD.check_answer("safe", v, ["T0"] * 4)
        with self.assertRaises(ValueError):
            MOD.check_answer("order", v, [v["order"]["locks"][0]] * 7)


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class TestPage(unittest.TestCase):
    def node(self, code, data):
        f = ROOT / "in.json"
        f.write_text(json.dumps(data))
        r = subprocess.run(["node", "-e", "require(%s);const M=globalThis.RoomTopic,D=JSON.parse(require('fs').readFileSync(%s,'utf8'));%s" % (json.dumps(str(VIZ / "deadlock-missions.js")), json.dumps(str(f)), code)],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=300)
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        return json.loads(r.stdout)

    def test_the_same_check(self):
        rng, jobs, want = random.Random(5), [], []
        for u in STUDENTS:
            v = vals(u)
            for mid, right in solved(u).items():
                for a in [right] + [spoiled(rng, mid, v, right) for _ in range(6)]:
                    jobs.append([mid, v[mid], a])
                    ok, msg, marks = MOD.check_answer(mid, v, a)
                    want.append({"ok": ok, "msg": msg, "marks": marks})
        got = self.node("console.log(JSON.stringify(D.map(([m,v,a])=>M.check(m,v,a))))", jobs)
        self.assertEqual(len(got), len(want))
        for j, g, w in zip(jobs, got, want):
            self.assertEqual(g, w, j)
        self.assertTrue(any(not w["ok"] for w in want))

    def test_the_missions_agree(self):
        got = self.node("console.log(JSON.stringify(M.LIST.map(m=>({id:m.id,n:m.n,title:m.title,xp:m.xp}))))", [])
        self.assertEqual(got, [{k: m[k] for k in ("id", "n", "title", "xp")} for m in MOD.MISSIONS])

    def test_texts_and_fields(self):
        """Every text is made for every student; the page's fields are as many as the answer has places."""
        size = {"read": 9, "cycle": 4, "pool": 3, "order": 7, "need": 12, "safe": 4, "ask": 3, "stuck": 5, "night": 9}
        got = self.node("""
          const cells=b=>b.rows.flat().filter(c=>c&&typeof c==='object'&&(c.num||c.opt||c.tick)).length;
          console.log(JSON.stringify(D.map(v=>M.LIST.map(m=>{ const x=v[m.id], bl=m.blocks(x), n=bl.reduce((s,b)=>s+(b.k==='number'||b.k==='choice'?1:b.k==='order'?b.items.length:b.k==='table'?cells(b):0),0);
            const all=[typeof m.goal==='function'?m.goal(x):m.goal,m.idea,m.after,...m.steps(x),...m.hints(x),...bl.map(b=>(b.html||'')+(b.q||'')+(b.pic||'')+(b.live?b.live(Array(9).fill('holds')):''))].join(' ');
            return [m.id,n,m.hints(x).length,/undefined|NaN|\\[object/.test(all)]; }))))""", [vals(u) for u in STUDENTS])
        for rows in got:
            for mid, n, hints, broken in rows:
                self.assertEqual((n, hints, broken), (size[mid], 3, False), mid)

    def test_samples(self):
        """The practice version's numbers are real problems of the room."""
        text = (VIZ / "deadlock-samples.js").read_text(encoding="utf-8")
        sets = json.loads(text[text.index("["):text.rindex("]") + 1])
        self.assertGreaterEqual(len(sets), 12)
        for v in sets:
            self.assertEqual(set(v), set(IDS))
            for mid, a in solve(v).items():
                self.assertTrue(MOD.check_answer(mid, v, a)[0], mid)
        spec = importlib.util.spec_from_file_location("make_room_samples", str(HERE.parents[1] / "tools" / "make_room_samples.py"))
        tool = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(tool)
        self.assertEqual(text, tool.text("deadlock"), "run tools/make_room_samples.py deadlock")


@unittest.skipUnless(importlib.util.find_spec("flask"), "flask is not installed")
class TestAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        (ROOT / "practice.json").write_text('{"gateway_url":"wss://example/term"}')
        (ROOT / "ticket.key").write_bytes(os.urandom(40))
        (ROOT / "roster.json").write_text(json.dumps({u: {"name": u.upper(), "user": u} for u in ("one", "two")}))
        import app
        import common
        cls.app, cls.common, cls.web = app, common, app.app.test_client()
        cls.head = {u: {"Authorization": "Bearer " + app.create_session(u)[0]} for u in ("teacher", "one", "two")}

    def setUp(self):
        for n in ("practice", "exam"):
            shutil.rmtree(str(ROOT / n), ignore_errors=True)
        self.calls = []
        p = patch.object(prac, "runner_call", side_effect=lambda req: self.calls.append(req) or {"error": "no runner", "unavailable": True})
        p.start()
        self.addCleanup(p.stop)
        self.schedule(now="open", minutes=60)

    def api(self, user, action, code=200, **body):
        r = self.web.post("/api/practice/playground/" + action, json=dict(body, topic="deadlock"), headers=self.head[user])
        self.assertEqual(r.status_code, code, r.data)
        return r.get_json()

    def get(self, user, path):
        r = self.web.get(path, headers=self.head[user])
        self.assertEqual(r.status_code, 200, r.data)
        return r.get_json()

    def schedule(self, **body):
        r = self.web.post("/api/admin/practice/quests/schedule", json=dict(body, topic="deadlock", session=body.get("session", "new")), headers=self.head["teacher"])
        self.assertEqual(r.status_code, 200, r.data)

    def live(self, user, scenario="quest-deadlock", **more):
        f = self.common.room_dir(user, "practice") / "status.json"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(dict({"scenario": scenario, "attempt": 1, "kind": "quiz", "last_seen": time.time(), "connected": True}, **more)))

    def test_the_whole_room(self):
        v = self.api("one", "enter")
        self.assertEqual((v["terminal"], v["folder"], v["ready"], len(v["missions"])), (False, "", True, 9))
        self.api("one", "check", 423, mission="pool", answer=["1", "1", "1"])      # no socket yet
        self.live("one")
        right = solve(v["values"])
        self.api("one", "check", 400, mission="pool", answer=["x", "1", "1"])
        d = self.api("one", "check", mission="pool", answer=["1", "1", "1"])
        self.assertEqual((d["ok"], d["marks"], d["award"]), (False, [False] * 3, None))
        self.assertEqual(self.api("one", "check", 429, mission="pool", answer=right["pool"])["retry_s"], 6)
        self.api("one", "hint", mission="read")
        with patch.object(self.app.time, "time", return_value=time.time() + 8):
            self.live("one", last_seen=time.time() + 8)
            paid = {mid: self.api("one", "check", mission=mid, answer=a)["award"]["xp"] for mid, a in right.items()}
        self.assertEqual((paid["read"], paid["cycle"], paid["night"]), (9, 11, 22))
        self.live("one")
        self.assertIsNone(self.api("one", "check", mission="read", answer=right["read"])["award"])
        self.api("one", "reset", 400)
        w = self.api("one", "again")
        self.assertEqual((w["attempt"], w["ready"], sum(1 for m in w["missions"] if m["done"])), (2, True, 0))
        self.assertNotEqual(w["values"], v["values"])
        self.live("one", attempt=2)
        self.assertEqual(self.api("one", "check", mission="read", answer=solve(w["values"])["read"])["award"]["xp"], 0)
        self.assertEqual(self.calls, [], "a room on the page never calls the runner")
        self.assertIsNone(prac.exercise("play-deadlock"), "no terminal workspace")

    def test_ticket_opens_no_shell(self):
        self.api("one", "ticket", 409)
        self.api("one", "enter")
        t = self.common.read_ticket(self.api("one", "ticket")["ticket"])
        self.assertEqual((t["s"], t["a"], t["k"]), ("quest-deadlock", 1, "quiz"))

    def test_locked(self):
        self.api("one", "enter")
        self.live("one")
        with patch.object(self.common, "read_lock", return_value={"locked": True, "why": "fs_exit", "mode": "wait", "until": time.time() + 30}):
            self.assertEqual(self.api("one", "check", 423, mission="read", answer=["none"] * 9)["gate"]["why"], "locked")
            self.api("one", "hint", 423, mission="read")

    def test_another_room_is_not_this_one(self):
        self.api("one", "enter")
        self.live("one", scenario="quest-permissions")
        self.assertEqual(self.api("one", "check", 423, mission="read", answer=["none"] * 9)["gate"]["why"], "socket")

    def test_late_and_closed(self):
        now = time.time()
        self.schedule(opens_at=now - 3600, closes_at=now - 60, late_until=now + 600)
        v = self.api("one", "enter")
        self.live("one")
        self.assertEqual(self.api("one", "check", mission="cycle", answer=solve(v["values"])["cycle"])["award"]["xp"], 6)   # half of 11, rounded
        self.schedule(now="close")
        self.api("one", "enter", 409)
        self.api("one", "check", 409, mission="read", answer=["none"] * 9)

    def test_lists_and_board(self):
        v = self.api("one", "enter")
        self.live("one")
        self.api("one", "check", mission="cycle", answer=solve(v["values"])["cycle"])
        self.api("one", "check", mission="ask", answer=["free"] * 3)
        rooms = {q["id"]: q for q in self.get("one", "/api/practice/quests")["quests"]}
        self.assertEqual({k: rooms["deadlock"][k] for k in ("kind", "terminal", "levels", "total", "cleared")}, {"kind": "playground", "terminal": False, "levels": 9, "total": 9, "cleared": 1})
        self.assertTrue(rooms["permissions"]["terminal"])
        b = {q["id"]: q for q in self.get("teacher", "/api/admin/practice/quests")["quests"]}["deadlock"]
        s = b["students"][0]
        self.assertEqual((len(b["missions"]), s["user"], s["connected"], s["missions"]["cycle"]["done"], s["missions"]["ask"]["wrong"]), (9, "one", True, True, 1))
        self.assertEqual(s["current"], "quest-deadlock-ask")


    def board(self, user="teacher", code=200, topic="deadlock"):
        r = self.web.get("/api/admin/practice/playground/board?topic=" + topic, headers=self.head.get(user, {}))
        self.assertEqual(r.status_code, code, r.data)
        return r.get_json()

    def test_mission_board(self):
        """The projected board: names and finished missions of this session, never a hint, a wrong check or an account."""
        self.assertEqual(self.board()["students"], [])
        v = self.api("two", "enter")
        self.live("two")
        self.api("two", "hint", mission="read")
        self.api("two", "check", mission="ask", answer=["free"] * 3)
        b = self.board()
        self.assertEqual(b["students"], [{"name": "TWO", "done": []}])          # a hint and a wrong check do not show
        self.assertEqual(set(b), {"topic", "now", "schedule", "session", "missions", "students"})
        self.assertEqual((set(b["topic"]), set(b["missions"][0]), len(b["missions"])), ({"id", "title"}, {"id", "n", "title"}, 9))
        self.assertFalse({"set_by", "set_at"} & set(b["schedule"]))
        self.api("two", "check", mission="cycle", answer=solve(v["values"])["cycle"])
        self.api("one", "enter")
        self.assertEqual(self.board()["students"], [{"name": "ONE", "done": []}, {"name": "TWO", "done": ["cycle"]}])     # by name, not by score
        for user in ("one", "nobody"):
            self.board(user, 403)
        for topic in ("nothing", ""):
            self.board(code=404, topic=topic)
        self.assertEqual(self.board(topic="permissions")["students"], [])       # another room has its own board

    def test_mission_board_sessions(self):
        """A board belongs to one session: the next group starts with an empty one, and a finished mission comes along."""
        v = self.api("one", "enter")
        self.live("one")
        self.api("one", "check", mission="cycle", answer=solve(v["values"])["cycle"])
        self.schedule(now="close", session=None)
        self.assertEqual([s["name"] for s in self.board()["students"]], ["ONE"])            # still there after the end
        first = self.app._quest_current_id(prac, self.app._quest_mods()[2], "deadlock", time.time())
        time.sleep(1.1)                                                         # a session is named by its opening second
        self.schedule(now="open", minutes=60)
        self.assertEqual(self.board()["students"], [])
        # the page stayed open since the session before: no "enter", but a hint
        self.live("one")
        self.api("one", "hint", mission="read")
        self.assertEqual(self.board()["students"], [{"name": "ONE", "done": ["cycle"]}])
        self.api("two", "enter")
        self.schedule(now="open", minutes=60, session=first)                    # the first session goes on
        self.assertEqual([s["name"] for s in self.board()["students"]], ["ONE"])

    def test_mission_board_same_name(self):
        same = {"e20260017": {"name": "SOK Dara", "user": "one"}, "e20260142": {"name": "SOK Dara", "user": "two"}}
        self.api("one", "enter")
        with patch.dict(self.app.STUDENTS, same, clear=True):
            self.assertEqual([s["name"] for s in self.board()["students"]], ["SOK Dara"])
        self.api("two", "enter")
        with patch.dict(self.app.STUDENTS, same, clear=True):
            self.assertEqual([s["name"] for s in self.board()["students"]], ["SOK Dara (017)", "SOK Dara (142)"])


if __name__ == "__main__":
    unittest.main()
