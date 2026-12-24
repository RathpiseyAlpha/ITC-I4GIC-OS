#!/usr/bin/env python3
"""Checks every test bank in private/tests/ before it is scheduled.

    python3 server/practice/check_tests.py                    all banks: the shape, and no data of the graded class work
    python3 server/practice/check_tests.py NAME --show 1      prints one variant with its answers, to read it through

A test is marked by an exact match (testrooms.py), so a typed answer must be one word or a whole number, and a choice must
be one of its options, letter for letter. Whether an answer is the only right one is not checked here: that is for the
bank's own solver, private/test_<bank>.py. This file is public, so it holds nothing about the questions of a bank.
"""
import argparse
import importlib.util
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
MOST = 3        # testrooms.MOST: the instructor may ask for that many questions of one type
WIDE = 78       # the longest line of a program that the test page shows without scrolling

# Data that students see solved, or get marks for, elsewhere. A line of a question is compared without spaces.
SEEN = {
    "Class Activity 7, Task 1": ["R0→P0", "P0→R1", "P2→R0"],
    "Class Activity 7, Task 2": ["R1=2", "R2=1", "R3=2", "P1100010"],
    "Class Activity 7, Task 3": ["P0010753", "P1200322", "P2302902"],
    "Class Activity 8, the reference string": ["01203042303"],      # students change its first page
    "the deadlock lesson's bank": ["T0102633", "T1210321", "T2301514"],
}


def load(path):
    spec = importlib.util.spec_from_file_location("bank_" + re.sub(r"\W", "_", path.stem), str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def problems(bank):
    """What is wrong with a bank, as a list of sentences."""
    out, papers = [], [bank.paper(i) for i in range(bank.FORMS)]
    if [bank.paper(i) for i in range(bank.FORMS)] != papers:
        out.append("a variant is not the same when it is made twice")
    if not isinstance(bank.MINUTES, int) or not bank.TITLE:
        out.append("TITLE or MINUTES is missing")
    if len({len(p) for p in papers}) != 1:
        return out + ["the variants do not have the same number of questions"]
    for t in range(len(papers[0])):
        of = [p[t] for p in papers]
        name = "type %d (%s)" % (t + 1, of[0]["title"])
        if len({(q["prompt"], q.get("code", "")) for q in of}) < MOST:
            out.append("%s: fewer than %d different questions" % (name, MOST))
        if len({(q["title"], q["marks"], len(q["fields"])) for q in of}) != 1:
            out.append("%s: title, marks or the number of answers differ between the variants" % name)
        for i, q in enumerate(of):
            out += ["%s, variant %d: %s" % (name, i + 1, x) for x in question(q)]
    return out


def question(q):
    out, labels, code = [], [f["label"] for f in q["fields"]], q.get("code", "")
    if "code" not in q:
        out.append("it has no code part (a program, a table or the data)")
    if type(q["marks"]) is not int or q["marks"] < 1 or not q.get("explain") or not q["prompt"]:
        out.append("marks, prompt or explain is missing")
    if len(set(labels)) != len(labels):
        out.append("two answers have the same label")
    for f in q["fields"]:
        a, options = f.get("answer"), f.get("options")
        if f.get("written"):
            out.append("%s: a written answer is marked by hand" % f["label"])
        elif not isinstance(a, str) or a != a.strip() or not a:
            out.append("%s: the answer is not clean text" % f["label"])
        elif options is None and not re.fullmatch(r"\d{1,6}|[A-Za-z]\w{0,14}", a):
            out.append("%s: a typed answer must be a whole number or one word, not %r" % (f["label"], a))
        elif options is not None and (options.count(a) != 1 or len({o.strip().casefold() for o in options}) != len(options) or len(options) < 2):
            out.append("%s: the options are not all different, or the answer is not one of them" % f["label"])
    gaps = [g for g in labels if g.startswith("Gap ")]
    if sorted(gaps) != sorted("Gap %s" % n for n in re.findall(r"\[(\d+)\]", code)):
        out.append("the gaps in the program are not the gaps to fill")
    if any(len(line) > WIDE for line in code.split("\n")):
        out.append("a line of the program is longer than %d signs" % WIDE)
    flat = re.sub(r"\s+", "", (q["prompt"] + "\n" + code).replace("->", "→"))
    out += ["uses data of %s" % where for where, parts in SEEN.items() if all(p in flat for p in parts)]
    return out


def show(bank, number):
    print("# %s, variant %d of %d (%d minutes)\n" % (bank.TITLE, number, bank.FORMS, bank.MINUTES))
    for n, q in enumerate(bank.paper(number - 1), 1):
        print("## Question %d: %s (%d marks)\n\n%s\n" % (n, q["title"], q["marks"], q["prompt"]))
        if q.get("code"):
            print("```text\n%s\n```\n" % q["code"])
        for f in q["fields"]:
            print("- %s%s **%s**" % (f["label"], "" if f["label"].endswith("?") else ":", f["answer"]) + (" (of: %s)" % " / ".join(f["options"]) if f.get("options") else ""))
        print("\n*After the release, students read:* %s\n" % q["explain"])


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("bank", nargs="?", help="only this bank (the file name without .py)")
    p.add_argument("--show", type=int, metavar="N", help="print variant N with its answers")
    p.add_argument("--folder", default=str(HERE / "private" / "tests"))
    a = p.parse_args()
    files = [f for f in sorted(Path(a.folder).glob("*.py")) if re.fullmatch("[a-z][a-z0-9-]*", f.stem) and a.bank in (None, f.stem)]
    if not files:
        sys.exit("No test bank %s in %s" % (a.bank or "", a.folder))
    if a.show:
        if len(files) != 1:
            sys.exit("Say which bank: %s" % ", ".join(f.stem for f in files))
        return show(load(files[0]), a.show)
    bad = 0
    for f in files:
        found = problems(load(f))
        bad += len(found)
        print("%-24s %s" % (f.stem, "ok" if not found else "%d problems" % len(found)))
        for x in found:
            print("   - " + x)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
