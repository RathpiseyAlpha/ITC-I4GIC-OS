"""Releasing an exam's results: a temporary exam, roster and made-up paper. Linux or WSL: python3 test_exam_release.py"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
PAPER = '''
from pathlib import Path
import json
import common
class eb:
    class BankError(Exception): pass
PART_TITLES = {"A": ("Paths", "Lab 1"), "B": ("Pipes", "Lab 2")}
def set_roster_source(fn): pass
def bank(): pass
def part_marks(cfg): return 4 if cfg.get("written") is False else 6
def draw(user): return {"scenarios": {"A": "A-x" if user == "one" else "A-y", "B": "B-x"}}
def corrections(): return common.read_json(common.var_dir() / "e1" / "corrections.json", []) or []
def checks(root, user, parts, v=None, kernel=None):
    done = (Path(root) / "done").read_text().split()
    return {p: [dict(id=p + n, marks=2, ok=p + n in done and not (p + n == "B2" and kernel != "k1"), present=True, note="SECRETWHY", want="SECRETWANT") for n in "12"] for p in parts}
def paper(user, parts, folder):
    return {"parts": [dict(id=p, title=PART_TITLES[p][0], lab=PART_TITLES[p][1], tasks=[dict(id=p + n, text="Do " + p + n) for n in "12"]) for p in parts]}
def graded(res, scen, parts, fixes):
    points = of = 0
    for p in parts:
        for i in res[p]:
            mode = next((c["mode"] for c in fixes if c["scenario"] == scen[p] and c["slot"] == i["id"]), "")
            if mode != "ignore":
                of += 2
                points += 2 if i["ok"] or mode == "give" else 0
    return dict(points=points, of=of)
'''


class Release(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = root = Path(self.tmp.name)
        env = patch.dict(os.environ, ITC_EXAM_ETC=str(root), ITC_EXAM_OPT=str(root / "opt"), ITC_EXAM_VAR=str(root / "var"),
                         ITC_PRACTICE_VAR=str(root / "practice"), ITC_OS_ROSTER=str(root / "roster.json"), ITC_OS_ADMINS="teacher")
        env.start()
        self.addCleanup(env.stop)
        (root / "opt").mkdir()
        (root / "opt" / "midterm.py").write_text(PAPER)
        shutil.copy(HERE / "common.py", root / "opt")
        (root / "roster.json").write_text(json.dumps({"s" + u: dict(name=u.upper(), user=u) for u in ("one", "two", "gone", "lost")}))
        self.kernel("k1")
        self.config()
        for user in ("one", "two", "lost"):
            d = root / "var" / "rec" / user / "e1"
            d.mkdir(parents=True)
            (d / "events.jsonl").write_text('{"k":"start"}\n')
        for user, done in (("one", "A1 B1 B2"), ("two", "A1"), ("gone", "")):
            d = root / "var" / "e1" / "collect" / user / "1"
            d.mkdir(parents=True)
            (d / "done").write_text(done)
        self.phase("closed")
        sys.path[:0] = [p for p in (str(HERE.parents[1] / "app" / "server"),) if p not in sys.path]
        import app
        self.app = app
        rel = patch.object(app, "_EXAM_RELEASES_FILE", root / "exam-releases.json")
        rel.start()
        self.addCleanup(rel.stop)
        self.client = app.app.test_client()
        self.head = {u: {"Authorization": "Bearer " + app.create_session(u)[0]} for u in ("teacher", "one", "two", "gone", "lost", "guest")}

    def kernel(self, release):
        k = patch("os.uname", return_value=os.uname_result(("Linux", "test", release, "", "x86_64")))
        k.start()
        self.addCleanup(k.stop)

    def config(self, **more):
        (self.root / "exam.json").write_text(json.dumps({**dict(id="e1", title="Midterm", duration_min=50, parts=["A", "B"], folder="midterm",
                                                               written=False), **more}))

    def phase(self, phase, exam="e1"):
        (self.root / "var" / exam).mkdir(parents=True, exist_ok=True)
        (self.root / "var" / exam / "state.json").write_text(json.dumps(dict(phase=phase, start=None, end=None)))

    def board(self, status=200, actor="teacher", **body):
        url = "/api/admin/exam/release"
        r = self.client.post(url, headers=self.head[actor], json={"exam": "e1", **body}) if body else self.client.get(url, headers=self.head[actor])
        self.assertEqual(r.status_code, status, r.data)
        return r.get_json()

    def mine(self, user="one"):
        r = self.client.get("/api/exam/my/results", headers=self.head[user])
        self.assertEqual(r.status_code, 200)
        return r.get_json()["results"]

    def test_release_hide_and_privacy(self):
        self.board(403, actor="one")
        self.board(403, actor="one", action="release", expected=True)
        d = self.board()
        self.assertIsNone(d["released"])
        self.assertEqual({r["name"]: (r["state"], r["points"]) for r in d["rows"]},
                         {"ONE": ("ok", 6), "TWO": ("ok", 2), "GONE": ("absent", None), "LOST": ("problem", None)})
        self.assertEqual(self.mine(), [])
        self.board(400, action="release")
        self.board(400, action="other", expected=True)
        self.board(409, action="release", expected=False, exam="old")
        self.assertFalse(self.board(action="release", expected=False)["released"]["outdated"])
        r = self.mine()[0]
        self.assertEqual((r["points"], r["of"], [p["points"] for p in r["parts"]]), (6, 8, [2, 4]))
        self.assertNotIn("SECRET", json.dumps(r))
        self.assertNotIn("TWO", json.dumps(r))
        self.assertEqual(self.mine("two")[0]["points"], 2)
        self.assertEqual(self.mine("gone")[0]["state"], "absent")
        self.assertEqual(set(self.mine("lost")[0]), {"id", "title", "at", "state"})
        self.assertEqual(self.mine("guest"), [])
        self.assertEqual(self.app._EXAM_RELEASES_FILE.stat().st_mode & 0o777, 0o600)
        self.board(action="release", expected=True)
        self.assertIn("SECRETWANT", json.dumps(self.mine()))
        self.assertIsNone(self.board(action="hide")["released"])
        self.assertEqual(self.mine(), [])

    def test_corrections_need_an_update(self):
        self.board(action="release", expected=False)
        (self.root / "var" / "e1" / "corrections.json").write_text(json.dumps(
            [dict(scenario="A-x", slot="A2", mode="give"), dict(scenario="B-x", slot="B2", mode="ignore")]))
        self.assertTrue(self.board()["released"]["outdated"])
        self.assertEqual(self.mine()[0]["points"], 6)
        self.assertFalse(self.board(action="release", expected=False)["released"]["outdated"])
        self.assertEqual([(self.mine(u)[0]["points"], self.mine(u)[0]["of"]) for u in ("one", "two")], [(6, 6), (2, 6)])

    def test_a_new_kernel_changes_nothing(self):
        self.board(action="release", expected=False)
        self.kernel("k2")
        self.assertFalse(self.board()["released"]["outdated"])
        self.board(action="release", expected=True)
        self.assertEqual(self.mine()[0]["points"], 6)

    def test_when_it_is_refused(self):
        for phase in ("sealed", "open"):
            self.phase(phase)
            self.assertTrue(self.board()["blocked"])
            self.board(409, action="release", expected=False)
        self.phase("closed")
        for more in (dict(mock=True), dict(written=True)):
            self.config(**more)
            self.board(409, action="release", expected=False)

    def test_kept_for_the_next_exam(self):
        self.board(action="release", expected=False)
        self.config(id="e2", title="Final")
        self.phase("sealed", "e2")
        self.assertEqual(self.mine()[0]["title"], "Midterm")
        self.phase("open", "e2")
        self.assertEqual(self.mine(), [])

    def test_a_damaged_file_is_not_overwritten(self):
        self.app._EXAM_RELEASES_FILE.write_text("{broken")
        r = self.client.post("/api/admin/exam/release", headers=self.head["teacher"], json=dict(exam="e1", action="release", expected=False))
        self.assertEqual(r.status_code, 500)
        self.assertEqual(self.app._EXAM_RELEASES_FILE.read_text(), "{broken")


if __name__ == "__main__":
    unittest.main()
