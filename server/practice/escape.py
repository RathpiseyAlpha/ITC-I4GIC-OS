"""Escape rooms: lecture quests played by teams (a pair, three students, or one student alone), in the quiz rooms.

An escape topic is a quest file (private/quests/<topic>.py) with TOPIC["kind"] == "escape". It has LOCKS (opened in
order), BONUS questions, hints(v, n), a WORKSPACE (a practice scenario: the terminal's folder, set up and checked by the
runner in the Operator's account) and the checks of each lock. Its room is scheduled on the quiz board like any quest.

A team lives for one session of the room (the quiz board's session: reopening the room keeps it, a new session starts
fresh). The student who starts it is the Operator: the terminal is in their account, the folder's values are theirs.
Partners join with the team's four-letter code and see the Mission page (Navigator view). Every lock opened pays XP to
every member already in the team (a member who joins later gets XP for the locks opened after that). Hints and wrong
answers belong to the team; each hint adds HINT_PENALTY_S to the team's time on the escape board.

    /srv/practice/escape/<topic>.json   {"sessions": {<session key>: {"teams": {id: team}, "by_user": {user: id}}},
                                         "attempts": {user: n}}  (n: the Operator's workspace attempt, new for each team)
"""
import random
import string
import time

import practice as prac

HINT_PENALTY_S = 120
MAX_MEMBERS = 3
HINTS_TEAM = 2              # hints per lock for a team of two or more
HINTS_SOLO = 3              # a team of one gets one more
WAITS = (6, 12, 24, 30)     # seconds after the 1st, 2nd, 3rd and later wrong answer of a lock (typed answers)
NAMES = ("Atomic Mango", "Mutex Tigers", "Race Rabbits", "Lock Smiths", "Kernel Kites", "Thread Pandas", "Signal Owls",
         "Pipe Pythons", "Shell Sharks", "Fork Foxes", "Cache Cobras", "Byte Bees", "Socket Swans", "Zombie Hunters",
         "Inode Ibis", "Grep Geckos", "Cron Crows", "Stack Stars", "Heap Herons", "Mango Mutexes", "Deadlock Breakers",
         "Spin Lizards", "Futex Falcons", "Semaphore Seals", "Scheduler Squad", "Daemon Dolphins", "Root Raccoons",
         "Bash Bandits", "Atomic Otters", "Critical Cats")
CODE_CHARS = "ACDEFHJKLMNPRTUVWXY"   # no 0/O, 1/I, B/8, G/6, S/5, Q, Z/2: easy to read aloud


def is_escape(mod):
    return (getattr(mod, "TOPIC", None) or {}).get("kind") == "escape"


def topics():
    import quests
    return {tid: m for tid, m in quests.catalog().items() if is_escape(m)}


def workspaces():
    """{workspace id: scenario-like object} of every escape topic (practice.exercise looks here last)."""
    out = {}
    for m in topics().values():
        ws = getattr(m, "WORKSPACE", None)
        if ws is not None:
            out[ws.META["id"]] = ws
    return out


def sid(tid, key):
    return "quest-%s-%s" % (tid, key)


def keys(mod):
    """The XP exercises of a topic: each lock, the escape itself, each bonus question."""
    out = [(l["id"], "Lock %d: %s" % (l["n"], l["title"]), int(l["xp"])) for l in mod.LOCKS]
    out.append(("escape", "Escaped", int(mod.ESCAPE_XP)))
    out += [(b["id"], "Bonus %d: %s" % (b["n"], b["title"]), int(mod.BONUS_XP)) for b in mod.BONUS]
    return out


def metas():
    out = {}
    for tid, m in topics().items():
        for key, title, xp in keys(m):
            i = sid(tid, key)
            out[i] = {"id": i, "track": "", "level": "quest", "title": "%s: %s" % (m.TOPIC["title"], title), "xp": xp,
                      "minutes": 30, "learn": "", "topic": tid, "private": True}
    return out


# ── storage ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def path(tid):
    return prac.var() / "escape" / ("%s.json" % tid)


