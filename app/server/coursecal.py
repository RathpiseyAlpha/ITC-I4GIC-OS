"""Course calendar: what was planned, what was taught, what was cancelled.

ONE SOURCE, THREE COPIES. The master copy is E:/Development/2026/course-calendar/core/. The ICT, Cloud Computing and OS
sites each hold a copy: change the master, then run course-calendar/sync.py. A test in every site compares the copies.

This module knows nothing about a site. It gets an open sqlite3 connection, the name of a calendar, who is asking and
the local time. The site checks that the person is a teacher BEFORE it calls handle() or state().

Three layers that never overwrite each other:
* cal_original        the plan as fixed at the end of the set-up. No action changes a row of it.
* cal_session_topics  planned=1: what a session is meant to cover now (may be changed for a session not logged yet).
* cal_session_topics  covered: what was really covered. Written only when a teacher logs the session.

A "track" is one weekly lecture or lab with the groups that attend it together ("Groups 1 to 3", "Group 4").
A past session that nobody logged is "to confirm". It is never counted as held, and its topics are not counted as behind.
Dates and times are the school's local time, kept as text (2026-12-24, 09:00) and never converted.
No student data is stored here.
"""
import json
import re
import sqlite3
from datetime import date, datetime, timedelta

VERSION = 1
KINDS = ("lecture", "lab")
TYPES = ("content", "fixed", "spare")       # fixed: an exam or a project task; spare: a practice or catch-up session
REASONS = {"holiday": "Holiday", "absent": "Lecturer away", "event": "School event", "room": "Room, power or internet",
           "exam": "Exam or test", "other": "Other"}
MAX_WEEKS, MAX_TRACKS, MAX_TOPICS = 30, 40, 300

SCHEMA = (
    "CREATE TABLE IF NOT EXISTS cal_meta (cal TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (cal, key))",
    """CREATE TABLE IF NOT EXISTS cal_tracks (id INTEGER PRIMARY KEY AUTOINCREMENT, cal TEXT NOT NULL, kind TEXT NOT NULL,
       name TEXT NOT NULL, weekday INTEGER NOT NULL, start TEXT NOT NULL, minutes INTEGER NOT NULL, teacher TEXT NOT NULL DEFAULT '',
       sort INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE IF NOT EXISTS cal_topics (id INTEGER PRIMARY KEY AUTOINCREMENT, cal TEXT NOT NULL, kind TEXT NOT NULL,
       week INTEGER NOT NULL, title TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'content', sort INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE IF NOT EXISTS cal_original (track INTEGER NOT NULL, topic INTEGER NOT NULL, date TEXT NOT NULL,
       ends TEXT NOT NULL, PRIMARY KEY (track, topic))""",
    """CREATE TABLE IF NOT EXISTS cal_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, track INTEGER NOT NULL, week INTEGER,
       date TEXT NOT NULL, start TEXT NOT NULL, minutes INTEGER NOT NULL, teacher TEXT NOT NULL DEFAULT '',
       state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'held', 'cancelled')), moved_from TEXT,
       extra INTEGER NOT NULL DEFAULT 0, makeup_for INTEGER, dayoff INTEGER, reason TEXT NOT NULL DEFAULT '',
       note TEXT NOT NULL DEFAULT '', logged_by TEXT, logged_at TEXT)""",
    "CREATE INDEX IF NOT EXISTS idx_cal_sessions ON cal_sessions(track, date)",
    """CREATE TABLE IF NOT EXISTS cal_session_topics (session INTEGER NOT NULL, topic INTEGER NOT NULL,
       planned INTEGER NOT NULL DEFAULT 0, covered TEXT NOT NULL DEFAULT '' CHECK (covered IN ('', 'partly', 'full')),
       PRIMARY KEY (session, topic))""",
    """CREATE TABLE IF NOT EXISTS cal_daysoff (id INTEGER PRIMARY KEY AUTOINCREMENT, cal TEXT NOT NULL, first TEXT NOT NULL,
       last TEXT NOT NULL, name TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cal_log (id INTEGER PRIMARY KEY AUTOINCREMENT, cal TEXT NOT NULL, at TEXT NOT NULL,
       who TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')""",
)


class CalendarError(ValueError):
    """A request that cannot be done. The message is safe to show. status is the HTTP answer, extra goes with it."""

    def __init__(self, message, status=400, **extra):
        super().__init__(message)
        self.status, self.extra = status, extra


