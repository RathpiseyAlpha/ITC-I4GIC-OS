"""Lecture quests: the quiz rooms for the lecture topics, with their own pages (quiz-rooms.html for students,
quiz-board.html for the instructor) and their XP in the practice ledger (XP, ranks, the board).

A quest is a topic's game page (for semaphores, lectures/visualizations/semaphore-quest.html). On the public site the
page shows each level's solved example (Watch) and lets anyone play the Try and Solve stages anonymously, with nothing
saved. Opened with ?room=<topic> it is the class room: the student is signed in, the page stays in fullscreen with a
quiz socket to the gateway (the practice room's lock), and the puzzles, checks, hints and XP come from here.

    private/quests/<topic>.py   TOPIC, LEVELS, make(i, seed) -> [watch, try, solve] with reference answers (git-ignored)
    playgrounds/<topic>.py      a playground room: missions in the student's own folder (public; playground.py)
    questkit.py                 the checker (a copy of quest-engine.js)
    /srv/practice/quests.json   each room's schedule: opens_at, closes_at, late_until (written by the quiz board)

Each Try and Solve stage is an exercise of its own in the ledger: id quest-<topic>-<level>-try / -solve, level "quest",
10 and 20 XP (the usual hint share and no-hint bonus; half in the optional window after closing). Replaying earns nothing.
A room is played for XP only between its opening and closing times (and in that window); before and after it is closed.
The run record of a stage keeps the attempt (new values with "new values"), the hint, the wrong checks, the wait after a
wrong check, the best stars and the failures (for the board's "most common mistake").
"""
import hashlib
import importlib.util
import math
import os
import time
from pathlib import Path

import practice as prac
import questkit as qk

HERE = Path(__file__).resolve().parent
XP = {1: 10, 2: 20}                    # Try, Solve
STAGE_NAME = {0: "watch", 1: "try", 2: "solve"}
WAITS = (6, 12, 24, 30)                # seconds after the 1st, 2nd, 3rd and later wrong check of a stage
MINUTES = 15


def quest_dir():
    env = os.environ.get("ITC_PRACTICE_QUESTS")
    if env:
        return Path(env)
    return HERE / "private" / "quests"


def playground_dir():
    return Path(os.environ.get("ITC_PRACTICE_PLAYGROUNDS") or HERE / "playgrounds")


_CAT = {"key": None, "mods": {}, "errors": []}


def catalog():
    """{topic id: module} from private/quests/*.py and playgrounds/*.py, loaded again when a file changes."""
    files = [p for d in (quest_dir(), playground_dir()) if d.is_dir() for p in sorted(d.glob("*.py"))]
    key = tuple((str(p), p.stat().st_mtime) for p in files)
    if key == _CAT["key"]:
        return _CAT["mods"]
    mods, errors = {}, []
    for p in files:
        if p.name.startswith("test"):
            continue
        try:
            spec = importlib.util.spec_from_file_location("quest_" + p.stem, str(p))
            m = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(m)
            tid = m.TOPIC["id"]
            if not prac.SCENARIO_RE.match("quest-" + tid) or tid in mods:
                raise ValueError("bad or duplicate topic id")
            mods[tid] = m
        except Exception as e:
            errors.append("%s: %s" % (p.name, e))
    _CAT.update(key=key, mods=mods, errors=errors)
    return mods


def errors():
    catalog()
    return list(_CAT["errors"])


def sid(topic, level_id, stage):
    return "quest-%s-%s-%s" % (topic, level_id, STAGE_NAME[stage])


def room_sid(topic):
    return "quest-" + topic


def metas():
    """The exercises for XP and ranks: two per level (Try and Solve)."""
    out = {}
    try:
        import escape   # escape rooms: their locks, the escape and the bonus questions (escape.py)
        out.update(escape.metas())
    except Exception as e:
        print("[practice] escape rooms not loaded:", e, flush=True)
    try:
        import playground   # playground rooms: one exercise per mission (playground.py)
        out.update(playground.metas())
    except Exception as e:
        print("[practice] playground rooms not loaded:", e, flush=True)
    for tid, m in catalog().items():
        for lv in m.LEVELS:
            for st in (1, 2):
                i = sid(tid, lv["id"], st)
                out[i] = {"id": i, "track": "", "level": "quest", "title": "%s: %s (%s)" % (m.TOPIC["title"], lv["title"], STAGE_NAME[st]),
                          "xp": XP[st], "minutes": MINUTES, "learn": lv.get("tag", ""), "topic": tid, "private": True}
    return out


def find(exercise_id):
    """(module, level index, stage) of a quest exercise id, or None."""
    for tid, m in catalog().items():
        for i, lv in enumerate(m.LEVELS):
            for st in (1, 2):
                if sid(tid, lv["id"], st) == exercise_id:
                    return m, i, st
    return None


def seed(user, topic, level_id, remix):
    """The student's own values, stable across reloads, new with each "new values". Not a secret: a seed only picks
    which of a few puzzles of the same kind a student gets."""
    msg = ("%s|%s|%s" % (user, topic, level_id)).encode("utf-8")
    base = int.from_bytes(hashlib.sha256(msg).digest()[:4], "big") % 1000000 + 1
    return base + int(remix) * 1000


def stage_for(mod, level, stage, user, remix):
    return mod.make(level, seed(user, mod.TOPIC["id"], mod.LEVELS[level]["id"], remix))[stage]


def public(st):
    """What the page gets: never the reference answer."""
    out = {k: v for k, v in st.items() if k not in ("sol",)}
    if "hint" in out:
        out["has_hint"] = True
        del out["hint"]
    if st["kind"] == "classify":
        out["cards"] = [{"stage": c["stage"]} for c in st["cards"]]   # not which kind each card is
    return out