def load(tid):
    d = prac.read_json(path(tid), {})
    d.setdefault("sessions", {})
    d.setdefault("attempts", {})
    return d


def save(tid, d):
    prac.write_json(path(tid), d)


def session(d, skey):
    s = d["sessions"].setdefault(str(skey), {})
    s.setdefault("teams", {})
    s.setdefault("by_user", {})
    return s


def team_of(s, user):
    tid = s["by_user"].get(user)
    return s["teams"].get(tid) if tid else None


# ── teams ────────────────────────────────────────────────────────────────────────────────────────────────────────────

class Refused(Exception):
    pass


def create(d, s, user, now):
    """A new team with this student as its Operator (and a new workspace attempt for them)."""
    if team_of(s, user):
        raise Refused("You are already in a team.")
    used_codes = {t["code"] for t in s["teams"].values()}
    used_names = {t["name"] for t in s["teams"].values()}
    r = random.SystemRandom()
    code = "".join(r.choice(CODE_CHARS) for _ in range(4))
    while code in used_codes:
        code = "".join(r.choice(CODE_CHARS) for _ in range(4))
    free = [n for n in NAMES if n not in used_names]
    name = r.choice(free) if free else "Team %d" % (len(s["teams"]) + 1)
    attempt = int(d["attempts"].get(user, 0)) + 1
    d["attempts"][user] = attempt
    tid = "t%d%s" % (int(now), "".join(r.choice(string.ascii_lowercase) for _ in range(4)))
    t = {"id": tid, "name": name, "code": code, "operator": user, "members": [user], "joined": {user: now}, "created": now,
         "attempt": attempt, "ready": False, "locks": {}, "hints": {}, "wrong": {}, "wait_until": {}, "bonus": {},
         "bonus_wrong": {}, "escaped": None, "last": None, "checks": 0}
    s["teams"][tid] = t
    s["by_user"][user] = tid
    return t


def join(s, user, code, now):
    if team_of(s, user):
        raise Refused("You are already in a team.")
    code = "".join(ch for ch in str(code or "").upper() if ch.isalnum())
    t = next((x for x in s["teams"].values() if x["code"] == code), None)
    if not t:
        raise Refused("No team has the code %s in this session. Check the four letters on your partner's screen." % (code or "''"))
    if len(t["members"]) >= MAX_MEMBERS:
        raise Refused("That team is full (%d students)." % MAX_MEMBERS)
    t["members"].append(user)
    t["joined"][user] = now
    s["by_user"][user] = t["id"]
    return t


def leave(s, user):
    """Before the first lock opens a student may leave (an Operator only when alone: the team ends)."""
    t = team_of(s, user)
    if not t:
        raise Refused("You are not in a team.")
    if t["locks"]:
        raise Refused("Your team has opened a lock: you stay in it until the end of this session.")
    if user == t["operator"] and len(t["members"]) > 1:
        raise Refused("The Operator's folder holds the team's work: the others leave first.")
    t["members"].remove(user)
    t["joined"].pop(user, None)
    s["by_user"].pop(user, None)
    if not t["members"]:
        s["teams"].pop(t["id"], None)


# ── locks ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def current(mod, t):
    """The number of the lock to open now, or 0 once every lock is open (escaped)."""
    for l in mod.LOCKS:
        if str(l["n"]) not in t["locks"]:
            return l["n"]
    return 0


def hint_limit(t):
    return HINTS_SOLO if len(t["members"]) == 1 else HINTS_TEAM


def take_hint(mod, t, n, v):
    """Reveal the team's next hint for lock n; returns the hints shown so far."""
    if n != current(mod, t):
        raise Refused("Hints are for the lock you are on.")
    have = int(t["hints"].get(str(n), 0))
    if have >= hint_limit(t):
        raise Refused("No more hints for this lock." + ("" if len(t["members"]) == 1 else " (A team of one gets a third.)"))
    t["hints"][str(n)] = have + 1
    return mod.hints(v, n)[:have + 1]