# ── Small helpers ──────────────────────────────────────────────

def ensure(conn):
    """Make the tables. They have their own version (not the site's), so they never clash with a site's migrations."""
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cal_log'").fetchone():
        return
    for statement in SCHEMA:
        conn.execute(statement)
    if conn.in_transaction:
        conn.commit()


def _q(conn, sql, *args):
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return [dict(r) for r in cur.execute(sql, args).fetchall()]


def _one(conn, sql, *args):
    rows = _q(conn, sql, *args)
    return rows[0] if rows else None


def _meta(conn, cal):
    raw = {r["key"]: json.loads(r["value"]) for r in _q(conn, "SELECT key, value FROM cal_meta WHERE cal=?", cal)}
    return {"start": raw.get("start", ""), "weeks": raw.get("weeks", 16), "breaks": raw.get("breaks", []),
            "fixed_at": raw.get("fixed_at", ""), "saved": bool(raw)}


def _put(conn, cal, key, value):
    conn.execute("INSERT INTO cal_meta (cal, key, value) VALUES (?, ?, ?) ON CONFLICT(cal, key) DO UPDATE SET value=excluded.value",
                 (cal, key, json.dumps(value)))


def _day(value, what="date"):
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value or ""):
            raise ValueError
        day = date.fromisoformat(value)
    except (TypeError, ValueError):
        raise CalendarError(f"Choose the {what}.") from None
    if not 2000 <= day.year <= 2099:                    # a year typed by hand and not finished gives 0002 or 0202
        raise CalendarError(f"Check the year of the {what}.")
    return day


def _clock(value):
    if not isinstance(value, str) or not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", value):
        raise CalendarError("Choose the start time.")
    return value


def _int(value, low, high, message):
    if isinstance(value, bool) or not isinstance(value, (int, str)) or not re.fullmatch(r"-?\d{1,9}", str(value)):
        raise CalendarError(message)
    if not low <= int(value) <= high:
        raise CalendarError(message)
    return int(value)


def _minutes(value):
    return _int(value, 15, 600, "The length is from 15 to 600 minutes.")


def _text(value, limit, message=None):
    text = " ".join(value.split()) if isinstance(value, str) else ""
    if message and not text:
        raise CalendarError(message)
    return text[:limit]


def _list(value, limit, message):
    if not isinstance(value, list) or len(value) > limit:
        raise CalendarError(message)
    return value


def _starts(s):
    return datetime.fromisoformat(f"{s['date']}T{s['start']}")


def _ends(s):
    return _starts(s) + timedelta(minutes=s["minutes"])


def _nice(day):
    d = date.fromisoformat(day) if isinstance(day, str) else day
    return f"{d.day} {d:%b}"


def week_mondays(meta):
    """The Monday of each teaching week. A break week has no number: the weeks after it move on."""
    if not meta["start"]:
        return []
    day, breaks, out = date.fromisoformat(meta["start"]), set(meta["breaks"]), []
    while len(out) < meta["weeks"]:
        if day.isoformat() not in breaks:
            out.append(day)
        day += timedelta(days=7)
    return out


def _day_off(conn, cal, day):
    return _one(conn, "SELECT * FROM cal_daysoff WHERE cal=? AND first<=? AND last>=? ORDER BY id LIMIT 1", cal, day, day)


# ── Reading ────────────────────────────────────────────────────

