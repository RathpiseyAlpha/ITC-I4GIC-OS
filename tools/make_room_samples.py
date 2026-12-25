#!/usr/bin/env python3
"""Numbers for the practice version of a room that is played on the page (answer-room.js).

    python3 tools/make_room_samples.py deadlock          writes lectures/visualizations/deadlock-samples.js

The class room gets each student's own numbers from the server (server/practice/playgrounds/<room>.py). The public page has
no server, so it takes one of these sets. Run it again after a change to values() of the room."""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SETS = 16
sys.path.insert(0, str(ROOT / "server" / "practice"))


def load(name):
    spec = importlib.util.spec_from_file_location("room_" + name, str(ROOT / "server" / "practice" / "playgrounds" / (name + ".py")))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def picker(key):
    """The same idea as oslab.picker (which runs on Linux only): pick(label, n) is a number below n, always the same one."""
    return lambda label, n: int(hashlib.sha256(("%s/%s" % (key, label)).encode()).hexdigest(), 16) % n


def samples(name, n=SETS):
    mod = load(name)
    return [mod.public(mod.values(picker("sample %s %d" % (name, i)))) for i in range(n)]


def text(name):
    return ("/* Made by tools/make_room_samples.py %s: do not edit. Numbers for the practice version of the page. */\nwindow.RoomSamples = [\n%s\n];\n"
            % (name, ",\n".join(json.dumps(v, separators=(",", ":")) for v in samples(name))))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    out = ROOT / "lectures" / "visualizations" / (sys.argv[1] + "-samples.js")
    out.write_bytes(text(sys.argv[1]).encode())
    print("wrote %s (%d bytes)" % (out, out.stat().st_size))