def verify(st, answer):
    """{'ok': True, 'tiles': n} or {'ok': False, 'kind', 'msg', 'trace'|'order'}; ValueError for a malformed answer."""
    if st["kind"] == "program":
        ed = qk.edit_from(st["stage"], answer)
        r = qk.check(st["stage"], ed)
        r.pop("states", None)
        return r
    if st["kind"] == "predict":
        vals = [qk.race_value(st["start"], st["adds"], o) for o in st["orders"]]
        got = answer.get("values") if isinstance(answer, dict) else None
        if not isinstance(got, list) or len(got) != len(vals) or any(not isinstance(v, int) or isinstance(v, bool) for v in got):
            raise ValueError("values")
        bad = sum(1 for a, b in zip(got, vals) if a != b)
        return {"ok": True, "tiles": 0} if not bad else {"ok": False, "kind": "value",
                "msg": "%d of %d values are not right. Follow each order step by step: who read what, and who wrote last?" % (bad, len(vals))}
    if st["kind"] == "classify":
        got = answer.get("bins") if isinstance(answer, dict) else None
        if not isinstance(got, list) or len(got) != len(st["cards"]) or any(b not in ("yes", "no") for b in got):
            raise ValueError("bins")
        bad = sum(1 for b, c in zip(got, st["cards"]) if (b == "yes") != (c["k"] == "cycle"))
        return {"ok": True, "tiles": 0} if not bad else {"ok": False, "kind": "value",
                "msg": "%d of %d cards are in the wrong bin. For each one: can every process hold one semaphore and wait for the next? Count the starting values." % (bad, len(got))}
    raise ValueError("kind")


def stars(st, run, tiles):
    hint, wrong = bool(run.get("hint")), int(run.get("wrong", 0))
    third = not hint and wrong <= 1 and (st["kind"] != "program" or not st.get("min") or tiles <= st["min"])
    return 1 + (0 if hint else 1) + (1 if third else 0)


def wait_after(wrong):
    return WAITS[min(len(WAITS), max(1, wrong)) - 1]


def clear_entry(user, meta, run, late, now):
    return {"user": user, "kind": "clear", "sid": meta["id"], "hints": 1 if run.get("hint") else 0, "late": bool(late),
            "fast": False, "level": "quest", "base": int(meta["xp"]), "track": "", "ts": now,
            "attempt": int(run.get("attempt", 1)), "checks": int(run.get("checks", 0)), "stars": int(run.get("best", 0))}


# ── schedule: when each quiz room opens and closes (set on the quiz board, quiz-board.html) ─────────────────────

def schedules():
    return prac.read_json(prac.var() / "quests.json", {})


def save_schedules(d):
    prac.write_json(prac.var() / "quests.json", d)


def _num(x):
    if x is None or x == "":
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        v = float("nan")
    if isinstance(x, bool) or not math.isfinite(v):   # NaN or Infinity would make the JSON unreadable in the browser
        raise ValueError("a time is a number of seconds")
    return v


def room_state(topic, now=None):
    """The room's schedule and what it means now, from the server's clock.
    state: none (no session set), scheduled (opens later), open (full XP), late (the optional window after closing: half
    XP), closed. open: the room can be played for XP now (open or late); late: a solve now earns half."""
    now = now or time.time()
    r = schedules().get(topic) or {}
    o, c, lu = r.get("opens_at"), r.get("closes_at"), r.get("late_until")
    if not o or not c:
        state = "none"
    elif now < o:
        state = "scheduled"
    elif now < c:
        state = "open"
    elif lu and now < lu:
        state = "late"
    else:
        state = "closed"
    return {"state": state, "open": state in ("open", "late"), "late": state == "late", "opens_at": o, "closes_at": c,
            "late_until": lu, "now": now, "set_by": r.get("by", ""), "set_at": r.get("set_at")}


def set_schedule(topic, body, now, by):
    """Change a room's schedule from the board. body: {opens_at, closes_at, late_until} (seconds; late_until may be
    empty), or {now: "open", minutes} (open now for that many minutes), {now: "close"} (close now, no late window), or
    {now: "clear"} (no session). Returns the new room_state; ValueError with a message for the board."""
    d = schedules()
    r = dict(d.get(topic) or {})
    act = body.get("now")
    if act == "clear":
        d.pop(topic, None)
        save_schedules(d)
        return room_state(topic, now)
    if act == "open":
        try:
            minutes = float(body.get("minutes") or 0)
        except (TypeError, ValueError):
            raise ValueError("minutes is a number")
        if not 1 <= minutes <= 24 * 60:
            raise ValueError("Open it for 1 minute to 24 hours.")
        r.update(opens_at=now, closes_at=now + minutes * 60, late_until=None)
    elif act == "close":
        if not r.get("opens_at") or room_state(topic, now)["state"] in ("none", "closed"):
            raise ValueError("The room is not open.")
        if r["opens_at"] > now:        # still scheduled: closing it cancels the session
            d.pop(topic, None)
            save_schedules(d)
            return room_state(topic, now)
        r.update(closes_at=now, late_until=None)
    elif act:
        raise ValueError("now is open, close or clear")
    else:
        o, c, lu = _num(body.get("opens_at")), _num(body.get("closes_at")), _num(body.get("late_until"))
        if o is None or c is None:
            raise ValueError("Set both the opening and the closing time.")
        if c <= o:
            raise ValueError("The room must close after it opens.")
        if lu is not None and lu <= c:
            raise ValueError("The half-XP window must end after the room closes.")
        if max(c, lu or 0) <= now:
            raise ValueError("These times are already over: the room would stay closed.")
        r.update(opens_at=o, closes_at=c, late_until=lu)
    r.update(by=by, set_at=now)
    d[topic] = r
    save_schedules(d)
    return room_state(topic, now)