def state(conn, cal, now, suggest=None):
    """Everything the page shows. suggest: topics and times a site offers for the set-up; they are never saved by themselves."""
    ensure(conn)
    meta = _meta(conn, cal)
    tracks = _q(conn, "SELECT id, kind, name, weekday, start, minutes, teacher FROM cal_tracks WHERE cal=? ORDER BY kind='lab', sort, id", cal)
    topics = _q(conn, "SELECT id, kind, week, title, type FROM cal_topics WHERE cal=? ORDER BY kind='lab', week, sort, id", cal)
    sessions = _q(conn, "SELECT s.* FROM cal_sessions s JOIN cal_tracks t ON t.id=s.track WHERE t.cal=? ORDER BY s.date, s.start, s.id", cal)
    links, original = {}, {}
    for r in _q(conn, "SELECT x.* FROM cal_session_topics x JOIN cal_topics t ON t.id=x.topic WHERE t.cal=? ORDER BY t.week, t.sort, t.id", cal):
        links.setdefault(r["session"], []).append(r)
    for r in _q(conn, "SELECT o.* FROM cal_original o JOIN cal_tracks t ON t.id=o.track WHERE t.cal=?", cal):
        original.setdefault(r["track"], {})[r["topic"]] = r
    made_up = {s["makeup_for"]: s["id"] for s in sessions if s["makeup_for"]}
    for s in sessions:
        own = links.get(s["id"], [])
        s["planned"] = [r["topic"] for r in own if r["planned"]]
        s["covered"] = {str(r["topic"]): r["covered"] for r in own if r["covered"]}
        s["end"] = _ends(s).strftime("%H:%M")
        s["made_up_by"] = made_up.get(s["id"])
        if s["state"] == "planned" and _ends(s) <= now:
            s["state"] = "to_confirm"
    by_track = {t["id"]: [s for s in sessions if s["track"] == t["id"]] for t in tracks}
    compare, totals = {}, {}
    for t in tracks:
        compare[t["id"]], totals[t["id"]] = _compare(by_track[t["id"]], [x for x in topics if x["kind"] == t["kind"]], original.get(t["id"], {}), now)
    out = {"setup": {k: meta[k] for k in ("start", "weeks", "breaks", "fixed_at", "saved")}, "tracks": tracks, "topics": topics,
           "sessions": sessions, "compare": compare, "totals": totals, "reasons": REASONS,
           "days_off": _q(conn, "SELECT id, first, last, name FROM cal_daysoff WHERE cal=? ORDER BY first, id", cal),
           "logged": any(s["state"] == "held" or (s["state"] == "cancelled" and not s["dayoff"]) or s["extra"] or s["moved_from"] for s in sessions),
           "now": now.strftime("%Y-%m-%dT%H:%M"), "week_mondays": [d.isoformat() for d in week_mondays(meta)]}
    if not meta["saved"] and suggest:
        out["suggest"] = suggest
    return out


def _compare(sessions, topics, original, now):
    """One track: for each topic the planned day, what happened, and the counts. Pure: no database, no clock of its own."""
    cells, behind, ahead, unplaced = {}, [], [], []
    for topic in topics:
        plan = original.get(topic["id"])
        key = str(topic["id"])
        held = [s for s in sessions if s["state"] == "held" and key in s["covered"]]
        full = next((s for s in held if s["covered"][key] == "full"), None)
        waiting = next((s for s in sessions if s["state"] == "to_confirm" and topic["id"] in s["planned"]), None)
        coming = next((s for s in sessions if s["state"] == "planned" and topic["id"] in s["planned"]), None)
        lost = [s["date"] for s in sessions if s["state"] == "cancelled" and topic["id"] in s["planned"]]
        due = bool(plan) and datetime.fromisoformat(plan["ends"]) <= now
        if full:
            status, day = "done", full["date"]
        elif waiting:
            status, day = "to_confirm", waiting["date"]
        elif topic["type"] == "spare" and due:
            status, day = "skipped", None              # a practice session that did not take place is not a delay
        elif due:
            status, day = "behind", None
        else:
            status, day = "coming", None
        if status == "behind":
            behind.append(topic["id"])
        if status == "done" and plan and not due:
            ahead.append(topic["id"])
        if status in ("behind", "coming") and not coming and topic["type"] != "spare":
            unplaced.append(topic["id"])               # still to teach, and no session is planned for it
        cells[key] = {"plan": plan["date"] if plan else None, "status": status, "date": day,
                      "partly": [s["date"] for s in held if s is not full] if not full else [],
                      "next": coming["date"] if coming else None, "cancelled": lost,
                      "days": (date.fromisoformat(full["date"]) - date.fromisoformat(plan["date"])).days if full and plan else None}
    count = lambda name: sum(1 for s in sessions if s["state"] == name)
    return cells, {"held": count("held"), "cancelled": count("cancelled"), "to_confirm": count("to_confirm"), "coming": count("planned"),
                   "made_up": sum(1 for s in sessions if s["state"] == "cancelled" and s["made_up_by"]
                                  and any(m["id"] == s["made_up_by"] and m["state"] == "held" for m in sessions)),
                   "behind": behind, "ahead": ahead, "unplaced": unplaced}