def hints_shown(mod, t, n, v):
    return mod.hints(v, n)[:int(t["hints"].get(str(n), 0))]


def wait_left(t, key, now):
    return max(0.0, float(t["wait_until"].get(key, 0)) - now)


def wrong(t, key, now, msg, by):
    w = int(t["wrong"].get(key, 0)) + 1
    t["wrong"][key] = w
    t["wait_until"][key] = now + WAITS[min(len(WAITS), w) - 1]
    t["last"] = {"key": key, "ok": False, "msg": msg, "at": now, "by": by}


def entry(user, meta, hints, late, now, team, checks):
    return {"user": user, "kind": "clear", "sid": meta["id"], "hints": int(hints), "late": bool(late), "fast": False,
            "level": "quest", "base": int(meta["xp"]), "track": "", "ts": now, "attempt": 1, "checks": int(checks),
            "team": team["id"]}


def pay(tid, t, key, hints, late, now):
    """Ledger lines for every member who was in the team before now (call inside prac.locked()). Returns {user: entry}."""
    metas = metas_cache()
    meta = metas.get(sid(tid, key))
    if not meta:
        return {}
    out = {}
    for u in t["members"]:
        if float(t["joined"].get(u, now)) <= now:
            e = entry(u, meta, hints, late, now, t, t.get("checks", 0))
            prac.append_ledger(e)
            out[u] = e
    return out


def metas_cache():
    return metas()


def open_lock(mod, tid, t, n, by, now, late, msg):
    t["locks"][str(n)] = {"at": now, "by": by, "hints": int(t["hints"].get(str(n), 0)), "late": bool(late)}
    t["last"] = {"key": str(n), "ok": True, "msg": msg, "at": now, "by": by}
    pay(tid, t, "lock%d" % n, t["hints"].get(str(n), 0), late, now)
    if current(mod, t) == 0 and not t.get("escaped"):
        t["escaped"] = now
        pay(tid, t, "escape", 0, late, now)


def open_bonus(tid, t, n, by, now, late, msg):
    t["bonus"][str(n)] = {"at": now, "by": by}
    t["last"] = {"key": "b%d" % n, "ok": True, "msg": msg, "at": now, "by": by}
    pay(tid, t, "bonus%d" % n, 0, late, now)


# ── views ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def elapsed(t, now):
    end = t.get("escaped") or now
    return max(0.0, end - float(t["created"]))


def penalty(t):
    return HINT_PENALTY_S * sum(int(x) for x in t["hints"].values())


def board(mod, s, now, names=None):
    """The escape board: every team, most locks first, then the shortest time (hint minutes added). names: {user: name}
    for the instructor's own screen only; the projected board shows team names."""
    rows = []
    for t in s["teams"].values():
        locks = [{"n": l["n"], "at": (t["locks"].get(str(l["n"])) or {}).get("at")} for l in mod.LOCKS]
        row = {"id": t["id"], "name": t["name"], "size": len(t["members"]), "solo": len(t["members"]) == 1,
               "locks": locks, "opened": len(t["locks"]), "escaped": t.get("escaped"), "hints": sum(int(x) for x in t["hints"].values()),
               "wrong": sum(int(x) for x in t["wrong"].values()), "bonus": len(t["bonus"]), "created": t["created"],
               "time": elapsed(t, now) + penalty(t), "current": current(mod, t)}
        if names is not None:
            row["members"] = [{"name": names.get(u, u), "operator": u == t["operator"]} for u in t["members"]]
        rows.append(row)
    rows.sort(key=lambda r: (-r["opened"], r["escaped"] is None, r["time"]))
    firsts = {}
    for l in mod.LOCKS:
        best = None
        for t in s["teams"].values():
            at = (t["locks"].get(str(l["n"])) or {}).get("at")
            if at and (best is None or at < best[0]):
                best = (at, t["name"])
        if best:
            firsts[str(l["n"])] = {"team": best[1], "at": best[0]}
    return {"teams": rows, "firsts": firsts, "now": now}
