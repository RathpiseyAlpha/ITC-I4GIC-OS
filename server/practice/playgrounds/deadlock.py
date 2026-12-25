"""Deadlock Control Room (Topic 9): nine small missions on resource graphs, prevention, the banker's algorithm and detection.

A room without a terminal: every mission is answered on the page (numbers, choices, an order, a table, cells to tick), so
there is no WORKSPACE and no folder. An answer is a flat list of strings, one for each field of the mission, in the order
in which the page draws them.

This file is public and holds no secret: it makes the numbers and says how an answer is judged. The texts, the hints and
the drawings are in lectures/visualizations/deadlock-missions.js; its checks do the same as check_answer() here, for the
practice version of the page, whose numbers are samples made by tools/make_room_samples.py. test_deadlock_room.py solves
every mission in another way for 200 made-up students and compares the two checks.

Not used here on purpose, because students get marks for them: the graphs and tables of Class Activity 7, its semaphore
programs, and the three workers of Lab 9. The totals of the lecture's examples are left out too (BANNED).
"""
import kit

TOPIC = {"id": "deadlock", "kind": "playground", "title": "Deadlock Control Room", "lecture": "Topic 9",
         "page": "lectures/visualizations/deadlock-playground.html"}
LEVELS = []   # no puzzles of the lecture-quest kind: the missions below are the room

MISSIONS = [
    {"id": "read", "n": 1, "title": "Read the program", "xp": 10, "kind": "answer"},
    {"id": "cycle", "n": 2, "title": "Stuck or not?", "xp": 10, "kind": "answer"},
    {"id": "pool", "n": 3, "title": "The smallest pool", "xp": 10, "kind": "answer"},
    {"id": "order", "n": 4, "title": "Break the ring", "xp": 10, "kind": "answer"},
    {"id": "need", "n": 5, "title": "Still to come", "xp": 10, "kind": "answer"},
    {"id": "safe", "n": 6, "title": "Who can finish?", "xp": 10, "kind": "answer"},
    {"id": "ask", "n": 7, "title": "Grant or wait?", "xp": 10, "kind": "answer"},
    {"id": "stuck", "n": 8, "title": "Who is stuck?", "xp": 10, "kind": "answer"},
    {"id": "night", "n": 9, "title": "The night shift", "xp": 20, "kind": "answer"},
]

BANNED = {(10, 5, 7), (9, 6, 8), (6, 3, 5), (10, 8)}   # Class Activity 7, the lesson and its slides, the pair exercises
DEVICES = ("printer", "scanner", "camera", "speaker", "display", "modem", "disk", "tape")
LOCKS = ("stock", "till", "orders", "users", "mail", "photos", "prices", "log", "coupons", "wallet")
TRIES = 20000


# ── the arithmetic ───────────────────────────────────────────────────────────────────────────────────────────────────

def add(a, b):
    return [x + y for x, y in zip(a, b)]


def sub(a, b):
    return [x - y for x, y in zip(a, b)]


def fits(a, b):
    return all(x <= y for x, y in zip(a, b))


def left_over(work, want, alloc):
    """The rows that can never finish: again and again, a row whose want fits in work ends and gives back its alloc."""
    left = list(range(len(alloc)))
    while True:
        i = next((j for j in left if fits(want[j], work)), None)
        if i is None:
            return left
        work = add(work, alloc[i])
        left.remove(i)


def orders(work, want, alloc, left=None):
    """How many safe orders there are."""
    left = list(range(len(alloc))) if left is None else left
    if not left:
        return 1
    return sum(orders(add(work, alloc[i]), want, alloc, [j for j in left if j != i]) for i in left if fits(want[i], work))


def decide(avail, alloc, need, t, r):
    """What the banker says to a request that is within the thread's Need: "grant", "free" (not enough is free) or "unsafe"."""
    if not fits(r, avail):
        return "free"
    return "unsafe" if left_over(*after(avail, alloc, need, t, r)) else "grant"


def after(avail, alloc, need, t, r):
    """(Available, Need, Allocation) once thread t has got r."""
    return sub(avail, r), [sub(x, r) if i == t else x for i, x in enumerate(need)], [add(x, r) if i == t else x for i, x in enumerate(alloc)]


def totals(avail, alloc):
    for row in alloc:
        avail = add(avail, row)
    return avail