# ── Set-up ─────────────────────────────────────────────────────

def _open_setup(conn, cal):
    meta = _meta(conn, cal)
    if meta["fixed_at"]:
        raise CalendarError("The plan is fixed. Its weeks and weekly times cannot be replaced here.", 409)
    return meta


def _setup_save(conn, cal, body, who, now):
    _open_setup(conn, cal)
    start = body.get("start") or ""
    if start and _day(start, "first teaching week").weekday() != 0:
        raise CalendarError("The first teaching week starts on a Monday. Choose that Monday.")
    weeks = _int(body.get("weeks"), 1, MAX_WEEKS, f"The number of weeks is from 1 to {MAX_WEEKS}.")
    breaks = sorted({_day(b, "break week").isoformat() for b in _list(body.get("breaks") or [], 20, "At most 20 break weeks.")})
    if any(date.fromisoformat(b).weekday() != 0 for b in breaks):
        raise CalendarError("A break week is chosen by its Monday.")
    if start and any(b <= start for b in breaks):
        raise CalendarError("A break week comes after the first teaching week.")
    tracks = []
    for i, t in enumerate(_list(body.get("tracks") or [], MAX_TRACKS, f"At most {MAX_TRACKS} weekly times.")):
        if not isinstance(t, dict) or t.get("kind") not in KINDS:
            raise CalendarError("Choose Lecture or Lab for every weekly time.")
        tracks.append((cal, t["kind"], _text(t.get("name"), 60, "Name the group or groups of every weekly time."),
                       _int(t.get("weekday"), 0, 6, "Choose the day of every weekly time."), _clock(t.get("start")),
                       _minutes(t.get("minutes")), _text(t.get("teacher"), 80), i))
    topics = []
    for i, t in enumerate(_list(body.get("topics") or [], MAX_TOPICS, f"At most {MAX_TOPICS} topics.")):
        if not isinstance(t, dict) or t.get("kind") not in KINDS or t.get("type", "content") not in TYPES:
            raise CalendarError("A topic is for the lecture or for the lab.")
        topics.append((cal, t["kind"], _int(t.get("week"), 1, weeks, f"Topic weeks run from 1 to {weeks}."),
                       _text(t.get("title"), 200, "Every topic needs a title."), t.get("type", "content"), i))
    conn.execute("DELETE FROM cal_tracks WHERE cal=?", (cal,))
    conn.execute("DELETE FROM cal_topics WHERE cal=?", (cal,))
    conn.executemany("INSERT INTO cal_tracks (cal, kind, name, weekday, start, minutes, teacher, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", tracks)
    conn.executemany("INSERT INTO cal_topics (cal, kind, week, title, type, sort) VALUES (?, ?, ?, ?, ?, ?)", topics)
    for key, value in (("start", start), ("weeks", weeks), ("breaks", breaks)):
        _put(conn, cal, key, value)
    return {"weeks": weeks, "tracks": len(tracks), "topics": len(topics)}


def _setup_fix(conn, cal, body, who, now):
    """Fix the original plan and make the sessions. A week with no topic for a lecture or lab gets no session."""
    meta = _open_setup(conn, cal)
    tracks = _q(conn, "SELECT * FROM cal_tracks WHERE cal=? ORDER BY sort, id", cal)
    topics = _q(conn, "SELECT * FROM cal_topics WHERE cal=? ORDER BY week, sort, id", cal)
    if not meta["start"]:
        raise CalendarError("Choose the Monday of the first teaching week.")
    if not tracks:
        raise CalendarError("Add at least one weekly lecture or lab.")
    for kind in sorted({t["kind"] for t in tracks}):
        if not any(x["kind"] == kind for x in topics):
            raise CalendarError(f"Add the {kind} topics, or remove the weekly {kind} times.")
    for kind in sorted({x["kind"] for x in topics}):
        if not any(t["kind"] == kind for t in tracks):
            raise CalendarError(f"There are {kind} topics but no weekly {kind} time. Add the time, or remove the topics.")
    mondays, made = week_mondays(meta), 0
    for t in tracks:
        for week, monday in enumerate(mondays, 1):
            todo = [x for x in topics if x["kind"] == t["kind"] and x["week"] == week]
            if not todo:
                continue
            day = (monday + timedelta(days=t["weekday"])).isoformat()
            off = _day_off(conn, cal, day)
            sid = conn.execute("INSERT INTO cal_sessions (track, week, date, start, minutes, teacher, state, dayoff, reason, note) VALUES (?,?,?,?,?,?,?,?,?,?)",
                               (t["id"], week, day, t["start"], t["minutes"], t["teacher"], "cancelled" if off else "planned",
                                off["id"] if off else None, "holiday" if off else "", off["name"] if off else "")).lastrowid
            ends = _ends({"date": day, "start": t["start"], "minutes": t["minutes"]}).isoformat(timespec="minutes")
            for x in todo:
                conn.execute("INSERT INTO cal_session_topics (session, topic, planned) VALUES (?, ?, 1)", (sid, x["id"]))
                conn.execute("INSERT INTO cal_original (track, topic, date, ends) VALUES (?, ?, ?, ?)", (t["id"], x["id"], day, ends))
            made += 1
    _put(conn, cal, "fixed_at", now.isoformat(timespec="minutes"))
    return {"sessions": made}


