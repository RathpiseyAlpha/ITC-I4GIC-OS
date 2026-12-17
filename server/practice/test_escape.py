"""Tests of the escape rooms' team rules (escape.py), with a made-up room (no answers here).

    python3 server/practice/test_escape.py
"""
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
os.environ["ITC_PRACTICE_VAR"] = tempfile.mkdtemp(prefix="escape-test-")

import escape  # noqa: E402
import practice as prac  # noqa: E402


def room():
    m = types.SimpleNamespace()
    m.TOPIC = {"id": "testroom", "title": "Test room", "kind": "escape", "page": "x.html"}
    m.LOCKS = [{"n": i, "id": "lock%d" % i, "title": "L%d" % i, "where": "terminal", "skill": "", "xp": 10} for i in (1, 2, 3, 4)]
    m.BONUS = [{"n": 1, "id": "bonus1", "title": "B1"}]
    m.ESCAPE_XP, m.BONUS_XP = 20, 5
    m.hints = lambda v, n: ["h1", "h2", "h3"]
    return m


class Teams(unittest.TestCase):
    def setUp(self):
        self.m = room()
        escape.metas_cache = lambda: {escape.sid("testroom", k): {"id": escape.sid("testroom", k), "xp": xp}
                                      for k, _t, xp in escape.keys(self.m)}
        self.d = {"sessions": {}, "attempts": {}}
        self.s = escape.session(self.d, "1")

    def test_create_join_codes(self):
        t = escape.create(self.d, self.s, "op", 100)
        self.assertEqual(len(t["code"]), 4)
        self.assertTrue(all(c in escape.CODE_CHARS for c in t["code"]))
        self.assertEqual(t["attempt"], 1)
        with self.assertRaises(escape.Refused):
            escape.create(self.d, self.s, "op", 101)          # one team per student
        escape.join(self.s, "nav", " " + t["code"].lower() + " ", 102)   # case and spaces do not matter
        self.assertEqual(t["members"], ["op", "nav"])
        escape.join(self.s, "third", t["code"], 103)
        with self.assertRaises(escape.Refused):
            escape.join(self.s, "fourth", t["code"], 104)     # three at most
        with self.assertRaises(escape.Refused):
            escape.join(self.s, "x", "ZZZZ", 104)             # no such code
        t2 = escape.create(self.d, self.s, "op2", 105)
        self.assertNotEqual(t2["code"], t["code"])
        self.assertNotEqual(t2["name"], t["name"])
        escape.create(self.d, escape.session(self.d, "2"), "op", 200)   # a new session: a new team and a new folder attempt
        self.assertEqual(self.d["attempts"]["op"], 2)

    def test_leave_rules(self):
        t = escape.create(self.d, self.s, "op", 100)
        escape.join(self.s, "nav", t["code"], 101)
        with self.assertRaises(escape.Refused):
            escape.leave(self.s, "op")                         # the Operator leaves last
        escape.leave(self.s, "nav")
        self.assertIsNone(escape.team_of(self.s, "nav"))
        escape.join(self.s, "nav", t["code"], 102)
        t["locks"]["1"] = {"at": 103}
        with self.assertRaises(escape.Refused):
            escape.leave(self.s, "nav")                        # not after a lock opened
        t2 = escape.create(self.d, self.s, "solo", 104)
        escape.leave(self.s, "solo")                           # alone, before a lock: the team ends
        self.assertNotIn(t2["id"], self.s["teams"])

    def test_hints_solo_and_team(self):
        t = escape.create(self.d, self.s, "op", 100)
        self.assertEqual(escape.hint_limit(t), escape.HINTS_SOLO)
        for i in range(3):
            self.assertEqual(len(escape.take_hint(self.m, t, 1, {})), i + 1)
        with self.assertRaises(escape.Refused):
            escape.take_hint(self.m, t, 1, {})
        with self.assertRaises(escape.Refused):
            escape.take_hint(self.m, t, 2, {})                 # only for the current lock
        t2 = escape.create(self.d, self.s, "a", 100)
        escape.join(self.s, "b", t2["code"], 101)
        escape.take_hint(self.m, t2, 1, {})
        escape.take_hint(self.m, t2, 1, {})
        with self.assertRaises(escape.Refused):
            escape.take_hint(self.m, t2, 1, {})                # a pair gets two
        self.assertEqual(escape.penalty(t2), 2 * escape.HINT_PENALTY_S)

    def test_waits(self):
        t = escape.create(self.d, self.s, "op", 100)
        for n, w in enumerate(escape.WAITS + (escape.WAITS[-1],), 1):
            escape.wrong(t, "1", 1000, "no", "op")
            self.assertAlmostEqual(escape.wait_left(t, "1", 1000), w)

    def test_xp_for_members_present(self):
        with prac.locked():
            t = escape.create(self.d, self.s, "op", 100)
            for n in (1, 2):
                escape.open_lock(self.m, "testroom", t, n, "op", 110 + n, False, "ok")
            escape.join(self.s, "late", t["code"], 120)
            for n in (3, 4):
                escape.open_lock(self.m, "testroom", t, n, "late", 130 + n, False, "ok")
        lines = [e for e in prac.ledger() if e.get("team") == t["id"]]
        mine = sorted(e["sid"] for e in lines if e["user"] == "op")
        late = sorted(e["sid"] for e in lines if e["user"] == "late")
        self.assertEqual(mine, sorted(escape.sid("testroom", k) for k in ("lock1", "lock2", "lock3", "lock4", "escape")))
        self.assertEqual(late, sorted(escape.sid("testroom", k) for k in ("lock3", "lock4", "escape")))
        self.assertEqual(escape.current(self.m, t), 0)
        self.assertEqual(t["escaped"], 134)
        st = prac.standings(prac.ledger(), escape.metas_cache())
        self.assertEqual(st["op"]["xp"], 4 * 11 + 22)          # no hints: +10%

    def test_board_order(self):
        a = escape.create(self.d, self.s, "a", 100)
        b = escape.create(self.d, self.s, "b", 100)
        c = escape.create(self.d, self.s, "c", 100)
        a["locks"] = {"1": {"at": 200}}
        b["locks"] = {"1": {"at": 150}}
        b["hints"] = {"1": 2}                                  # +4 minutes
        rows = escape.board(self.m, self.s, 300)["teams"]
        self.assertEqual([r["name"] for r in rows], [a["name"], b["name"], c["name"]])
        self.assertNotIn("members", rows[0])                   # the projected board: team names only
        self.assertEqual(escape.board(self.m, self.s, 300)["firsts"]["1"]["team"], b["name"])
        rows = escape.board(self.m, self.s, 300, names={"a": "Dara"})["teams"]
        self.assertTrue(any(r.get("members") for r in rows))


if __name__ == "__main__":
    unittest.main(verbosity=1)