def until(make):
    for _ in range(TRIES):
        v = make()
        if v is not None:
            return v
    raise RuntimeError("no values found")   # test_deadlock_room.py measures how far the room stays from this


# ── the values ───────────────────────────────────────────────────────────────────────────────────────────────────────

def values(pick):
    make = {"read": _read, "cycle": _cycle, "pool": _pool, "order": _order, "need": _need, "safe": _safe, "ask": _ask, "stuck": _stuck, "night": _night}
    return {m["id"]: make[m["id"]](kit.rng(pick, m["id"])) for m in MISSIONS}


def _read(rng):
    """Three programs, stopped at one moment: each thread's lines and how many of them it has finished."""
    def one():
        locks = rng.sample(DEVICES, 3)
        threads = []
        for i in range(3):
            x, y, z = rng.sample(locks, 3)
            threads.append({"name": "T%d" % i, "at": 0, "lines": rng.choice((
                ["lock " + x, "lock " + y, "work", "unlock " + y, "unlock " + x],
                ["lock " + x, "work", "unlock " + x, "lock " + y, "work", "unlock " + y],
                ["lock " + x, "lock " + y, "work", "unlock " + y, "lock " + z, "work"]))})
        for _step in range(rng.randrange(6, 12)):
            able = [t for t in threads if t["at"] < len(t["lines"]) - 1 and not _waits(threads, t)]
            if not able:
                break
            rng.choice(able)["at"] += 1
        arrows = arrows_of(locks, threads)
        n = [arrows.count(k) for k in ("holds", "asks")]
        # nobody stands before a free lock, or has not started; one lock was already given back (it has no arrow)
        if any(t["at"] == 0 or (_next_lock(t) and not _waits(threads, t)) for t in threads) or not 1 <= n[1] <= 2 or sum(n) < 4:
            return None
        if not any(l.startswith("unlock") for t in threads for l in t["lines"][:t["at"]]):
            return None
        return {"locks": sorted(locks), "threads": threads}
    return until(one)


def held(t):
    out = []
    for line in t["lines"][:t["at"]]:
        what, _, name = line.partition(" ")
        if what == "lock":
            out.append(name)
        elif what == "unlock":
            out.remove(name)
    return out


def _next_lock(t):
    line = t["lines"][t["at"]]
    return line[5:] if line.startswith("lock ") else ""


def _waits(threads, t):
    x = _next_lock(t)
    return bool(x) and any(x in held(u) for u in threads if u is not t)


def arrows_of(locks, threads):
    """For every thread and lock, row by row: "holds" (lock → thread), "asks" (thread → lock) or "none"."""
    return ["holds" if x in held(t) else "asks" if _next_lock(t) == x else "none" for t in threads for x in locks]


def _graph(rng):
    """Four threads, three resources with one or two instances. A request that could be granted at once is not drawn."""
    inst = [rng.choice((1, 1, 2)) for _ in range(3)]
    alloc = [[0] * 3 for _ in range(4)]
    for r in range(3):
        for t in rng.sample(range(4), inst[r]):
            alloc[t][r] = 1
    req = [[0] * 3 for _ in range(4)]
    for t in range(4):
        other = [r for r in range(3) if not alloc[t][r]]
        if other and rng.random() < 0.75:
            req[t][rng.choice(other)] = 1
    if any(not sum(alloc[t]) + sum(req[t]) for t in range(4)) or any(not any(row[r] for row in req) for r in range(3)):
        return None
    return {"inst": inst, "alloc": alloc, "req": req}


def ring_of(g):
    """The resources on a ring of arrows, or None."""
    step = lambda t: next((r for r in range(3) if g["req"][t][r]), None)

    def walk(t, seen, res):
        r = step(t)
        if r is None:
            return None
        for u in range(4):
            if g["alloc"][u][r]:
                if u in seen:
                    return (res + [r])[seen.index(u):]
                found = walk(u, seen + [u], res + [r])
                if found:
                    return found
        return None
    return next((x for x in (walk(t, [t], []) for t in range(4)) if x), None)


def deadlocked(g):
    left = left_over([0, 0, 0], g["req"], g["alloc"])       # every instance is held
    return any(sum(g["alloc"][t]) for t in left)


