"""Linux/WSL integration tests of quiz-room tests, using a temporary roster, bank and attempts."""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "examroom"), str(HERE.parents[1] / "app" / "server")]
SAMPLE = '''
TITLE = "Sample"
MINUTES = 25
FORMS = 2
def paper(i):
    return [dict(title="Example", prompt="Pick a value", code=str(i), marks=3, explain="Key",
                 fields=[dict(label="First", options=["a","b"], answer="ab"[i]), dict(label="Next",answer="other")]),
            dict(title="Explain", prompt="Why?", code="", marks=2, explain="Guide",
                 fields=[dict(label="Text",written=True)])]
'''


class Rooms(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        (root / "sample.py").write_text(SAMPLE)
        (root / "practice.json").write_text('{"gateway_url":"wss://example/term"}')
        (root / "ticket.key").write_bytes(os.urandom(40))
        roster = {u: dict(name=u.upper(), user=u) for u in ("one", "two")}
        (root / "roster.json").write_text(json.dumps(roster))
        cls.env = patch.dict(os.environ, ITC_EXAM_ETC=str(root), ITC_EXAM_OPT=str(root / "noopt"),
                             ITC_EXAM_VAR=str(root / "exam"), ITC_PRACTICE_VAR=str(root / "practice"),
                             ITC_OS_ROSTER=str(root / "roster.json"), ITC_OS_ADMINS="teacher", ITC_TEST_BANKS=str(root))
        cls.env.start()
        import app
        cls.client = app.app.test_client()
        cls.headers = {u: {"Authorization": "Bearer " + app.create_session(u)[0]} for u in ("teacher","one","two","guest")}

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()
        cls.tmp.cleanup()

    def post(self, action, status=200, actor="one", **body):
        prefix = "/api/admin/practice/tests/" if action.startswith("admin-") else "/api/practice/tests/"
        response = self.client.post(prefix + action.split("-")[-1], headers=self.headers[actor],
                                    json={"id": self.sid, **body})
        self.assertEqual(response.status_code, status, response.data)
        return response.get_json()

    def admin(self, action, status=200, **body):
        return self.post("admin-" + action, status, "teacher", **body)

    def live(self, user="one", scenario=None):
        import common
        p = common.room_dir(user, "practice")
        p.mkdir(exist_ok=True, parents=True)
        (p / "status.json").write_text(json.dumps(dict(kind="quiz", scenario=scenario or "test-" + self.sid,
                                                      attempt=1, last_seen=time.time(), connected=True)))

    def setUp(self):
        self.sid = ""
        self.config = dict(bank="sample", title="Class", opens_at=time.time()-5, closes_at=time.time()+1800,
                           minutes=25, marks=[3,2], form=1)
        self.sid = self.admin("create", **self.config)["session"]["id"]

    def test_installed_banks(self):
        import testrooms
        path = HERE / "private" / "tests"
        with patch.dict(os.environ, ITC_TEST_BANKS=str(path)):
            templates = testrooms.templates()
        if not templates:
            self.skipTest("No private banks installed")
        for bank in templates:
            self.assertEqual(len(bank["samples"]), bank["forms"])
            for types, own in zip(bank["pools"], bank["samples"]):
                self.assertEqual([t[0] for t in types], own)
                for t in types:
                    self.assertEqual(len({(q["prompt"], q["code"]) for q in t}), testrooms.MOST)
            for paper in bank["samples"]:
                public = testrooms.public_paper(paper)
                self.assertNotIn('"answer"', json.dumps(public))
                self.assertNotIn('"explain"', json.dumps(public))
                answers = {}
                for i, question in enumerate(paper):
                    for j, field in enumerate(question["fields"]):
                        if "options" in field:
                            self.assertIn(field["answer"], field["options"])
                        answers[f"{i}.{j}"] = field.get("answer", "A written response")
                expected = [None if q["fields"][0].get("written") else q["marks"] for q in paper]
                self.assertEqual(testrooms.grade(paper, answers), expected)
                self.assertEqual(testrooms.grade(paper, {}), [0] * len(paper))

    def test_permissions_and_gate(self):
        self.post("admin-templates", 403)
        self.post("admin-results", 403)
        self.post("status", 403, "guest")
        self.assertTrue(self.post("ticket")["ticket"])
        self.live(scenario="quest-another")
        self.assertIn("gate", self.post("start"))
        self.assertEqual(self.post("status")["state"], "unstarted")
        self.live()
        first = self.post("start")
        self.assertNotIn('"answer"', json.dumps(first["paper"]))
        self.assertNotIn("explain", json.dumps(first))
        self.assertEqual(first["deadline"], self.post("start")["deadline"])
        self.assertEqual(first["paper"], self.post("start")["paper"])
        self.post("save", 400, revision=0, answers={"0.0":"nonsense"})
        self.post("save", 400, revision=0, answers={"4.0":"wrong"})
        self.post("save", 400, revision=0, answers={"1.0":"x"*5001})
        self.live(scenario="quest-another")
        self.assertIn("gate", self.post("submit", revision=0, answers={}))

    def test_marking(self):
        self.live()
        self.post("start")
        answers = {"0.0":"a", "1.0":"First answer"}
        saved = self.post("save", revision=0, answers=answers)
        self.assertNotIn("scores", saved)
        self.assertEqual(self.post("start")["answers"], answers)
        self.post("save", 409, revision=0, answers={})
        self.post("submit", revision=1, answers=answers)
        self.post("start", 409)
        self.post("submit", 409, revision=2, answers={})
        self.assertNotIn("score", self.post("status"))
        self.admin("release",409)
        self.admin("close")
        self.admin("release",409)
        self.assertEqual(self.admin("results")["rows"][0]["scores"], [1.5, None])
        mark = dict(revision=2, scores=[3,2], feedback="Good")
        self.post("admin-mark", 400, "teacher", **dict(mark, scores=[3,9], user="one"))
        self.admin("mark", **dict(mark, user="one"))
        self.admin("release")
        self.assertEqual(self.post("status")["score"], 3.5)
        self.assertNotIn("paper", self.post("status", actor="two"))
        self.admin("mark", 409, **dict(mark, user="one"))

    def test_expiry(self):
        self.live()
        d = self.post("start")
        self.post("save", revision=0, answers={"0.0":"a","0.1":"other"})
        with patch("testrooms.time.time", return_value=d["deadline"]):
            self.post("save", 409, revision=1, answers={})
            self.post("submit", 409, revision=1, answers={})
            self.assertEqual(self.post("status")["state"], "expired")
            self.assertEqual(self.admin("results")["rows"][0]["scores"], [3,0])

    def change_time(self, status=200, **updates):
        timing = {k: self.config[k] for k in ("opens_at", "closes_at", "minutes")}
        return self.admin("schedule", status, **dict({"version": 0, **timing}, **updates))

    def test_reschedule(self):
        now = time.time()
        self.post("admin-schedule", 403, **self.config)
        self.change_time(400, minutes=0)
        self.change_time(400, minutes=241)
        self.change_time(400, closes_at=now-10)
        self.change_time(400, opens_at=now+4000)
        future = self.change_time(opens_at=now+200, closes_at=now+5000, minutes=15)
        self.assertEqual(future["session"]["id"], self.sid)
        self.assertEqual(future["version"], 1)
        self.post("ticket", 409)
        self.change_time(409, minutes=30)  # stale instructor tab
        self.change_time(version=1, minutes=30)
        self.live()
        first = self.post("start")
        self.assertEqual(first["session"]["minutes"], 30)
        self.change_time(409, version=2, opens_at=now+10)
        self.admin("close")
        self.change_time(409, version=2)
        self.admin("release")
        self.change_time(409, version=2)

    def test_active_extension(self):
        self.live()
        first = self.post("start")
        self.post("save", revision=0, answers={"0.0": "a"})
        # A student entering late has a room-limited deadline.
        with patch("testrooms.time.time", return_value=first["started"]+600):
            self.live("two")
            late = self.post("start", actor="two")
            self.assertEqual(late["deadline"], self.config["closes_at"])
            self.change_time(minutes=35, closes_at=self.config["closes_at"]+600)
            self.live()
            resumed = self.post("start")
            self.assertEqual(resumed["deadline"], first["deadline"]+600)
            self.assertEqual(resumed["started"], first["started"])
            self.assertEqual(resumed["answers"], {"0.0": "a"})
            self.assertNotIn("timing_history", resumed["session"])
            self.assertEqual(resumed["revision"], 1)
            self.assertEqual(resumed["paper"], first["paper"])
            self.assertEqual(self.post("status", actor="two")["deadline"], late["deadline"]+600)
        with patch("testrooms.time.time", return_value=first["deadline"]+1):
            self.live()
            self.post("submit", revision=1, answers=resumed["answers"])
            self.change_time(version=1, minutes=40, closes_at=self.config["closes_at"]+900)
            self.assertEqual(self.post("status")["state"], "submitted")
            self.assertEqual(self.post("status")["deadline"], resumed["deadline"])
            self.post("start", 409)

    def test_expired_attempt_stays_final(self):
        self.live()
        first = self.post("start")
        with patch("testrooms.time.time", return_value=first["deadline"]):
            self.change_time(minutes=45, closes_at=self.config["closes_at"]+1800)
            self.post("start", 409)
            self.assertEqual(self.post("status")["state"], "expired")
            self.live("two")
            second = self.post("start", actor="two")
            self.assertEqual(second["deadline"], self.config["closes_at"]+1800)
            self.change_time(version=1, minutes=5, closes_at=self.config["closes_at"]+1800)
            self.assertEqual(self.post("status", actor="two")["deadline"], second["started"]+300)
            self.assertEqual(self.post("status")["deadline"], first["deadline"])

    def test_last_second_extension_and_shortening(self):
        self.live()
        first = self.post("start")
        with patch("testrooms.time.time", return_value=first["deadline"]-0.25):
            self.change_time(minutes=35, closes_at=self.config["closes_at"]+600)
        with patch("testrooms.time.time", return_value=first["deadline"]+0.25):
            self.assertEqual(self.post("status")["state"], "running")
            self.change_time(version=1, minutes=10)
            self.assertEqual(self.post("status")["state"], "expired")
            self.change_time(version=2, minutes=35)
            self.assertEqual(self.post("status")["state"], "expired")
            self.post("save", 409, revision=0, answers={})

    def test_question_counts(self):
        import testrooms
        self.assertEqual(self.admin("results")["session"]["counts"], [1,1])
        for bad in ([0,0], [4,0], [True,1], [1], [1,2], [1.0,1], "11", None):   # [1,2]: only one different "Explain"
            self.admin("create", 400, **dict(self.config, counts=bad))
        s = self.admin("create", **dict(self.config, counts=[2,0]))["session"]
        self.sid = s["id"]
        self.assertEqual((s["marks"], s["total"]), ([3,3], 6))
        self.live()
        first = self.post("start")
        self.assertEqual([q["title"] for q in first["paper"]], ["Example", "Example (2)"])
        self.assertEqual([q["code"] for q in first["paper"]], ["0", "1"])
        pool = self.admin("templates")["templates"][0]["pools"][0]
        self.assertEqual(testrooms.public_paper([dict(q, marks=3) for q in pool[0][:2]]), first["paper"])
        answers = {"0.0":"a", "0.1":"other", "1.0":"b"}
        self.post("submit", revision=0, answers=answers)
        self.admin("close")
        self.admin("release")
        self.assertEqual(self.post("status")["score"], 4.5)

    def test_change_questions(self):
        change = dict(counts=[2,1], marks=[4,5])
        self.post("admin-questions", 403, **change)
        self.admin("questions", 400, counts=[0,0], marks=[4,5])
        s = self.admin("questions", **change)["session"]
        self.assertEqual((s["marks"], s["total"], s["each"]), ([4,4,5], 13, [4,5]))
        self.live()
        self.assertTrue(self.admin("results")["can_edit_questions"])
        self.assertEqual([q["marks"] for q in self.post("start")["paper"]], [4,4,5])
        self.assertFalse(self.admin("results")["can_edit_questions"])
        self.admin("questions", 409, **change)
        self.sid = self.admin("create", **self.config)["session"]["id"]
        self.admin("close")
        self.admin("questions", 409, **change)

    def test_schedule(self):
        for field, bad in [("minutes",0), ("marks",[2]), ("form",3), ("opens_at",float("inf")), ("closes_at",1)]:
            self.admin("create",400, **dict(self.config, **{field:bad}))
        self.sid = self.admin("create", **dict(self.config, opens_at=time.time()+1200))["session"]["id"]
        self.post("ticket",409)
        self.post("start",409)
        self.admin("close")
        self.post("ticket",409)


if __name__ == "__main__":
    unittest.main()
