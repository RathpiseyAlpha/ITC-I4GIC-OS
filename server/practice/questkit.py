"""Lecture quests: the checker, a Python copy of lectures/visualizations/quest-engine.js.

The quest room (semaphore-quest.html?room=...) sends the student's edit here; the API builds the puzzle again from the
student's own values (private/quests/<topic>.py), checks it with this module and pays XP from the result, so a page
cannot fake a pass. It explores every interleaving (a breadth-first search over states): any correct answer passes, and
a wrong one comes back with the shortest order of steps that breaks it, as process indices the page replays with its
own engine. The semantics must stay exactly those of quest-engine.js; test_quests.py compares the two on every level.
Standard library only.
"""
import json
from collections import deque

SEM = ("wait", "signal")


def empty_edit(stage):
    ed = {"tiles": [[[] for _ in range(len(p["lines"]) + 1)] for p in stage["procs"]],
          "init": {}, "order": [list(range(len(p["lines"]))) for p in stage["procs"]]}
    for s in stage.get("sems") or []:
        ed["init"][s["n"]] = s.get("init")
    for g in stage.get("given") or []:
        ed["tiles"][g["p"]][g["g"]].append({"t": g["t"], "s": g["s"], "locked": True})
    if stage.get("startOrder"):
        ed["order"] = [list(o) for o in stage["startOrder"]]
    return ed


def _ops(stage, ed, p, strip):
    tpl, order, ops = stage["procs"][p], ed["order"][p], []
    for g in range(len(order) + 1):
        for k, tl in enumerate(ed["tiles"][p][g] if g < len(ed["tiles"][p]) else []):
            if not strip:
                ops.append({"t": tl["t"], "s": tl["s"], "o": {"kind": "tile", "g": g, "k": k}})
        if g < len(order):
            line = tpl["lines"][order[g]]
            if not (strip and line["t"] in SEM):
                op = dict(line)
                op["o"] = {"kind": "line", "li": order[g], "g": g}
                ops.append(op)
    return ops


def build(stage, ed, strip=False):
    procs = []
    for p, tpl in enumerate(stage["procs"]):
        ops = _ops(stage, ed, p, strip)
        rep = tpl.get("repeat") or 1
        if rep > 1:
            ops = [dict(op, round=r) for r in range(rep) for op in ops]
        for inst in tpl.get("instances") or [tpl["name"]]:
            procs.append({"name": inst, "tpl": p, "ops": ops, "loop": bool(tpl.get("loop")), "job": inst.lower()})
    where = {}
    for i, pr in enumerate(procs):
        for k, op in enumerate(pr["ops"]):
            if op["t"] == "do" and op.get("id"):
                where[op["id"]] = (i, k)
    return {"procs": procs, "where": where, "stage": stage}


def initial(prog, ed):
    g = prog["stage"].get("goal") or {}
    st = {"pc": [0] * len(prog["procs"]), "sem": {}, "out": "", "cnt": 0, "reg": [0] * len(prog["procs"]),
          "buf": [], "inP": 0, "outP": 0, "hold": ""}
    for s in prog["stage"].get("sems") or []:
        v = ed["init"].get(s["n"])
        st["sem"][s["n"]] = 0 if v is None else v
    if g.get("counter") is not None:
        st["cnt"] = g["counter"]
    if g.get("slots"):
        st["buf"] = [""] * g["slots"]
    return st


def _key(st):
    return (tuple(st["pc"]), tuple(st["sem"].values()), st["out"], st["cnt"], tuple(st["reg"]), tuple(st["buf"]),
            st["inP"], st["outP"], st["hold"])


def _copy(st):
    return {"pc": list(st["pc"]), "sem": dict(st["sem"]), "out": st["out"], "cnt": st["cnt"], "reg": list(st["reg"]),
            "buf": list(st["buf"]), "inP": st["inP"], "outP": st["outP"], "hold": st["hold"]}


def finished(prog, st, i):
    return not prog["procs"][i]["loop"] and st["pc"][i] >= len(prog["procs"][i]["ops"])


def blocked_on(prog, st, i):
    ops = prog["procs"][i]["ops"]
    op = ops[st["pc"][i]] if st["pc"][i] < len(ops) else None
    return op["s"] if op and op["t"] == "wait" and st["sem"][op["s"]] <= 0 else None


def _done(prog, st, sid):
    w = prog["where"].get(sid)
    return st["pc"][w[0]] > w[1] if w else True


def _inside(prog, st, blk):
    a, b = prog["where"].get(blk[0]), prog["where"].get(blk[1])
    if not a or not b:
        return False
    return st["pc"][a[0]] > a[1] and st["pc"][b[0]] <= b[1]


