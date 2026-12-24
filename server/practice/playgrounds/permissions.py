"""Permission Playground (Lab 6): nine small missions about users, groups and rwx, in the student's own folder.

Students have no sudo on the course server, so every mission uses only what an ordinary account may do: change the
modes of its own files, make and delete files, and read what the system shows to everyone. The reasoning about other
people (owner, group, others) is mission 6, a table on the page.

This file is public and holds no secret: it says what the missions put in the folder and how they are judged. The texts
and the hints of the missions are in lectures/visualizations/permission-missions.js, which the page also uses for its
practice version (a small Linux in the browser). tools/test_permissions.cjs checks that the two agree.
"""
import kit

TOPIC = {"id": "permissions", "kind": "playground", "title": "Permission Playground", "lecture": "Week 12 · Lab 6",
         "page": "lectures/visualizations/permission-playground.html"}
LEVELS = []   # no puzzles of the lecture-quest kind: the missions below are the room

# kind: "terminal" is checked in the student's folder by the runner, "answer" is typed on the page
MISSIONS = [
    {"id": "read", "n": 1, "title": "Read the badge", "xp": 10, "kind": "answer"},
    {"id": "numbers", "n": 2, "title": "Set it with numbers", "xp": 10, "kind": "terminal"},
    {"id": "run", "n": 3, "title": "Make it run", "xp": 10, "kind": "terminal"},
    {"id": "owner", "n": 4, "title": "Locked out of your own file", "xp": 10, "kind": "terminal"},
    {"id": "doors", "n": 5, "title": "Two strange doors", "xp": 10, "kind": "terminal"},
    {"id": "kernel", "n": 6, "title": "Be the kernel", "xp": 10, "kind": "answer"},
    {"id": "delete", "n": 7, "title": "Who may delete?", "xp": 10, "kind": "terminal"},
    {"id": "umask", "n": 8, "title": "Born private", "xp": 10, "kind": "terminal"},
    {"id": "audit", "n": 9, "title": "The night audit", "xp": 20, "kind": "terminal"},
]
FOLDER = "~/practice/play-permissions"


# ── the personal values ──────────────────────────────────────────────────────────────────────────────────────────────

def values(pick):
    w = kit.distinct(pick, "word", kit.WORDS, 9)
    plain = kit.distinct(pick, "plain", (0o640, 0o644, 0o660, 0o664, 0o604, 0o440), 2)
    tool = (0o755, 0o750, 0o700, 0o711, 0o754)[pick("tool", 5)]
    goal = kit.distinct(pick, "goal", (0o640, 0o644, 0o660, 0o664, 0o440), 2)
    return {
        "read": [["letter.txt", plain[0]], ["timetable.txt", plain[1]], ["tool.sh", tool]],
        "numbers": [["diary.txt", 0o600], ["notice.txt", goal[0]], ["scores.txt", goal[1]]],
        "run": w[0],
        "owner": w[1],
        "doors": {"window": [w[2], w[3]], "tunnel": [w[4], w[5]]},     # [file name, the word inside]
        "kernel": kernel(kit.rng(pick, "kernel")),
        "delete": {"old": w[6], "keep": w[7]},
        "umask": (0o077, 0o027)[pick("umask", 2)],
        "audit": audit(kit.rng(pick, "audit")),
    }


def may(k, who, act, what):
    """The kernel's answer for one request. who: "u" the owner, "g" a member of the group, "o" anybody else.
    Every folder on the way needs x; then one triad of the thing itself decides. Deleting asks the folder instead."""
    bits = lambda name: k[name] >> {"u": 6, "g": 3, "o": 0}[who] & 7
    way = ["class", "vault"] if what == "key" else ["class"]
    if any(not bits(d) & 1 for d in way):
        return False
    if act == "delete":
        return bool(bits(way[-1]) & 2)
    return bool(bits(what) & {"read": 4, "list": 4, "write": 2, "run": 1}[act])


