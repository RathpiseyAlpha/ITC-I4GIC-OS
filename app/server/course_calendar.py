"""The course calendar on the website: what was planned, taught and cancelled (instructor only).

GET  /api/admin/calendar            everything the page (course-calendar.html) shows
POST /api/admin/calendar/<action>   one action (coursecal.ACTIONS); the answer is the new state

The rules are in coursecal.py, a copy shared with the ICT and Cloud Computing sites: do not change it here (see its first lines).
The calendar is in its own file, course-calendar.db, beside this module. It is not in git, so an update of the site leaves it alone.
Nothing about students is in it. calendar-topics.json only offers the topics for the set-up; it saves nothing by itself.
This module must not be called calendar.py: that would hide Python's own calendar module from the whole server.
"""
import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import jsonify, request

import coursecal

HERE = Path(__file__).resolve().parent
STORE = Path(os.environ.get("ITC_CALENDAR_DB", str(HERE / "course-calendar.db")))
TOPICS = HERE / "calendar-topics.json"
CAL = "os"
ZONE = timezone(timedelta(hours=7))          # school time (Cambodia), whatever the server's own clock is set to


def school_now():
    return datetime.now(ZONE).replace(tzinfo=None)


def suggestion():
    try:
        return json.loads(TOPICS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def register(app, admin_required):
    def answer(action, body=None):
        # One connection for one request: Flask serves each request in its own thread.
        with closing(sqlite3.connect(STORE, timeout=15)) as conn:
            data, status = coursecal.handle(conn, CAL, action, body, request._session["username"], school_now(), suggestion())
        return jsonify(data), status

    @app.route("/api/admin/calendar")
    @admin_required
    def route_admin_calendar():
        return answer(None)

    @app.route("/api/admin/calendar/<action>", methods=["POST"])
    @admin_required
    def route_admin_calendar_action(action):
        return answer(action, request.get_json(silent=True))