def _setup_reopen(conn, cal, body, who, now):
    """Back to the set-up, to correct a mistake. Only while nothing is logged: a plan with results behind it stays."""
    if not _meta(conn, cal)["fixed_at"]:
        raise CalendarError("The plan is not fixed yet.", 409)
    if state(conn, cal, now)["logged"]:
        raise CalendarError("Sessions are already logged, moved or added, so the original plan stays as it is.", 409)
    for table in ("cal_original", "cal_sessions"):
        if table == "cal_sessions":
            conn.execute("DELETE FROM cal_session_topics WHERE session IN (SELECT s.id FROM cal_sessions s JOIN cal_tracks t ON t.id=s.track WHERE t.cal=?)", (cal,))
        conn.execute(f"DELETE FROM {table} WHERE track IN (SELECT id FROM cal_tracks WHERE cal=?)", (cal,))
    conn.execute("DELETE FROM cal_meta WHERE cal=? AND key='fixed_at'", (cal,))
    return {}


def _topic_rename(conn, cal, body, who, now):
    title = _text(body.get("title"), 200, "Type the title of the topic.")
    topic = _int(body.get("id"), 1, 10**9, "Choose a topic.")
    if not conn.execute("UPDATE cal_topics SET title=? WHERE id=? AND cal=?", (title, topic, cal)).rowcount:
        raise CalendarError("This topic no longer exists.", 404)
    return {"topic": topic}


def _track_time(conn, cal, body, who, now):
    """A new weekly time from a chosen day. Sessions already logged, moved or added keep their time; so does the original plan."""
    track = _one(conn, "SELECT * FROM cal_tracks WHERE id=? AND cal=?", _int(body.get("id"), 1, 10**9, "Choose a weekly time."), cal)
    if not track:
        raise CalendarError("This weekly time no longer exists.", 404)
    first = _day(body.get("from"), "day the new time starts").isoformat()
    weekday, start = _int(body.get("weekday"), 0, 6, "Choose the day."), _clock(body.get("start"))
    minutes, teacher = _minutes(body.get("minutes")), _text(body.get("teacher"), 80)
    changed = 0
    for s in _q(conn, "SELECT * FROM cal_sessions WHERE track=? AND extra=0 AND moved_from IS NULL AND date>=? AND (state='planned' OR dayoff IS NOT NULL)", track["id"], first):
        if _one(conn, "SELECT id FROM cal_sessions WHERE makeup_for=?", s["id"]):
            continue
        old = date.fromisoformat(s["date"])
        day = (old - timedelta(days=old.weekday()) + timedelta(days=weekday)).isoformat()
        off = _day_off(conn, cal, day)
        conn.execute("UPDATE cal_sessions SET date=?, start=?, minutes=?, teacher=?, state=?, dayoff=?, reason=?, note=? WHERE id=?",
                     (day, start, minutes, teacher, "cancelled" if off else "planned", off["id"] if off else None,
                      "holiday" if off else "", off["name"] if off else "", s["id"]))
        changed += 1
    conn.execute("UPDATE cal_tracks SET weekday=?, start=?, minutes=?, teacher=? WHERE id=?", (weekday, start, minutes, teacher, track["id"]))
    return {"track": track["id"], "from": first, "sessions": changed}


# ── Sessions ───────────────────────────────────────────────────

