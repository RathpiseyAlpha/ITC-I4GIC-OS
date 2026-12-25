"""Playground rooms: quiz rooms where one student works through small missions, in a real terminal or on the page.

A playground topic is a file in server/practice/playgrounds/ with TOPIC["kind"] == "playground" and LEVELS = []. It has
MISSIONS (each kind "terminal", checked by the runner in the student's own folder, or "answer", typed on the page),
check_answer(mission, v, answer), public(v) and a WORKSPACE (the folder, set up and checked like a practice scenario).
Its room is scheduled on the quiz board like any quest. The missions may be done in any order.

A room without a terminal (e.g. playgrounds/deadlock.py) has no WORKSPACE and no FOLDER, but values(pick) in the module
itself, and every mission is an "answer". It makes no folder, opens no shell (its socket is a quiz's: only the
full-screen lock), and so takes no place in the queue of the practice shells.

Unlike the quests and the escape rooms, these files are public (tracked in git): the room's page also has a practice
version for everybody, with the same missions in a small Linux in the browser, so there is no secret to keep.

Progress is kept per student, across sessions, in the room's run record (runs.json, id quest-<topic>):

    "play": {"attempt": n, "ready": bool, "m": {mission: {"hints", "wrong", "wait_until", "checks", "done", "late"}}}

A finished mission pays its XP once (the usual hint share and no-hint bonus; half in the optional window after closing).
"play again" makes a new attempt with new values; it earns nothing.
"""
from functools import lru_cache

import practice as prac

MAX_HINTS = 3
WAITS = (6, 12, 24, 30)     # seconds after the 1st, 2nd, 3rd and later wrong typed answer of a mission


class Refused(Exception):
    pass


def is_playground(mod):
    return (getattr(mod, "TOPIC", None) or {}).get("kind") == "playground"


def topics():
    import quests
    return {tid: m for tid, m in quests.catalog().items() if is_playground(m)}


def terminal(mod):
    """The room's folder (its WORKSPACE), or None in a room that is played on the page only."""
    return getattr(mod, "WORKSPACE", None)


class _OnPage:
    """What practice.values needs, for a room without a WORKSPACE."""
    def __init__(self, mod):
        self.META, self.values = {"id": "play-" + mod.TOPIC["id"]}, mod.values


def workspaces():
    """{workspace id: scenario-like object} of every playground with a terminal (practice.exercise looks here last)."""
    return {w.META["id"]: w for w in map(terminal, topics().values()) if w}


def sid(tid, mission):
    return "quest-%s-%s" % (tid, mission)


def metas():
    """The XP exercises: one per mission."""
    out = {}
    for tid, m in topics().items():
        for x in m.MISSIONS:
            i = sid(tid, x["id"])
            out[i] = {"id": i, "track": "", "level": "quest", "title": "%s: %s" % (m.TOPIC["title"], x["title"]), "xp": int(x["xp"]),
                      "minutes": 5, "learn": "", "topic": tid, "private": False}
    return out


def mission(mod, mid):
    return next((x for x in mod.MISSIONS if x["id"] == mid), None)


# ── one student's progress ───────────────────────────────────────────────────────────────────────────────────────────

def state(room):
    """The "play" part of a room's run record, made when it is missing."""
    p = room.setdefault("play", {})
    p.setdefault("attempt", 1)
    p.setdefault("ready", False)
    p.setdefault("m", {})
    return p


def of(p, mid):
    return p["m"].setdefault(mid, {"hints": 0, "wrong": 0, "wait_until": 0, "checks": 0, "done": None})


def done(mod, p):
    return [x["id"] for x in mod.MISSIONS if (p["m"].get(x["id"]) or {}).get("done")]


def finished(mod, p):
    return len(done(mod, p)) == len(mod.MISSIONS)


def values(mod, user, p):
    """The student's values for this attempt. Read them, never change them: a room on the page keeps them in memory."""
    if terminal(mod):
        return prac.values(terminal(mod), user, int(p["attempt"]))
    return _page_values(mod, user, int(p["attempt"]))


@lru_cache(maxsize=512)
def _page_values(mod, user, attempt):
    return prac.values(_OnPage(mod), user, attempt)      # a table with the right shape may take many tries to find


def take_hint(p, mid):
    r = of(p, mid)
    if r["done"]:
        raise Refused("This mission is done.")
    if r["hints"] >= MAX_HINTS:
        raise Refused("There are no more hints for this mission.")
    r["hints"] += 1
    return r["hints"]


def wait_left(p, mid, now):
    return max(0.0, float((p["m"].get(mid) or {}).get("wait_until") or 0) - now)


def wrong(p, mid, now, typed):
    """A wrong check. Only a typed answer makes the student wait: the terminal has the runner's own pause."""
    r = of(p, mid)
    r["wrong"] += 1
    if typed:
        r["wait_until"] = now + WAITS[min(len(WAITS), r["wrong"]) - 1]


def clear(tid, p, mid, user, now, late, entries, meta):
    """Mark a mission done and write its ledger line (call inside prac.locked()). Returns the XP it paid: 0 for a
    mission that this student cleared before (a new attempt)."""
    r = of(p, mid)
    r["done"], r["late"], r["wait_until"] = now, bool(late), 0
    i = sid(tid, mid)
    if any(e.get("user") == user and e.get("sid") == i and e.get("kind") == "clear" for e in entries):
        return 0
    prac.append_ledger({"user": user, "kind": "clear", "sid": i, "hints": int(r["hints"]), "late": bool(late), "fast": False, "level": "quest",
                        "base": int(meta["xp"]), "track": "", "ts": now, "attempt": int(p["attempt"]), "checks": int(r["checks"])})
    return prac.first_clear_xp(int(meta["xp"]), "quest", int(r["hints"]), bool(late), False)


def again(mod, p):
    """New values and a new folder, once every mission is done."""
    if not finished(mod, p):
        raise Refused("Finish every mission first." + (" To start the folder again with the same values, reset it." if terminal(mod) else ""))
    p.setdefault("first", p["m"])   # the round that counted, for the quiz board
    p.update(attempt=int(p["attempt"]) + 1, ready=False, m={})


def board(p):
    """The missions for the quiz board: the first round, the one with XP. Playing again does not empty the student's row."""
    return (p or {}).get("first") or (p or {}).get("m") or {}


def view(mod, p, now):
    """The missions for the page: no answer in it."""
    out = []
    for x in mod.MISSIONS:
        r = p["m"].get(x["id"]) or {}
        out.append(dict(x, done=r.get("done"), hints=int(r.get("hints", 0)), wrong=int(r.get("wrong", 0)), wait=round(wait_left(p, x["id"], now), 1)))
    return out