def _cycle(rng):
    kinds = ["false", "true2"] + rng.sample(["false", "true2", "true1", "none"], 2)
    out, seen = [], set()
    rng.shuffle(kinds)
    for kind in kinds:
        def one():
            g = _graph(rng)
            if not g or str(g) in seen:
                return None
            ring, dead = ring_of(g), deadlocked(g)
            is_kind = {"none": not ring and sum(map(sum, g["req"])) > 1, "false": ring and not dead, "true1": dead and max(g["inst"]) == 1,
                       "true2": dead and ring and max(g["inst"][r] for r in ring) == 2}[kind]
            return g if is_kind else None
        g = until(one)
        seen.add(str(g))
        out.append(g)
    return out


def _pool(rng):
    def one():
        a, b = (rng.randrange(3, 7), rng.randrange(2, 6)), (rng.randrange(3, 9), rng.randrange(2, 4))
        needs = [rng.randrange(2, 7) for _ in range(rng.choice((3, 4)))]
        ok = len({a[0], a[1], b[0], b[1]}) > 2 and a != (3, 2) and b != (3, 2) and len(set(needs)) == len(needs) and smallest([a[1]] * a[0]) != smallest([b[1]] * b[0])
        return [[a[1]] * a[0], [b[1]] * b[0], needs] if ok else None
    return until(one)


def smallest(needs):
    """Everybody holds one less than it needs, and one more unit is left: somebody can always finish."""
    return sum(k - 1 for k in needs) + 1


def _order(rng):
    """Two library programs that nobody may change (a then b, b then c) and one of ours, which closes the ring."""
    def one():
        a, b, c, d = rng.sample(LOCKS, 4)
        v = {"locks": sorted((a, b, c, d)), "fixed": [["backup", [a, b]], ["report", [b, c]]], "mine": ["shop", rng.choice(([c, d, a], [d, c, a], [c, a, d]))]}
        rng.shuffle(v["fixed"])
        first = {x: i for i, x in enumerate(v["locks"])}
        return None if first[a] < first[b] < first[c] else v    # from A to Z looks tidy, and is wrong here
    return until(one)


def _bank(rng, threads, types, most=3, free=3, need=5):
    """A random state: (Available, Allocation, Need). No thread is without anything, and none is ready with Need 0."""
    alloc = [[rng.randrange(0, most + 1) for _ in range(types)] for _ in range(threads)]
    want = [[rng.randrange(0, need + 1) for _ in range(types)] for _ in range(threads)]
    avail = [rng.randrange(0, free + 1) for _ in range(types)]
    if not all(map(sum, alloc)) or not all(map(sum, want)) or tuple(totals(avail, alloc)) in BANNED or max(totals(avail, alloc)) > 14:
        return None
    if any(not fits(w, sub(totals(avail, alloc), a)) for a, w in zip(alloc, want)):   # Max may not be more than there is
        return None
    return avail, alloc, want


def _need(rng):
    def one():
        s = _bank(rng, 4, 3)
        if not s or orders(s[0], s[2], s[1]) == 0:
            return None
        avail, alloc, need = s
        if any(alloc[i] == need[i] for i in range(4)) or not sum(avail):     # Need must not look like Allocation
            return None
        return {"total": totals(avail, alloc), "alloc": alloc, "max": [add(a, n) for a, n in zip(alloc, need)]}
    return until(one)


def _safe(rng):
    def one():
        s = _bank(rng, 4, 3)
        if not s:
            return None
        avail, alloc, need = s
        now = [i for i in range(4) if fits(need[i], avail)]
        near = [i for i in range(4) if i not in now and sum(x <= y for x, y in zip(need[i], avail)) == 2]   # two columns fit, one does not
        if not 1 <= len(now) <= 2 or not near or now == [0] or not 1 <= orders(avail, need, alloc) <= 3:
            return None
        return {"avail": avail, "alloc": alloc, "need": need}
    return until(one)


def _requests(need, avail, over):
    """Every request of one thread that asks for one to four units, within its Need; none finishes the thread."""
    cells = [range(0, min(n, a + over, 3) + 1) for n, a in zip(need, avail)]
    out = [[]]
    for c in cells:
        out = [x + [y] for x in out for y in c]
    return [r for r in out if 1 <= sum(r) <= 4 and r != need]