def _session(conn, cal, value):
    s = _one(conn, "SELECT s.*, t.kind, t.name AS track_name FROM cal_sessions s JOIN cal_tracks t ON t.id=s.track WHERE s.id=? AND t.cal=?",
             _int(value, 1, 10**9, "Choose a session."), cal)
    if not s:
        raise CalendarError("This session no longer exists. Reload the page.", 404)
    return s


def _not_logged(s):
    if s["state"] != "planned":
        raise CalendarError(f"The session of {_nice(s['date'])} is already logged. Undo that first.", 409)


def _started(s, now):
    if _starts(s) > now:
        raise CalendarError(f"The session of {_nice(s['date'])} has not started yet.", 409)


def _topics_of(conn, cal, kind, values):
    ids = [_int(v, 1, 10**9, "Choose the topics from the list.") for v in _list(values, 50, "Choose the topics from the list.")]
    known = {r["id"] for r in _q(conn, "SELECT id FROM cal_topics WHERE cal=? AND kind=?", cal, kind)}
    if len(set(ids)) != len(ids) or not set(ids) <= known:
        raise CalendarError(f"Choose the topics from the {kind} list.")
    return ids


def _stamp(conn, sid, state_, who, now, reason="", note=""):
    conn.execute("UPDATE cal_sessions SET state=?, reason=?, note=?, dayoff=NULL, logged_by=?, logged_at=? WHERE id=?",
                 (state_, reason, note, who, now.isoformat(timespec="minutes"), sid))


def _cover(conn, sid, topic, how):
    conn.execute("INSERT INTO cal_session_topics (session, topic, covered) VALUES (?, ?, ?) ON CONFLICT(session, topic) DO UPDATE SET covered=excluded.covered",
                 (sid, topic, how))


def _log(conn, cal, body, who, now):
    """Held: the topics really covered, each 'partly' or 'full'."""
    s = _session(conn, cal, body.get("id"))
    _not_logged(s)
    _started(s, now)
    rows = _list(body.get("covered") or [], 50, "Choose the topics from the list.")
    if any(not isinstance(r, dict) or r.get("how") not in ("partly", "full") for r in rows):
        raise CalendarError("Say for each topic whether it was finished or only partly covered.")
    ids = _topics_of(conn, cal, s["kind"], [r.get("topic") for r in rows])
    note = _text(body.get("note"), 500)
    if not ids and not note:
        raise CalendarError("Choose what you covered, or write a note.")
    for topic, row in zip(ids, rows):
        _cover(conn, s["id"], topic, row["how"])
    _stamp(conn, s["id"], "held", who, now, note=note)
    return {"session": s["id"], "covered": [[t, r["how"]] for t, r in zip(ids, rows)]}


def _as_planned(conn, cal, body, who, now):
    """One or many past sessions went as planned. All or nothing."""
    ids = _list(body.get("ids"), 500, "Choose the sessions.")
    if not ids:
        raise CalendarError("Choose the sessions.")
    done = []
    for value in ids:
        s = _session(conn, cal, value)
        _not_logged(s)
        _started(s, now)
        plan = _q(conn, "SELECT topic FROM cal_session_topics WHERE session=? AND planned=1", s["id"])
        if not plan:
            raise CalendarError(f"The session of {_nice(s['date'])} ({s['track_name']}) has no planned topic. Log it by itself.")
        for r in plan:
            _cover(conn, s["id"], r["topic"], "full")
        _stamp(conn, s["id"], "held", who, now)
        done.append(s["id"])
    return {"sessions": done}


def _cancel(conn, cal, body, who, now):
    s = _session(conn, cal, body.get("id"))
    _not_logged(s)
    if body.get("reason") not in REASONS:
        raise CalendarError("Choose the reason.")
    _stamp(conn, s["id"], "cancelled", who, now, body["reason"], _text(body.get("note"), 500))
    return {"session": s["id"], "reason": body["reason"]}


def _undo(conn, cal, body, who, now):
    """Take back a log or a cancellation: the session is planned again (or to confirm, when its time has passed)."""
    s = _session(conn, cal, body.get("id"))
    if s["state"] == "planned":
        raise CalendarError("This session is not logged.", 409)
    if _one(conn, "SELECT id FROM cal_sessions WHERE makeup_for=?", s["id"]):
        raise CalendarError("This session has a make-up session. Remove the make-up session first.", 409)
    conn.execute("UPDATE cal_session_topics SET covered='' WHERE session=?", (s["id"],))
    conn.execute("DELETE FROM cal_session_topics WHERE session=? AND planned=0", (s["id"],))
    conn.execute("UPDATE cal_sessions SET state='planned', reason='', note='', dayoff=NULL, logged_by=NULL, logged_at=NULL WHERE id=?", (s["id"],))
    return {"session": s["id"], "was": s["state"]}