KERNEL_ASK = (("read", "plan"), ("write", "plan"), ("read", "quiz"), ("write", "quiz"), ("run", "start"), ("read", "key"),
              ("write", "key"), ("delete", "key"), ("delete", "plan"), ("list", "vault"))


def kernel(r):
    """One small tree and six requests: two to four of them allowed, and always the three classic traps (the first
    matching triad decides, a closed folder on the way, and deleting)."""
    while True:
        k = {"class": r.choice((0o755, 0o775)), "plan": r.choice((0o640, 0o644, 0o664)), "quiz": r.choice((0o604, 0o606)),
             "start": r.choice((0o755, 0o750, 0o744)), "vault": r.choice((0o750, 0o770, 0o710)), "key": r.choice((0o644, 0o444, 0o666))}
        ask = [("g", "read", "quiz"), ("o", "read", "key"), (r.choice("ug"), "delete", "key")]
        rest = [(who, act, what) for who in "ugo" for act, what in KERNEL_ASK if (who, act, what) not in ask]
        r.shuffle(rest)
        for q in rest:
            if len(ask) < 6 and all(q[1:] != a[1:] for a in ask[3:]):
                ask.append(q)
        r.shuffle(ask)
        if 2 <= sum(may(k, *q) for q in ask) <= 4:
            return dict(k, ask=[list(q) for q in ask])


def audit(r):
    """A small web project: [path, mode it should have, True when others can write to it now]."""
    names = list(kit.WORDS)
    r.shuffle(names)
    files, place = [], (("docs", "txt", 6), ("web", "html", 5), ("web/img", "png", 5), ("data", "csv", 4), ("tools", "sh", 3))
    for folder, ext, n in place:
        for _ in range(n):
            files.append(["%s/%s.%s" % (folder, names.pop(), ext), 0o755 if ext == "sh" else r.choice((0o644, 0o640, 0o664, 0o600)), False])
    for folder in r.sample(("docs", "web", "data", "tools"), 2) + ["web/img"]:
        r.choice([f for f in files if f[0].rsplit("/", 1)[0] == folder])[2] = True
    open_dir = r.choice(("docs", "data"))
    dirs = [[d, 0o755, d == open_dir] for d in ("data", "docs", "tools", "web", "web/img")]
    return {"files": files, "dirs": dirs}


def public(v):
    """What the page may show: no word that a mission hides, no mode that a mission asks for."""
    return {"read": [f for f, _m in v["read"]], "numbers": v["numbers"], "doors": {k: d[0] for k, d in v["doors"].items()},
            "kernel": v["kernel"], "delete": v["delete"], "umask": v["umask"],
            "audit": {"files": sum(1 for f in v["audit"]["files"] if f[2]), "dirs": sum(1 for d in v["audit"]["dirs"] if d[2])}}


# ── the folder ───────────────────────────────────────────────────────────────────────────────────────────────────────

START = """Permission Playground

Each mission has its own folder here: 1-read, 2-numbers, 3-run ...
Mission 6 has no folder: it is on the page.

Everything in here is yours, so chmod works without sudo.
Broke something? Press "Reset the folder" on the page.
"""
HELLO = """#!/bin/bash
echo "Hello! I am a program now."
echo "%s" > "$(dirname "$0")/ran.txt"
"""