def step(prog, st, i):
    """One step of process i: None when it cannot move, else (new state, violation or None, op)."""
    pr = prog["procs"][i]
    if finished(prog, st, i):
        return None
    op = pr["ops"][st["pc"][i]]
    if op["t"] == "wait" and st["sem"][op["s"]] <= 0:
        return None
    n, g, viol = _copy(st), prog["stage"].get("goal") or {}, None
    n["pc"][i] += 1
    t = op["t"]
    if t == "wait":
        n["sem"][op["s"]] -= 1
    elif t == "signal":
        n["sem"][op["s"]] += 1
    elif t == "goto":
        n["pc"][i] = 0
    elif t == "print":
        n["out"] += op["ch"]
        if g.get("word") is not None and not g["word"].startswith(n["out"]):
            viol = 'printed "%s", which is not the start of "%s"' % (n["out"], g["word"])
    elif t == "do":
        for a, b in g.get("before") or []:
            if op.get("id") == b and not _done(prog, st, a):
                viol = "%s ran before %s finished" % (b, a)
        for x, y in g.get("exclusive") or []:
            if op.get("id") in x and _inside(prog, st, y):
                viol = "%s ran while %s–%s was not finished" % (op["id"], y[0], y[1])
            if op.get("id") in y and _inside(prog, st, x):
                viol = "%s ran while %s–%s was not finished" % (op["id"], x[0], x[1])
    elif t == "ld":
        n["reg"][i] = st["cnt"]
    elif t == "add":
        n["reg"][i] = st["reg"][i] + op["k"]
    elif t == "st":
        n["cnt"] = st["reg"][i]
    elif t == "put":
        if st["buf"][st["inP"]]:
            viol = "%s's page %d overwrote page %s, which was not printed yet (overflow)" % (pr["name"], op["n"], st["buf"][st["inP"]])
        n["buf"][st["inP"]] = pr["job"] + str(op["n"])
        n["inP"] = (st["inP"] + 1) % len(st["buf"])
    elif t == "take":
        pg = st["buf"][st["outP"]]
        if not pg:
            viol = "the printer took a page from an empty slot"
        else:
            n["buf"][st["outP"]] = ""
            n["outP"] = (st["outP"] + 1) % len(st["buf"])
            if not st["hold"]:
                if pg[1] != "1":
                    viol = "the printer started a job with %s instead of a first page" % pg
                n["hold"] = pg
            else:
                if pg[0] != st["hold"][0] or pg[1] != "2":
                    viol = "the pages of two jobs were mixed: %s then %s" % (st["hold"], pg)
                n["hold"] = st["hold"] + pg
    elif t == "ship":
        if len(st["hold"]) != 4:
            viol = "the printer printed a job without both pages"
        n["hold"] = ""
    return n, viol, op


def terminal_problem(prog, st):
    g = prog["stage"].get("goal") or {}
    left = [i for i in range(len(prog["procs"])) if not finished(prog, st, i)]
    if g.get("word") is not None:
        if st["out"] == g["word"]:
            return None
        return {"kind": "stuck", "msg": 'everyone is asleep after printing "%s"%s, not "%s"' % (st["out"], "" if st["out"] else " (nothing)", g["word"])}
    non_loop = [i for i in left if not prog["procs"][i]["loop"]]
    if non_loop:
        who = ", ".join("%s in wait(%s)" % (prog["procs"][i]["name"], blocked_on(prog, st, i)) for i in non_loop)
        return {"kind": "deadlock", "msg": "deadlock: " + who + (", all asleep for ever" if len(non_loop) > 1 else ", asleep for ever")}
    f = g.get("final")
    if f:
        if f.get("eq") is not None and st["cnt"] != f["eq"]:
            return {"kind": "value", "msg": "the counter ended at %d, not %d" % (st["cnt"], f["eq"])}
        if f.get("ne") is not None and st["cnt"] == f["ne"]:
            return {"kind": "value", "msg": "the counter ended at %d" % st["cnt"]}
    return None


def explore(prog, ed, cap=400000):
    s0 = initial(prog, ed)
    seen, states, par, mv = {_key(s0): 0}, [s0], [-1], [None]
    q = 0
    while q < len(states):
        st, moved = states[q], False
        for i in range(len(prog["procs"])):
            r = step(prog, st, i)
            if not r:
                continue
            moved = True
            ns, viol, _op = r
            if viol:
                return {"fail": {"kind": "violation", "msg": viol}, "trace": _trace(par, mv, q) + [i]}
            k = _key(ns)
            if k not in seen:
                seen[k] = len(states)
                states.append(ns)
                par.append(q)
                mv.append(i)
                if len(states) > cap:
                    return {"fail": {"kind": "big", "msg": "too many states to check"}, "trace": []}
        if not moved:
            t = terminal_problem(prog, st)
            if t:
                return {"fail": t, "trace": _trace(par, mv, q)}
        q += 1
    return {"fail": None, "states": len(states)}


def _trace(par, mv, q):
    out = []
    while par[q] != -1:
        out.append(mv[q])
        q = par[q]
    return out[::-1]