def _ask(rng):
    def one():
        s = _bank(rng, 4, 3)
        if not s or not s[0][0] + s[0][1] + s[0][2] >= 3 or left_over(s[0], s[2], s[1]):
            return None
        avail, alloc, need = s
        kinds, used, out = ["unsafe", "grant", rng.choice(("free", "free", "grant", "unsafe"))], set(), []
        for kind in kinds:
            able = [(t, r) for t in range(4) if t not in used for r in _requests(need[t], avail, 1) if decide(avail, alloc, need, t, r) == kind]
            if not able:
                return None
            t, r = rng.choice(able)
            used.add(t)
            out.append([t, r])
        rng.shuffle(out)
        return {"avail": avail, "alloc": alloc, "need": need, "asks": out}
    return until(one)


def _stuck(rng):
    def one():
        s = _bank(rng, 5, 2, most=3, free=1, need=5)
        if not s:
            return None
        avail, alloc, need = s
        req = [[rng.randrange(0, n + 1) for n in row] for row in need]
        left = left_over(avail, req, alloc)
        ready = [i for i in range(5) if fits(req[i], avail)]
        # two or three are stuck; somebody finishes only after another one; and by Need even more would look stuck
        if not 2 <= len(left) <= 3 or len(left) + len(ready) == 5 or not 1 <= len(ready) <= 2 or len(left_over(avail, need, alloc)) <= len(left):
            return None
        return {"avail": avail, "alloc": alloc, "req": req, "need": need}
    return until(one)


def _night(rng):
    def one():
        s = _bank(rng, 5, 3)
        if not s or sum(s[0]) < 5 or left_over(s[0], s[2], s[1]):
            return None
        start, (avail, alloc, need) = s, s
        asks, said, changed, waiting = [], [], 0, set()
        for i in range(6):
            t = rng.choice([x for x in range(5) if x not in waiting])
            able = _requests(need[t], avail, 1)
            if not able:
                return None
            r = rng.choice(able)
            word = decide(avail, alloc, need, t, r)
            changed += word != decide(start[0], start[1], start[2], t, r)     # wrong for those who forget to update the table
            asks.append([t, r])
            said.append(word)
            if word == "grant":
                avail, need, alloc = after(avail, alloc, need, t, r)
            else:
                waiting.add(t)      # it asks for nothing more
        if not 3 <= said.count("grant") <= 4 or not said.count("unsafe") or not said.count("free") or not changed or said[0] != "grant":
            return None
        return {"total": totals(start[0], start[1]), "alloc": start[1], "max": [add(a, n) for a, n in zip(start[1], start[2])], "asks": asks}
    return until(one)


def night(v):
    """The six right decisions and what is free at the end."""
    alloc, need = v["alloc"], [sub(m, a) for m, a in zip(v["max"], v["alloc"])]
    avail, said = v["total"], []
    for row in alloc:
        avail = sub(avail, row)
    for t, r in v["asks"]:
        said.append(decide(avail, alloc, need, t, r))
        if said[-1] == "grant":
            avail, need, alloc = after(avail, alloc, need, t, r)
    return said, avail


def public(v):
    """What the page may know: the problems, no answer."""
    return v


# ── the checks ───────────────────────────────────────────────────────────────────────────────────────────────────────

def names(rows):
    return ["T%d" % i for i in range(len(rows))]


def _shape(answer, n, allowed=None, say="Answer everything first."):
    if not isinstance(answer, list) or len(answer) != n or any(not isinstance(a, str) or len(a) > 20 for a in answer):
        raise ValueError(say)
    out = [a.strip() for a in answer]
    if allowed is None:
        if any(not a.isascii() or not a.isdigit() or len(a) > 4 for a in out):
            raise ValueError("Write a whole number in every box.")
        return [int(a) for a in out]
    if any(a not in allowed for a in out):
        raise ValueError(say)
    return out


def _bad(n, of):
    return "%d of %d %s not right." % (n, of, "is" if n == 1 else "are")