def fixture(v):
    f = {"START.txt": {"t": START, "m": 0o644}}
    for name, m in v["read"]:
        f["1-read/" + name] = {"t": "#!/bin/bash\necho tool\n" if name.endswith(".sh") else "Read my badge with ls -l.\n", "m": m}
    for i, (name, _m) in enumerate(v["numbers"]):
        f["2-numbers/" + name] = {"t": "%s\n" % name.split(".")[0], "m": 0o666 if i == 0 else 0o600}
    f["3-run/hello.sh"] = {"t": HELLO % v["run"], "m": 0o644}
    f["4-owner/locked.txt"] = {"t": v["owner"] + "\n", "m": 0o044}
    for door in ("window", "tunnel"):
        name, word = v["doors"][door]
        f["5-doors/%s/%s.txt" % (door, name)] = {"t": word + "\n", "m": 0o644}
    f["7-delete/shelf/%s.txt" % v["delete"]["old"]] = {"t": "old and useless\n", "m": 0o444}
    f["7-delete/shelf/%s.txt" % v["delete"]["keep"]] = {"t": "still needed\n", "m": 0o444}
    for path, m, bad in v["audit"]["files"]:
        f["9-audit/" + path] = {"t": "%s\n" % path.rsplit("/", 1)[1], "m": m | (0o002 if bad else 0)}
    modes = {"5-doors/window": 0o444, "5-doors/tunnel": 0o111, "7-delete/shelf": 0o555}
    for path, m, bad in v["audit"]["dirs"]:
        modes["9-audit/" + path] = m | (0o002 if bad else 0)
    return {"dirs": ["8-umask"], "files": f, "modes": modes}   # modes: of folders, set last


def collect(v, hidden):
    return {"tree": True}


# ── the checks ───────────────────────────────────────────────────────────────────────────────────────────────────────

def octal(m):
    return "%03o" % m


def rwx(m):
    return "".join(c if m >> (8 - i) & 1 else "-" for i, c in enumerate("rwxrwxrwx"))


def checks(data, v, hidden, info):
    """Every terminal mission's checks in one list; the ids start with the mission's id."""
    t, out = kit.Tree.of(data), []

    def ck(cid, label, ok, why=""):
        out.append(kit.ck(cid, label, ok, why))

    def mode_is(cid, label, path, want, extra=""):
        e = t.get(path)
        ck(cid, label, e and e["m"] == want, ("%s is missing" % path) if not e else
           "%s is %s (%s) now%s" % (path, octal(e["m"]), rwx(e["m"]), extra))

    def word_in(cid, label, path, want):
        text = t.text(path)
        ck(cid, label, (text or "").strip() == want, ("there is no %s yet" % path) if t.get(path) is None else
           "%s does not hold the word" % path)

    # 2 numbers
    for i, (name, m) in enumerate(v["numbers"]):
        mode_is("numbers-%d" % (i + 1), "%s follows its rule" % name, "2-numbers/" + name, m)
    # 3 run
    e = t.get("3-run/hello.sh")
    m = e["m"] if e else 0
    ck("run-x", "hello.sh: only you may run it", e and m == 0o744, "3-run/hello.sh is missing" if not e else
       "you may not run it yet" if not m & 0o100 else
       "the group or others may run it too: give x to the owner only" if m & 0o011 else
       "%s: add x for the owner and change nothing else (it started as 644)" % octal(m))
    word_in("run-ran", "It ran and wrote ran.txt", "3-run/ran.txt", v["run"])
    # 4 owner
    mode_is("owner-r", "You may read locked.txt again, and nothing else changed", "4-owner/locked.txt", 0o444,
            ": add r for the owner only (it started as 044)")
    word_in("owner-word", "word.txt holds the word from locked.txt", "4-owner/word.txt", v["owner"])
    # 5 doors
    word_in("doors-tunnel", "tunnel.txt holds the word from the tunnel", "5-doors/tunnel.txt", v["doors"]["tunnel"][1])
    mode_is("doors-dark", "The tunnel is still --x--x--x", "5-doors/tunnel", 0o111, ": this door needs no change")
    mode_is("doors-x", "The window got the one missing right, for you only", "5-doors/window", 0o544, " (it started as 444)")
    word_in("doors-window", "window.txt holds the word from the window", "5-doors/window.txt", v["doors"]["window"][1])
    # 7 delete
    old, keep = ("7-delete/shelf/%s.txt" % v["delete"][k] for k in ("old", "keep"))
    shelf = t.get("7-delete/shelf")
    ck("delete-gone", "%s.txt is gone" % v["delete"]["old"], shelf and t.get(old) is None, "%s is still there" % old if shelf else "the shelf is gone")
    e = t.get(keep)
    ck("delete-kept", "%s.txt is untouched" % v["delete"]["keep"], e and e["m"] == 0o444 and (e.get("c") or "").strip() == "still needed",
       "%s is gone: reset the folder and try again" % keep if not e else "%s changed: it should be 444, with its text" % keep)
    mode_is("delete-back", "The shelf is closed again (555)", "7-delete/shelf", 0o555, ": close it when you are done")
    # 8 umask
    for cid, path, base in (("umask-dir", "8-umask/vault", 0o777), ("umask-file", "8-umask/vault/key.txt", 0o666)):
        e, want = t.get(path), base & ~v["umask"]
        kind = "folder" if base == 0o777 else "file"
        right = e and e["t"] == ("d" if kind == "folder" else "f")
        ck(cid, "%s was born with the right mode" % path.split("/", 1)[1], right and e["m"] == want, "there is no %s %s" % (kind, path) if not right else
           "it is %s now: remove the vault, set the umask, then make both again" % octal(e["m"]))
    # 9 audit
    items = [("9-audit/" + p, m) for part in ("dirs", "files") for p, m, _bad in v["audit"][part]]
    lost = [p for p, _m in items if t.get(p) is None]
    left = [p for p, _m in items if t.get(p) and t.get(p)["m"] & 2]
    other = [p for p, m in items if t.get(p) and t.get(p)["m"] & ~2 != m]
    ck("audit-closed", "Others can write nowhere", not left and not lost, "others can still write to %d of the files and folders" % len(left) if left else
       "%s is missing" % (lost[0] if lost else ""))
    ck("audit-kept", "Every other permission is as it was", not other and not lost, "%s lost or got something else: take away only the w of others" % other[0]
       if other else "%s is missing: reset the folder" % (lost[0] if lost else ""))
    return out


