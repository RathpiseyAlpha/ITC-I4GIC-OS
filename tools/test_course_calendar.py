#!/usr/bin/env python3
"""Checks for the course calendar's routes on the website: python3 tools/test_course_calendar.py   (Linux or WSL, needs flask)

The real API and its real sign-in, with a calendar in a temporary folder. The calendar's own rules are tested with the master copy
(course-calendar/tests/test_coursecal.py in the instructor's folder); here also: this copy is the same as the master, when it is there.
"""
import contextlib
import io
import json
import os
import re
import sys
import tempfile
import threading
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
SITE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SITE / "app" / "server"))
TMP = tempfile.TemporaryDirectory()
ROOT = Path(TMP.name)
(ROOT / "roster.json").write_text(json.dumps({"e1": {"user": "one", "name": "Student One"}}))
with mock.patch.dict(os.environ, ITC_OS_ROSTER=str(ROOT / "roster.json"), ITC_OS_ADMINS="teacher", ITC_CALENDAR_DB=str(ROOT / "none.db"),
                     ITC_PORTFOLIO_FILE=str(ROOT / "none.json")), contextlib.redirect_stdout(io.StringIO()):
    import app as api
    import course_calendar
api._SESSIONS_FILE = ROOT / "sessions.json"      # never the real sign-ins of this computer
SIGNED_IN = {u: {"Authorization": "Bearer " + api.create_session(u)[0]} for u in ("teacher", "one")}
URL = "/api/admin/calendar"
SETUP = {"start": "2026-11-02", "weeks": 2, "breaks": [],
         "tracks": [{"kind": "lab", "name": "Group A", "weekday": 1, "start": "13:00", "minutes": 120, "teacher": ""}],
         "topics": [{"kind": "lab", "week": 1, "title": "One"}, {"kind": "lab", "week": 2, "title": "Two"}]}


class CourseCalendar(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Path(folder.name) / "calendar.db"
        for name, value in (("STORE", self.store), ("school_now", lambda: datetime(2026, 11, 5, 12, 0))):
            p = mock.patch.object(course_calendar, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.client = api.app.test_client()

    def get(self, who="teacher"):
        return self.client.get(URL, headers=SIGNED_IN.get(who, {}))

    def post(self, action, body=None, who="teacher"):
        return self.client.post(f"{URL}/{action}", json=body or {}, headers=SIGNED_IN.get(who, {}))

    def test_only_the_instructor(self):
        for who in ("nobody", "one"):
            self.assertEqual((self.get(who).status_code, self.post("setup-save", SETUP, who).status_code), (403, 403))
        self.assertFalse(self.store.exists())                    # refused before anything is opened

    def test_offers_the_specification_and_can_save_it(self):
        s = self.get().get_json()
        offer = s["suggest"]
        self.assertEqual((offer["weeks"], offer["tracks"], "start" in offer, s["setup"]["saved"]), (16, [], False, False))
        self.assertEqual(self.post("setup-save", {**SETUP, "weeks": 16, "topics": offer["topics"]}).status_code, 200)

    def test_the_whole_way(self):
        self.post("setup-save", SETUP)
        s = self.post("setup-fix").get_json()
        self.assertEqual([(x["date"], x["state"]) for x in s["sessions"]], [("2026-11-03", "to_confirm"), ("2026-11-10", "planned")])
        first, second = (x["id"] for x in s["sessions"])
        s = self.post("cancel", {"id": first, "reason": "room"}).get_json()
        self.assertEqual((s["sessions"][0]["state"], s["sessions"][0]["logged_by"]), ("cancelled", "teacher"))
        r = self.post("as-planned", {"ids": [second]})
        self.assertEqual((r.status_code, "not started" in r.get_json()["error"]), (409, True))
        self.assertEqual(self.get().get_json()["sessions"], s["sessions"])
        self.assertEqual(self.client.post(f"{URL}/cancel", data="not json", headers=SIGNED_IN["teacher"]).status_code, 400)

    def test_two_tabs_at_once(self):
        self.post("setup-save", SETUP)
        answers = []

        def work(n):
            c = api.app.test_client()
            answers.extend(c.post(f"{URL}/dayoff-add", json={"name": f"{n}-{i}", "first": "2026-12-01"}, headers=SIGNED_IN["teacher"]).status_code for i in range(6))
        threads = [threading.Thread(target=work, args=(n,)) for n in range(4)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual((set(answers), len(self.get().get_json()["days_off"])), ({200}, 24))


class Files(unittest.TestCase):
    def text(self, path):
        return (SITE / path).read_text(encoding="utf-8")

    def test_this_copy_is_the_shared_one(self):
        master = SITE.parent / "course-calendar"
        if not master.is_dir():
            self.skipTest("the shared calendar's folder is not on this computer")
        for source, target in {"core/coursecal.py": "app/server/coursecal.py", "core/coursecal.js": "app/calendar/coursecal.js",
                               "core/coursecal.css": "app/calendar/coursecal.css", "seeds/os.json": "app/server/calendar-topics.json"}.items():
            self.assertEqual(self.text(target), (master / source).read_text(encoding="utf-8"), f"{target}: change the master, then run course-calendar/sync.py")

    def test_the_calendar_is_never_published(self):
        self.assertIn("app/server/course-calendar.db*", self.text(".gitignore").splitlines())

    def test_the_portal_sends_the_instructor_back(self):
        allowed = re.search(r"return /(\^\(exam\|.*?\$)/\.test\(next\)", self.text("app/js/app.js")).group(1).replace(r"\/", "/")
        self.assertTrue(re.match(allowed, "course-calendar.html"))
        self.assertIn("index.html?next=course-calendar.html", self.text("app/calendar/page.js"))

    def test_the_page_never_takes_the_servers_address_from_the_link(self):
        self.assertNotIn("location.search", self.text("app/calendar/page.js"))


if __name__ == "__main__":
    unittest.main()