def _clashes(conn, cal, new, skip=0):
    """Every other session of this course, not cancelled, that overlaps. Group names are free text ("All groups", "Group A") and a teacher
    may be missing, so the calendar cannot know that two sessions share nobody: it says what overlaps and the teacher decides."""
    out = []
    for s in _q(conn, "SELECT s.*, t.name AS track_name, t.kind FROM cal_sessions s JOIN cal_tracks t ON t.id=s.track "
                      "WHERE t.cal=? AND s.date=? AND s.state<>'cancelled' AND s.id<>?", cal, new["date"], skip):
        if _starts(s) < _ends(new) and _starts(new) < _ends(s):
            out.append(f"{s['track_name']}, {s['kind']}, {s['start']} to {_ends(s):%H:%M}")
    return out


def _check_free(conn, cal, new, body, skip=0):
    off = _day_off(conn, cal, new["date"])
    clash = _clashes(conn, cal, new, skip) + ([f"Day off: {off['name']}"] if off else [])
    if clash and body.get("anyway") is not True:
        raise CalendarError("This time overlaps with something else on that day.", 409, clash=clash)


def _add(conn, cal, body, who, now):
    """An extra session, on its own or as the make-up of a cancelled one."""
    if not _meta(conn, cal)["fixed_at"]:
        raise CalendarError("Finish the set-up first.", 409)
    lost = None
    if body.get("makeup_for") is not None:
        lost = _session(conn, cal, body["makeup_for"])
        if lost["state"] != "cancelled":
            raise CalendarError("Only a cancelled session can have a make-up session.", 409)
        if _one(conn, "SELECT id FROM cal_sessions WHERE makeup_for=?", lost["id"]):
            raise CalendarError("This session already has a make-up session.", 409)
    track = _one(conn, "SELECT * FROM cal_tracks WHERE id=? AND cal=?",
                 lost["track"] if lost else _int(body.get("track"), 1, 10**9, "Choose the group."), cal)
    if not track:
        raise CalendarError("Choose the group.")
    new = {"track": track["id"], "date": _day(body.get("date"), "day of the session").isoformat(), "start": _clock(body.get("start")),
           "minutes": _minutes(body.get("minutes")), "teacher": _text(body.get("teacher"), 80) or track["teacher"]}
    topics = _topics_of(conn, cal, track["kind"], body.get("topics") or [])
    _check_free(conn, cal, new, body)
    sid = conn.execute("INSERT INTO cal_sessions (track, date, start, minutes, teacher, extra, makeup_for) VALUES (?, ?, ?, ?, ?, 1, ?)",
                       (new["track"], new["date"], new["start"], new["minutes"], new["teacher"], lost["id"] if lost else None)).lastrowid
    conn.executemany("INSERT INTO cal_session_topics (session, topic, planned) VALUES (?, ?, 1)", [(sid, t) for t in topics])
    return {"session": sid, "makeup_for": lost["id"] if lost else None}


def _remove(conn, cal, body, who, now):
    s = _session(conn, cal, body.get("id"))
    if not s["extra"]:
        raise CalendarError("A session of the plan is cancelled, not removed.", 409)
    _not_logged(s)
    conn.execute("DELETE FROM cal_session_topics WHERE session=?", (s["id"],))
    conn.execute("DELETE FROM cal_sessions WHERE id=?", (s["id"],))
    return {"session": s["id"], "date": s["date"]}


def _move(conn, cal, body, who, now):
    s = _session(conn, cal, body.get("id"))
    _not_logged(s)
    new = {"track": s["track"], "date": _day(body.get("date"), "new day").isoformat(), "start": _clock(body.get("start")),
           "minutes": _minutes(body.get("minutes")), "teacher": s["teacher"]}
    _check_free(conn, cal, new, body, s["id"])
    first = s["moved_from"] or s["date"]
    conn.execute("UPDATE cal_sessions SET date=?, start=?, minutes=?, moved_from=? WHERE id=?",
                 (new["date"], new["start"], new["minutes"], None if s["extra"] or first == new["date"] else first, s["id"]))
    return {"session": s["id"], "from": s["date"], "to": new["date"]}