def check_answer(mid, v, answer):
    """The missions answered on the page: (ok, message, [right or wrong for each field] or None).
    ValueError when the answer has the wrong shape."""
    if mid == "read":
        want = [octal(m) for _f, m in v["read"]]
        if not isinstance(answer, list) or len(answer) != len(want) or any(not isinstance(a, str) or len(a) > 12 for a in answer):
            raise ValueError("Write three numbers.")
        marks = [a.strip().lstrip("0").rjust(3, "0") == w for a, w in zip(answer, want)]
        bad = marks.count(False)
        return not bad, "All three are right." if not bad else "%d of 3 %s not right. Take one triad at a time: r is 4, w is 2, x is 1." % (bad, "is" if bad == 1 else "are"), marks
    if mid == "kernel":
        ask = v["kernel"]["ask"]
        if not isinstance(answer, list) or len(answer) != len(ask) or any(a not in ("yes", "no") for a in answer):
            raise ValueError("Answer all six requests.")
        bad = sum((a == "yes") != may(v["kernel"], *q) for a, q in zip(answer, ask))
        return not bad, "You decide like the kernel." if not bad else "%d of 6 %s not right. Check the folders on the way first, then find the one triad that counts." % (bad, "is" if bad == 1 else "are"), None
    raise ValueError("This mission is checked in the terminal.")


class WORKSPACE:
    """The folder as the runner sees it (like a practice scenario). plain_modes: no ACL for the staff on it, because an
    ACL changes what ls -l shows for the group and makes the umask count for nothing."""
    META = {"id": "play-permissions", "track": "", "level": "quest", "title": TOPIC["title"], "minutes": 40, "learn": "", "plain_modes": True}
    values = staticmethod(values)
    fixture = staticmethod(fixture)
    collect = staticmethod(collect)
    checks = staticmethod(checks)