def runs(prog, ed, cap=60000):
    """Every complete run, as the order of the visible steps. Small programs only."""
    out, count = set(), [0]

    def vis(op):
        return op["t"] in ("do", "ld", "add", "st")

    def dfs(st, path):
        if count[0] > cap:
            return
        moved = False
        for i in range(len(prog["procs"])):
            r = step(prog, st, i)
            if not r:
                continue
            moved = True
            ns, viol, op = r
            if viol:
                continue
            dfs(ns, path + [prog["procs"][i]["name"] + ":" + (op.get("id") or op["t"])] if vis(op) else path)
        if not moved and not terminal_problem(prog, st):
            out.add(" ".join(path))
            count[0] += 1

    dfs(initial(prog, ed), [])
    return out


def tile_count(ed):
    return sum(1 for t in ed["tiles"] for g in t for x in g if not x.get("locked"))


def check(stage, ed):
    for s in stage.get("sems") or []:
        if ed["init"].get(s["n"]) is None and _used(ed, s["n"], stage):
            return {"ok": False, "kind": "invalid", "msg": "give %s a starting value" % s["n"]}
    prog = build(stage, ed)
    r = explore(prog, ed)
    if r["fail"]:
        return {"ok": False, "kind": r["fail"]["kind"], "msg": r["fail"]["msg"], "trace": r["trace"]}
    if (stage.get("goal") or {}).get("allowAll"):
        good, mine = runs(build(stage, ed, True), ed), runs(prog, ed)
        missing = sorted(x for x in good if x not in mine)
        if missing:
            return {"ok": False, "kind": "strict", "msg": "too strict: this correct order can no longer happen", "order": missing[0]}
    return {"ok": True, "states": r["states"], "tiles": tile_count(ed)}


def _used(ed, s, stage):
    return any(x["s"] == s for t in ed["tiles"] for g in t for x in g) or \
        any(line["t"] in SEM and line.get("s") == s for p in stage["procs"] for line in p["lines"])


def race_value(start, adds, order):
    cnt, reg = start, {}
    for x in order:
        p = x[0]
        if x[1] == "1":
            reg[p] = cnt + adds[p]
        else:
            cnt = reg[p]
    return cnt


# ── what a page sends: validate it against the stage before checking ─────────────────────────────

MAX_TILES = 40


def edit_from(stage, sent):
    """The student's edit, rebuilt on the stage's own given tiles and fixed values. Raises ValueError on anything a page
    could not have produced: unknown semaphores, a given tile missing or moved, values out of range, a bad order."""
    if not isinstance(sent, dict):
        raise ValueError("no edit")
    ed = empty_edit(stage)
    palette = set(stage.get("palette") or [])
    tiles = sent.get("tiles")
    if not isinstance(tiles, list) or len(tiles) != len(stage["procs"]):
        raise ValueError("tiles")
    total = 0
    for p, tpl in enumerate(stage["procs"]):
        gaps = tiles[p]
        if not isinstance(gaps, list) or len(gaps) != len(tpl["lines"]) + 1:
            raise ValueError("gaps")
        for g, lst in enumerate(gaps):
            if not isinstance(lst, list):
                raise ValueError("gap")
            given = list(ed["tiles"][p][g])
            out, gi = [], 0
            for x in lst:
                if not isinstance(x, dict) or x.get("t") not in SEM or not isinstance(x.get("s"), str):
                    raise ValueError("tile")
                if x.get("locked"):
                    if gi >= len(given) or given[gi]["t"] != x["t"] or given[gi]["s"] != x["s"]:
                        raise ValueError("a given tile was changed")
                    out.append(given[gi])
                    gi += 1
                else:
                    if x["s"] not in palette:
                        raise ValueError("unknown semaphore")
                    out.append({"t": x["t"], "s": x["s"]})
                    total += 1
            if gi != len(given):
                raise ValueError("a given tile is missing")
            ed["tiles"][p][g] = out
    if total > MAX_TILES:
        raise ValueError("too many tiles")
    init = sent.get("init") if isinstance(sent.get("init"), dict) else {}
    for s in stage.get("sems") or []:
        if s.get("init") is not None:
            continue
        v = init.get(s["n"])
        if v is None:
            ed["init"][s["n"]] = None
        elif isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 5:
            ed["init"][s["n"]] = v
        else:
            raise ValueError("starting value")
    if stage.get("reorder"):
        order = sent.get("order")
        if not isinstance(order, list) or len(order) != len(stage["procs"]):
            raise ValueError("order")
        for p, tpl in enumerate(stage["procs"]):
            o = order[p]
            n = len(tpl["lines"])
            if not isinstance(o, list) or sorted(o) != list(range(n)) or not all(isinstance(i, int) for i in o):
                raise ValueError("order")
            wc = sum(1 for line in tpl["lines"] if line["t"] == "wait")
            start = ed["order"][p]
            if o[wc:] != start[wc:] or sorted(o[:wc]) != sorted(start[:wc]):
                raise ValueError("only the waits may move, among themselves")
            ed["order"][p] = list(o)
    return ed


if __name__ == "__main__":   # used by the tests: python3 questkit.py < cases.json  (one verdict per case)
    import sys
    cases = json.load(sys.stdin)
    print(json.dumps([check(c["stage"], c["ed"]) for c in cases]))