def _plan(conn, cal, body, who, now):
    """Change what a session not logged yet is meant to cover. The original plan stays."""
    s = _session(conn, cal, body.get("id"))
    _not_logged(s)
    ids = _topics_of(conn, cal, s["kind"], body.get("topics") or [])
    conn.execute("DELETE FROM cal_session_topics WHERE session=?", (s["id"],))
    conn.executemany("INSERT INTO cal_session_topics (session, topic, planned) VALUES (?, ?, 1)", [(s["id"], t) for t in ids])
    return {"session": s["id"], "topics": ids}


# ── Days off ───────────────────────────────────────────────────

def _dayoff_add(conn, cal, body, who, now):
    first = _day(body.get("first"), "first day off")
    last = _day(body.get("last") or body.get("first"), "last day off")
    if last < first or (last - first).days > 60:
        raise CalendarError("The last day off comes after the first, within 60 days.")
    name = _text(body.get("name"), 80, "Name the day off, for example the holiday.")
    off = conn.execute("INSERT INTO cal_daysoff (cal, first, last, name) VALUES (?, ?, ?, ?)", (cal, first.isoformat(), last.isoformat(), name)).lastrowid
    hit = conn.execute("UPDATE cal_sessions SET state='cancelled', reason='holiday', note=?, dayoff=?, logged_by=?, logged_at=? "
                       "WHERE state='planned' AND date BETWEEN ? AND ? AND track IN (SELECT id FROM cal_tracks WHERE cal=?)",
                       (name, off, who, now.isoformat(timespec="minutes"), first.isoformat(), last.isoformat(), cal)).rowcount
    return {"day_off": off, "sessions": hit}


def _dayoff_remove(conn, cal, body, who, now):
    off = _one(conn, "SELECT * FROM cal_daysoff WHERE id=? AND cal=?", _int(body.get("id"), 1, 10**9, "Choose a day off."), cal)
    if not off:
        raise CalendarError("This day off no longer exists.", 404)
    back = conn.execute("UPDATE cal_sessions SET state='planned', reason='', note='', dayoff=NULL, logged_by=NULL, logged_at=NULL "
                        "WHERE dayoff=? AND id NOT IN (SELECT makeup_for FROM cal_sessions WHERE makeup_for IS NOT NULL)", (off["id"],)).rowcount
    conn.execute("UPDATE cal_sessions SET dayoff=NULL WHERE dayoff=?", (off["id"],))     # made up already: it stays cancelled
    conn.execute("DELETE FROM cal_daysoff WHERE id=?", (off["id"],))
    return {"name": off["name"], "sessions": back}


ACTIONS = {
    "setup-save": _setup_save, "setup-fix": _setup_fix, "setup-reopen": _setup_reopen, "topic-rename": _topic_rename, "track-time": _track_time,
    "log": _log, "as-planned": _as_planned, "cancel": _cancel, "undo": _undo, "add": _add, "remove": _remove, "move": _move, "plan": _plan,
    "dayoff-add": _dayoff_add, "dayoff-remove": _dayoff_remove,
}


def act(conn, cal, action, body, who, now, suggest=None):
    """Do one action in one transaction and return the new state. Raises CalendarError; then nothing has changed."""
    ensure(conn)
    if action not in ACTIONS:
        raise CalendarError("Unknown action.", 404)
    if not isinstance(body, dict):
        raise CalendarError("The request is not readable.")
    if conn.in_transaction:
        conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        detail = ACTIONS[action](conn, cal, body, who, now)
        conn.execute("INSERT INTO cal_log (cal, at, who, action, detail) VALUES (?, ?, ?, ?, ?)",
                     (cal, now.isoformat(timespec="seconds"), who, action, json.dumps(detail)))
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    return state(conn, cal, now, suggest)


def handle(conn, cal, action, body, who, now, suggest=None):
    """For a site's route: (answer, HTTP status). action None reads the calendar."""
    try:
        if action is None:
            return state(conn, cal, now, suggest), 200
        return act(conn, cal, action, body, who, now, suggest), 200
    except CalendarError as e:
        return {"error": str(e), **e.extra}, e.status