def check_answer(mid, v, answer):
    """(ok, message, [right or wrong for each field] or None). ValueError when the answer has the wrong shape.
    The fields are marked one by one only where they are numbers: marks on a yes or no would give the answer away."""
    v = v.get(mid)
    if mid == "read":
        a, want = _shape(answer, 9, ("holds", "asks", "none")), arrows_of(v["locks"], v["threads"])
        turned = sum(x != y and "none" not in (x, y) for x, y in zip(a, want))
        more, less = sum(y == "none" != x for x, y in zip(a, want)), sum(x == "none" != y for x, y in zip(a, want))
        parts = [t for n, t in ((turned, "%d the wrong way round" % turned), (more, "%d too many" % more), (less, "%d missing" % less)) if n]
        return not parts, "The graph shows exactly this moment." if not parts else "Not yet. Arrows: %s." % ", ".join(parts), None
    if mid == "cycle":
        a = _shape(answer, 4, ("yes", "no"))
        bad = sum((x == "yes") != deadlocked(g) for x, g in zip(a, v))
        return not bad, "All four are right." if not bad else _bad(bad, 4) + " Look for one thread that can still finish, and give back what it holds.", None
    if mid == "pool":
        marks = [x == smallest(needs) for x, needs in zip(_shape(answer, 3), v)]
        bad = marks.count(False)
        return not bad, "All three pools are as small as they can be." if not bad else _bad(bad, 3) + " Think of the worst moment: how many units can be out while nobody can finish?", marks
    if mid == "order":
        a = _shape(answer, 7, v["locks"], "Put all four locks in an order, and the three locks of your program too.")
        rule, mine = a[:4], a[4:]
        if sorted(rule) != sorted(v["locks"]) or sorted(mine) != sorted(v["mine"][1]):
            raise ValueError("Use every lock once.")
        for name, locks in v["fixed"]:
            if rule.index(locks[0]) > rule.index(locks[1]):
                return False, "Your order puts %s before %s, but %s locks %s first, and you may not change it." % (locks[1], locks[0], name, locks[0]), None
        for x, y in zip(mine, mine[1:]):
            if rule.index(x) > rule.index(y):
                return False, "Your order is good, but your program does not follow it: it locks %s before %s." % (x, y), None
        return True, "Every program now follows one order, so no ring can close.", None
    if mid == "need":
        avail = v["total"]
        for row in v["alloc"]:
            avail = sub(avail, row)
        want = avail + [x for m, a in zip(v["max"][1:], v["alloc"][1:]) for x in sub(m, a)]
        marks = [x == y for x, y in zip(_shape(answer, 12), want)]
        bad = marks.count(False)
        return not bad, "Need and Available are right." if not bad else _bad(bad, 12) + " Need is Max minus Allocation. Available is the total minus everything that is given out.", marks
    if mid == "safe":
        a = _shape(answer, 4, names(v["alloc"]), "Put all four threads in an order.")
        if len(set(a)) != 4:
            raise ValueError("Use every thread once.")
        work = v["avail"]
        for n, t in enumerate(a):
            i = int(t[1:])
            if not fits(v["need"][i], work):
                return False, "Stop at place %d: %s needs %s, but Work is only %s." % (n + 1, t, _row(v["need"][i]), _row(work)), None
            work = add(work, v["alloc"][i])
        return True, "This order is safe: everybody can finish.", None
    if mid == "ask":
        a = _shape(answer, 3, ("grant", "free", "unsafe"))
        bad = sum(x != decide(v["avail"], v["alloc"], v["need"], t, r) for x, (t, r) in zip(a, v["asks"]))
        return not bad, "You decide like the banker." if not bad else _bad(bad, 3) + " Is it free? Then pretend to give it, and look for a safe order.", None
    if mid == "stuck":
        a = _shape(answer, 5, ("yes", "no"))
        left = left_over(v["avail"], v["req"], v["alloc"])
        extra, less = [i for i in range(5) if a[i] == "yes" and i not in left], [i for i in left if a[i] == "no"]
        if extra:
            return False, "At least one thread that you marked can still finish. Look at what it asks for now, not at what it may ask for later.", None
        return not less, "Exactly these threads are in the deadlock." if not less else "At least one more thread can never finish.", None
    if mid == "night":
        a, last = _shape(answer[:6] if isinstance(answer, list) else answer, 6, ("grant", "free", "unsafe")), _shape(answer[6:], 3)
        said, avail = night(v)
        bad = sum(x != y for x, y in zip(a, said))
        if bad:
            return False, _bad(bad, 6) + " Every request that you grant changes the table for the next one.", None
        return last == avail, "A quiet night: nobody got stuck." if last == avail else "All six decisions are right. What is free at the end is not: only granted requests take units away.", None
    raise ValueError("Unknown mission.")


def _row(r):
    return "(%s)" % ", ".join(map(str, r))
