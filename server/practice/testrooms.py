"""Individual tests. A session freezes its papers. Each student has one versioned answer file.
All mutations run inside practice.locked(), including the deadline check.
"""
import importlib.util
import json
import os
import re
import secrets
import time
from pathlib import Path

import practice as prac


class Refused(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(ok, message, status=400):
    if not ok:
        raise Refused(message, status)


def banks():
    folder = Path(os.environ.get("ITC_TEST_BANKS", Path(__file__).parent / "private" / "tests"))
    for path in sorted(folder.glob("*.py")):
        if re.fullmatch("[a-z][a-z0-9-]*", path.stem):
            spec = importlib.util.spec_from_file_location("paper_" + path.stem, path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            yield path.stem, mod


MOST = 3   # questions of one type in a paper


def pools(bank):
    """For each variant and question type, the questions a paper can take, in order.
    The first is the variant's own. The others come from the next variants, without repeats
    (two variants can hold the same question). The page previews from this same list."""
    papers = [bank.paper(i) for i in range(bank.FORMS)]
    require(all(len(p) == len(papers[0]) for p in papers), "Inconsistent paper lengths.")
    out = []
    for i in range(len(papers)):
        types = []
        for t in range(len(papers[0])):
            found, seen = [], set()
            for step in range(len(papers)):
                q = papers[(i + step) % len(papers)][t]
                key = (q["prompt"], q.get("code", ""))
                if key not in seen and len(found) < MOST:
                    seen.add(key)
                    found.append(dict(q, title=q["title"] + (f" ({len(found) + 1})" if found else "")))
            types.append(found)
        out.append(types)
    return out


def templates():
    return [dict(id=k, title=m.TITLE, minutes=m.MINUTES, forms=m.FORMS, pools=pools(m),
                 samples=[m.paper(i) for i in range(m.FORMS)]) for k, m in banks()]


def folder():
    return prac.var() / "tests"


def read(path):
    # A damaged file must never be treated as a new attempt.
    with path.open(encoding="utf8") as f:
        return json.load(f)


def session(sid):
    require(isinstance(sid, str) and re.fullmatch("[0-9a-f]{16}", sid), "Unknown test.", 404)
    path = folder() / sid / "session.json"
    require(path.exists(), "Unknown test.", 404)
    return read(path)


def session_view(s):
    # Only the server needs past timing rules to calculate a deadline.
    return {k: v for k, v in s.items() if k not in ("timing_history", "owner")}


def sessions(user=None):
    out = []
    for path in folder().glob("*/session.json"):
        s = read(path)
        if s.get("cancelled"):
            continue
        if user:
            s.update(progress(s, attempt(s, user), time.time()))
        out.append(session_view(s))
    return sorted(out, key=lambda s: -s["opens_at"])


def timing(body, now):
    start, end = body.get("opens_at"), body.get("closes_at")
    require(all(type(t) in (int, float) and 0 < t < 4102444800 for t in (start, end))
            and end > max(start, now), "Choose an opening time and a later closing time in the future.")
    minutes = body.get("minutes")
    require(type(minutes) is int and 1 <= minutes <= 240, "Duration must be 1 to 240 minutes.")
    return start, end, minutes


def reschedule(s, body, now):
    require(not s.get("cancelled") and not s["released"] and now < s["closes_at"],
            "This test has ended. Create a new session for another attempt.", 409)
    history = s.setdefault("timing_history", [])
    require(body.get("version") == len(history), "The schedule changed. Reload before editing it again.", 409)
    start, end, minutes = timing(body, now)
    if start != s["opens_at"]:
        require(not has_attempts(s),
                "A student has started. Keep the original opening time.", 409)
    if (start, end, minutes) == (s["opens_at"], s["closes_at"], s["minutes"]):
        return
    # One atomic session write. Preserve previous limits to distinguish already finished
    # attempts without rewriting student answers or changing their save revisions.
    history.append(dict(until=now, minutes=s["minutes"], closes_at=s["closes_at"]))
    s.update(opens_at=start, closes_at=end, minutes=minutes)
    prac.write_json(folder() / s["id"] / "session.json", s)


def build(bank, body):
    """The papers of every variant, from how many questions of each type and the marks for each one."""
    choices = pools(bank)
    size = len(choices[0])
    each, counts = body.get("marks"), body.get("counts", [1] * size)
    require(isinstance(counts, list) and len(counts) == size
            and all(type(n) is int and 0 <= n <= MOST for n in counts),
            f"Choose 0 to {MOST} questions of each type.")
    require(any(counts), "Choose at least one question.")
    require(isinstance(each, list) and len(each) == size
            and all(type(v) is int and 1 <= v <= 100 for v in each), "Set 1 to 100 marks per question.")
    require(all(len(types[t]) >= n for types in choices for t, n in enumerate(counts)),
            "The bank does not have that many different questions of one type.")
    papers = [[dict(q, marks=each[t]) for t, n in enumerate(counts) for q in types[t][:n]] for types in choices]
    for paper in papers:
        for q in paper:
            fields = q["fields"]
            require(fields and (all("answer" in f for f in fields)
                    or (len(fields) == 1 and fields[0].get("written"))), "Invalid question format.")
    marks = [q["marks"] for q in papers[0]]
    # marks has one entry per question in the paper. each and counts have one entry per type.
    return papers, dict(counts=counts, each=each, marks=marks, total=sum(marks))


def find_bank(name):
    bank = next((m for k, m in banks() if k == name), None)
    require(bank, "Choose an installed test.")
    return bank


def has_attempts(s):
    return any((folder() / s["id"] / "answers").glob("*.json"))


def change_questions(s, body, now):
    require(not s.get("cancelled") and not s["released"] and now < s["closes_at"], "This test has ended.", 409)
    require(not has_attempts(s), "A student has started. The questions can no longer change.", 409)
    bank = find_bank(s["bank"])
    require(bank.FORMS == s["forms"], "The question bank changed. Create a new test.", 409)
    papers, setup = build(bank, body)
    for i, paper in enumerate(papers, 1):
        prac.write_json(folder() / s["id"] / f"form-{i}.json", paper)
    s.update(setup)
    prac.write_json(folder() / s["id"] / "session.json", s)


def create(body, teacher, now):
    bank = find_bank(body.get("bank"))
    title = body.get("title")
    require(isinstance(title, str) and 0 < len(title.strip()) <= 80, "Enter a test title of up to 80 characters.")
    start, end, minutes = timing(body, now)
    form = body.get("form")
    require(form == "mixed" or (type(form) is int and 1 <= form <= bank.FORMS), "Choose a valid variant.")
    papers, setup = build(bank, body)
    sid = secrets.token_hex(8)
    s = dict(id=sid, title=title.strip(), bank=body["bank"], form=form, forms=len(papers), **setup,
             minutes=minutes, opens_at=start, closes_at=end, released=False, owner=teacher)
    root = folder() / sid
    for i, paper in enumerate(papers, 1):
        prac.write_json(root / f"form-{i}.json", paper)
    prac.write_json(root / "session.json", s)
    return s


def path_for(s, user):
    return folder() / s["id"] / "answers" / (user.encode().hex() + ".json")


def attempt(s, user):
    p = path_for(s, user)
    return read(p) if p.exists() else None


def paper_for(s, a):
    return read(folder() / s["id"] / ("form-%d.json" % a["form"]))


def due_at(s, a):
    # A later extension must never restart an expired attempt or alter a submitted paper.
    for old in s.get("timing_history", []):
        if a["started"] > old["until"]:
            continue
        due = min(old["closes_at"], a["started"] + old["minutes"] * 60)
        if due <= old["until"] or (a.get("submitted") and a["submitted"] <= old["until"]):
            return due
    return min(s["closes_at"], a["started"] + s["minutes"] * 60)


def progress(s, a, now):
    if not a:
        return {"state": "unstarted"}
    deadline = due_at(s, a)
    state = "submitted" if a.get("submitted") else "expired" if now >= deadline else "running"
    out = dict(state=state, deadline=deadline, started=a["started"], submitted=a.get("submitted"),
               answered=sum(bool(v.strip()) for v in a["answers"].values()))
    if s["released"]:
        out["score"] = round(sum(a["scores"]), 2)
    return out


def grade(paper, answers):
    scores = []
    for i, q in enumerate(paper):
        fields = q["fields"]
        if fields[0].get("written"):
            scores.append(None if answers.get(f"{i}.0", "").strip() else 0)
        else:
            correct = sum(answers.get(f"{i}.{j}", "").strip().casefold() == f["answer"].casefold()
                          for j, f in enumerate(fields))
            scores.append(round(q["marks"] * correct / len(fields), 2))
    return scores


def public_paper(paper):
    return [dict(title=q["title"], code=q.get("code", ""), prompt=q["prompt"], marks=q["marks"],
                 fields=[{k: f[k] for k in ("label", "options", "written") if k in f} for f in q["fields"]])
            for q in paper]


def review(s, a):
    return dict(paper=paper_for(s, a), answers=a["answers"], scores=a["scores"], feedback=a.get("feedback", ""),
                form=a["form"], revision=a["revision"])


def student(common, gate, availability, user, body, action):
    with prac.locked():
        s = session(body.get("id"))
        a = attempt(s, user)
        now = time.time()
        info = progress(s, a, now)
        out = dict(session=session_view(s), now=now, **info)
        if action == "status":
            if s["released"] and a:
                out.update(review(s, a))
            return out
        require(s["opens_at"] <= now < s["closes_at"] and info["state"] in ("unstarted", "running"),
                "This attempt has ended or the room is closed.", 409)
        enabled, why = availability(common)
        require(enabled, why, 409)
        scenario = "test-" + s["id"]
        if action == "ticket":
            url = (common.load_practice() or {}).get("gateway_url")
            require(url, "The quiz gateway is not configured.", 503)
            try:
                ticket = common.make_ticket(user, common.PRACTICE_ID, extra={"s": scenario, "a": 1, "k": "quiz"})
            except (OSError, ValueError) as exc:
                raise Refused("The quiz gateway is not ready.", 503) from exc
            return dict(ticket=ticket, url=url)
        block = gate(common, user, scenario, {"open": True, "attempt": 1}, now)
        if block:
            return dict(gate=block, **out)
        if action == "start":
            if not a:
                form = secrets.randbelow(s["forms"]) + 1 if s["form"] == "mixed" else s["form"]
                a = dict(started=now, form=form, answers={}, revision=0, scores=[0] * len(s["marks"]))
                prac.write_json(path_for(s, user), a)
            out.update(progress(s, a, now), paper=public_paper(paper_for(s, a)),
                       answers=a["answers"], revision=a["revision"])
            return out
        require(a and action in ("save", "submit"), "Start this test first.", 409)
        require(body.get("revision") == a["revision"], "A newer copy was saved. Reload to resume it.", 409)
        answers = body.get("answers")
        paper = paper_for(s, a)
        keys = {f"{i}.{j}": f for i, q in enumerate(paper) for j, f in enumerate(q["fields"])}
        require(isinstance(answers, dict), "Invalid answers.")
        for k, v in answers.items():
            f = keys.get(k)
            require(f and isinstance(v, str) and len(v) <= (5000 if f.get("written") else 150)
                    and (not v or "options" not in f or v in f["options"]), "Check the answer format.")
        a.update(answers=answers, scores=grade(paper, answers), saved=now, revision=a["revision"] + 1)
        if action == "submit":
            a["submitted"] = now
        prac.write_json(path_for(s, user), a)
        out.update(progress(s, a, now), revision=a["revision"])
        return out


def results(s, roster, now):
    rows = []
    for user, identity in roster.items():
        a = attempt(s, user)
        row = dict(user=user, **identity, **progress(s, a, now))
        if a:
            row.update(saved=a.get("saved"), form=a["form"], scores=a["scores"])
        rows.append(row)
    return rows


def instructor(roster, teacher, body, action):
    if action == "templates":
        return dict(templates=templates(), now=time.time())
    with prac.locked():
        now = time.time()
        if action == "create":
            return dict(session=create(body, teacher, now), now=now)
        s = session(body.get("id"))
        root = folder() / s["id"]
        if action == "schedule":
            reschedule(s, body, now)
        if action == "questions":
            change_questions(s, body, now)
        if action == "close":
            require(now < s["closes_at"], "This session is already closed.", 409)
            s["closes_at"] = now
            s["cancelled"] = now < s["opens_at"]
            prac.write_json(root / "session.json", s)
        if action in ("review", "mark"):
            user = body.get("user")
            require(isinstance(user, str) and user in roster, "Unknown student.", 404)
            a = attempt(s, user)
            require(a, "No attempt yet.", 404)
            info = progress(s, a, now)
            if action == "mark":
                require(not s["released"] and info["state"] != "running", "This paper cannot be marked now.", 409)
                require(a["revision"] == body.get("revision"), "This paper has changed. Reload it.", 409)
                feedback, marks = body.get("feedback"), body.get("scores")
                require(isinstance(feedback, str) and len(feedback) <= 3000 and isinstance(marks, list)
                        and len(marks) == len(s["marks"]), "Check feedback and marks.")
                for i, q in enumerate(paper_for(s, a)):
                    if q["fields"][0].get("written"):
                        v = marks[i]
                        require(type(v) in (int, float) and 0 <= v <= q["marks"] and v * 2 == int(v * 2),
                                "Enter written marks in half-point steps within the question total.")
                        a["scores"][i] = v
                a.update(feedback=feedback, marker=teacher, marked=now, revision=a["revision"] + 1)
                prac.write_json(path_for(s, user), a)
            return dict(session=session_view(s), now=now, student=roster[user], **info, **review(s, a))
        require(action in ("results", "schedule", "questions", "close", "release"), "Unknown test action.")
        rows = results(s, roster, now)
        if action == "release":
            require(now >= s["closes_at"], "Close the room before releasing results.", 409)
            require(all(None not in read(p)["scores"] for p in (root / "answers").glob("*.json")),
                    "Mark all written responses first.", 409)
            s["released"] = True
            prac.write_json(root / "session.json", s)
        return dict(session=session_view(s), rows=rows, now=now, version=len(s.get("timing_history", [])),
                    can_edit_questions=not s["released"] and now < s["closes_at"] and not has_attempts(s))
