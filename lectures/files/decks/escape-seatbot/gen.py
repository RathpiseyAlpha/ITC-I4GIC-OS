"""SeatBot Oversold: the walkthrough of the escape room. Single source of truth for this deck.

Run `python gen.py` (from a build mirror, like the lab guides) to rewrite project/deck.json and project/slides/*.html.
Never edit the generated slides by hand.

The escape room is a quiz room (quiz-rooms.html, lectures/visualizations/seatbot-escape.html?room=seatbot), played by
pairs (or alone) in 30 minutes: Lock 1 Linux commands on CSV logs, Lock 2 the scheduler and the critical section,
Lock 3 build and run seatbot.c (C threads, Lab 5), Lock 4 a pthread mutex. Written 2026-12-18 for the session that
replaces Lab 8 for now. The examples use other data than the room (example.csv, a bank withdrawal): no answer is
shown here. Students have done Labs 1 to 5 (no scripts, no permissions yet).
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import labkit  # noqa: E402  (it puts the shared library on the path)
import labcoverart  # noqa: E402
import decklib  # noqa: E402
import oslib  # noqa: E402
import art  # noqa: E402  (the drawn pictures, art.py)
from labkit import (h2, para, lst, row, col, grid, card, rule, h3, mono, tbl, term, listing, flow, lanes, box, arrow)  # noqa: E402,F401

TITLE = "Operating Systems — SeatBot Oversold"
DECK_URL = None  # not published as a Slides artifact
CREATED_AT = "2026-12-18T01:00:00Z"
HOW = "How it works"
L1, L2, L3, L4 = "Lock 1", "Lock 2", "Lock 3", "Lock 4"

d = labkit.init(HERE, 0)
d.week = "Escape room"
labkit.LAB_TITLE = "student@server: ~/practice/escape-seatbot"
S = d.S
CW, HALF = labkit.CW, labkit.HALF

# ---- infographic pieces ------------------------------------------------------
def badge(t, name, size=52, box=92, solid=False):
    """An icon in a round badge (solid: filled with the accent colour)."""
    bg, fg = (t["accent"], t["bg"]) if solid else (t["card"], t["accent"])
    ic = f'<x-icon name="{name}" style="color:{fg};width:{size}px;height:{size}px"></x-icon>'
    assert name in decklib.ICONS, name
    return (f'<div style="width:{box}px;height:{box}px;border-radius:{box // 2}px;background:{bg};border:2px solid {t["accent"]};'
            f'display:flex;align-items:center;justify-content:center;flex-shrink:0">{ic}</div>')


def num(t, n, box=64):
    return (f'<div style="width:{box}px;height:{box}px;border-radius:{box // 2}px;background:{t["accent"]};display:flex;'
            f'align-items:center;justify-content:center;flex-shrink:0"><p style="font-size:32px;font-weight:700;color:{t["bg"]}">{n}</p></div>')


def iline(t, name, html, size=30):
    """A line of text led by an icon badge."""
    return f'<div style="display:flex;gap:24px;align-items:center">{badge(t, name, 40, 72)}{para(t, html, size=size)}</div>'


def chip(t, name, text):
    return (f'<div style="display:flex;gap:12px;align-items:center;background:{t["card"]};border:1px solid {t["line"]};border-radius:40px;padding:12px 24px">'
            f'<x-icon name="{name}" style="color:{t["accent"]};width:36px;height:36px"></x-icon><p style="font-size:26px;font-weight:600;color:{t["ink"]}">{text}</p></div>')


def panel(t, inner, pad=32, flex=1, gap=20, center=False):
    al = "align-items:center;" if center else ""
    return (f'<div style="flex:{flex};background:{t["card"]};border:1px solid {t["line"]};border-radius:20px;padding:{pad}px;'
            f'display:flex;flex-direction:column;gap:{gap}px;{al}">{"".join(inner)}</div>')


def ptitle(t, text, size=34, color=None):
    return f'<p style="font-size:{size}px;font-weight:700;color:{color or t["accent"]}">{text}</p>'


def tiles(t, letters):
    return '<div style="display:flex;gap:12px">' + "".join(
        f'<div style="width:72px;height:88px;border-radius:12px;background:{t["accent"]};display:flex;align-items:center;justify-content:center">'
        f'<p style="font-size:48px;font-weight:700;color:{t["bg"]}">{c}</p></div>' for c in letters) + '</div>'


def stat(t, figure, label, name=None, flex=1):
    head = badge(t, name, 36, 64) if name else ""
    return (f'<div style="flex:{flex};background:{t["card"]};border:1px solid {t["line"]};border-radius:20px;padding:24px;display:flex;flex-direction:column;gap:12px">'
            f'{head}<p style="font-size:84px;line-height:1;font-weight:700;color:{t["accent"]}">{figure}</p><p style="font-size:28px;font-weight:600;color:{t["ink"]}">{label}</p></div>')


# ---- opening --------------------------------------------------------------
labcoverart.cover(d, "escape-seatbot", "SeatBot Oversold",
                  "An escape room for pairs: Linux commands, the critical section and a mutex in C. The walkthrough.", size=104)

d.slide("objectives", "What you will be able to do",
        lambda t: col(row(panel(t, [badge(t, "Search", 56, 104, True), ptitle(t, "Find the evidence"),
                                    para(t, "Answer a question from log files with one pipeline: grep, cut, sort, uniq -d, wc -l.", size=30)]),
                          panel(t, [badge(t, "Activity", 56, 104, True), ptitle(t, "See the race"),
                                    para(t, "Show, step by step, how two threads sharing one variable lose an update.", size=30)]),
                          panel(t, [badge(t, "Lock", 56, 104, True), ptitle(t, "Fix it with a mutex"),
                                    para(t, "Name the critical section of a loop and protect it with a pthread mutex.", size=30)]),
                          gap=32, align="stretch"),
                      row(chip(t, "Clock", "30 minutes"), chip(t, "Users", "pairs, or alone"), chip(t, "Book", "Labs 1 to 5 are enough"), chip(t, "Star", "XP for every member"), gap=20),
                      gap=40))

d.opener("story", "THE STORY", "Last night SeatBot sold more tickets than there are seats",
         "Two box offices, A and B, sell the same seats at the same time. You are the engineers on call, locked in the server room until you find out why, and fix it.")

d.slide("locks", "Four locks, in order, then the door",
        lambda t: col(art.lock_path(1.06),
                      row(*[panel(t, [ptitle(t, a, 32), chip(t, ic, w), para(t, b, size=26)], pad=24, gap=14) for a, ic, w, b in (
                          ("1  Find the evidence", "Code", "terminal", "Count the tickets in the logs, find the seats sold twice."),
                          ("2  Replay the crime", "Globe", "Mission page", "Be the scheduler: oversell, then mark the critical section."),
                          ("3  Break it for real", "Code", "terminal", "Build SeatBot in C and watch it oversell."),
                          ("4  Fix it", "Code", "terminal", "A mutex around the critical section; the server tests it 20 times."))],
                          gap=24, align="stretch"),
                      gap=24),
        note="Then a bonus room with three short experiments, for teams that escape early.", label=HOW)

d.slide("roles", "Teams and roles",
        lambda t: col(row(panel(t, [art.laptop_split(0.62), ptitle(t, "Operator"), para(t, "Starts the team. The terminal opens on this laptop, in this account. Types.", size=28)], pad=24, center=True),
                          panel(t, [art.laptop_mission(0.62), ptitle(t, "Navigator"), para(t, "Joins with the code. Reads the steps aloud, checks the output, answers.", size=28)], pad=24, center=True),
                          panel(t, [art.laptop_split(0.62), ptitle(t, "Alone"), para(t, "One screen, both roles. Same locks and XP, and a third hint on every lock.", size=28)], pad=24, center=True),
                          gap=28, align="stretch"),
                      row(chip(t, "Users", "after Lock 2, swap seats: the Navigator types"), chip(t, "Link", "one laptop? the partner joins from a phone"), chip(t, "Users", "3 students at most"), gap=20),
                      gap=28),
        label=HOW)


def _step(t, n, name, title, sub):
    return panel(t, [row(num(t, n), badge(t, name, 44, 80), gap=16, align="center"), ptitle(t, title, 32), para(t, sub, size=26)], pad=24, gap=14)


d.slide("enter", "Getting in",
        lambda t: col(row(_step(t, 1, "Home", "Quiz rooms", "From the course menu."), arrow(t),
                          _step(t, 2, "Play", "SeatBot Oversold", "Press Enter the room."), arrow(t),
                          _step(t, 3, "Key", "Start or Join", "One starts; the other types the code."), arrow(t),
                          _step(t, 4, "Lock", "Enter the room", "Both of you. It goes full screen."),
                          gap=16, align="center"),
                      row(panel(t, [ptitle(t, "Team “Mutex Tigers”", 32), para(t, "You, the Operator  ·  your partner", size=26), para(t, "Partner’s code", size=26), tiles(t, "XTFF")], pad=28, flex=2),
                          art.phone_join(0.72),
                          col(iline(t, "Users", "Decide first who starts: <b>that laptop gets the terminal</b>.", 28),
                              iline(t, "Key", "The Operator reads the four letters aloud.", 28),
                              iline(t, "CheckCircle", "The partner types them under <b>Join a team</b>.", 28), gap=18),
                          gap=40, align="center"),
                      gap=36),
        label=HOW)

d.slide("screens", "What each screen shows",
        lambda t: col(row(panel(t, [art.laptop_split(0.9), ptitle(t, "Operator, or a student alone"), para(t, "Terminal on the left, in ~/practice/escape-seatbot. The mission on the right.", size=28)], pad=28, center=True),
                          panel(t, [art.laptop_mission(0.9), ptitle(t, "Navigator"), para(t, "The same mission at full width: steps, answer boxes, Check and Hint.", size=28)], pad=28, center=True),
                          gap=40, align="stretch"),
                      row(chip(t, "Clock", "the team’s clock on both screens"), chip(t, "Lightning", "a lock opened on one screen opens on the other within seconds"), gap=20),
                      gap=28),
        label=HOW)

d.slide("rules", "The rules of the room",
        lambda t: grid(*[panel(t, [row(badge(t, ic, 48, 88, True), col(ptitle(t, a, 32), para(t, b, size=28), gap=8), gap=28, align="center")], pad=28) for ic, a, b in (
                           ("Warning", "Full screen", "Leaving it, reloading or opening a side panel starts a wait: 30 seconds, doubling each time today."),
                           ("Trust", "No AI", "Talk to your partner instead. That is the point of the room."),
                           ("Lightbulb", "Hints", "Two a lock, three alone. Each adds 2 minutes to your time and keeps 90%, then 70%, of the lock’s XP."),
                           ("Clock", "Wrong answer", "A wrong typed answer starts a short wait: 6, 12, 24, then 30 seconds."))],
                       cols=2),
        note="Nothing in the room needs sudo, and nothing you do in your folder can harm the server.", label=HOW)

# ---- lock 1 ----------------------------------------------------------------
d.opener("l1-open", "LOCK 1 · TERMINAL", "Find the evidence", "How many tickets did SeatBot sell, and which seats did it sell twice? The logs know.")

d.slide("l1-logs", "The logs are CSV files, like events.csv in Lab 4",
        lambda t: row(term(t, ["ls logs", ("out", "A-18.log  A-19.log  A-20.log  B-18.log  B-19.log  B-20.log"),
                               "ls -a logs", ("out", ".  ..  .B-21-late.log  A-18.log  A-19.log  ..."),
                               "head -3 logs/A-18.log", ("out", "time,office,event,seat,ticket"), ("out", "18:02:11,A,VIEW,12,-"), ("out", "18:02:15,A,SOLD,12,T-0041")], size=26),
                      col(art.log_stack(0.95),
                          iline(t, "Database", "One line per event: <b>time, office, event, seat, ticket</b>.", 28),
                          iline(t, "Check", "Only a <b>SOLD</b> line is a ticket (not VIEW, HOLD, PAYFAIL).", 28),
                          iline(t, "Search", "A name that starts with a dot is hidden: only <b>ls -a</b> shows it.", 28),
                          gap=20),
                      gap=40, align="center"),
        label=L1)

d.slide("l1-pipe", "One pipeline, each step keeps less",
        lambda t: col(flow(t, [("cat", "every line, every log"), ("grep ',SOLD,'", "only the sales"), ("cut -d, -f4", "only the seat"), ("sort -n", "same seats side by side"), ("uniq -d", "seats seen twice")], 290, hot=4),
                      row(art.pipeline_funnel(0.9),
                          col(iline(t, "Chart", "To <b>count</b> the tickets, stop after grep and add <b>wc -l</b>.", 30),
                              iline(t, "Search", "To find the <b>seats sold twice</b>, go all the way to <b>uniq -d</b>.", 30),
                              iline(t, "Warning", "<b>uniq -d</b> only sees copies that are next to each other: <b>sort</b> first.", 30),
                              gap=24),
                          gap=56, align="center"),
                      gap=40),
        label=L1)

d.slide("l1-example", "Worked example, on other data",
        lambda t: row(term(t, ["grep ',SOLD,' example.csv | wc -l", ("out", "3"),
                               "grep ',SOLD,' example.csv | cut -d, -f4", ("out", "12"), ("out", "12"), ("out", "30"),
                               "grep ',SOLD,' example.csv | cut -d, -f4 | sort -n | uniq -d", ("out", "12")], title="student@server: ~/example", size=26),
                      col(stat(t, "3", "tickets sold in the example"), stat(t, "12", "the seat sold twice"), gap=20),
                      gap=48, align="center"),
        note="In the room, read every log: cat logs/*.log logs/.*.log prints them all, the hidden one too.", label=L1)

d.slide("l1-answer", "Your answer, and the usual mistakes",
        lambda t: col(row(panel(t, [row(badge(t, "Chart", 44, 80, True), col(ptitle(t, "Tickets sold in all", 32), para(t, "one number, from every log", size=26), gap=6), gap=24, align="center")], pad=24),
                          panel(t, [row(badge(t, "Search", 44, 80, True), col(ptitle(t, "Seats sold twice", 32), para(t, "the seat numbers, spaces between", size=26), gap=6), gap=24, align="center")], pad=24),
                          gap=28, align="stretch"),
                      row(*[panel(t, [row(badge(t, "Warning", 36, 64), ptitle(t, a, 28, t["ink"]), gap=16, align="center"), para(t, b, size=26), para(t, "<b>Try:</b> " + c, size=26)], pad=24, gap=12) for a, b, c in (
                          ("“the count without one of the files”", "logs/*.log skips the hidden file.", "ls -a logs, then add logs/.*.log"),
                          ("“too high”", "The header or other events were counted.", "grep ',SOLD,' before wc -l"),
                          ("a seat is missing", "uniq -d without sort, or the hidden file.", "sort before uniq -d"))],
                          gap=24, align="stretch"),
                      gap=32),
        label=L1)

# ---- lock 2 ----------------------------------------------------------------
d.opener("l2-open", "LOCK 2 · MISSION PAGE", "Replay the crime", "You are the scheduler. Make two offices sell more tickets than there are seats.")

d.slide("l2-steps", "Two offices, one shared counter, four steps in a loop",
        lambda t: col(row(art.offices_shared(1.0),
                          col(iline(t, "Database", "<b>free_seats</b> is shared: both offices read it and write it.", 28),
                              iline(t, "Users", "<b>left</b> is each office’s own copy.", 28),
                              iline(t, "Play", "Each press of <b>A</b> or <b>B</b> moves that office one step.", 28),
                              gap=20),
                          gap=48, align="center"),
                      flow(t, [("1  read", "left = free_seats"), ("2  check", "left > 0?"), ("3  write", "free_seats = left − 1"), ("4  sell", "a ticket, then back to 1")], 330),
                      gap=36),
        label=L2)

d.slide("l2-race", "A lost update, step by step (2 seats left)",
        lambda t: col(row(lanes(t, [("Office A", [("read 2", 2, "used"), ("check", 2, "used"), (None, 4, "free"), ("write 1", 2, "used"), ("sell", 2, "hot"), (None, 4, "free")]),
                                    ("Office B", [(None, 4, "free"), ("read 2", 2, "used"), ("check", 2, "used"), (None, 4, "free"), ("write 1", 2, "used"), ("sell", 2, "hot")]),
                                    ("free_seats", [("2", 2, "free"), ("2", 2, "free"), ("2", 2, "free"), ("2", 2, "free"), ("1", 2, "free"), ("1", 2, "free"), ("1", 2, "free"), ("1", 2, "free")])],
                                unit=56, label_w=200),
                          col(stat(t, "2", "tickets sold"), stat(t, "1", "seat used"), gap=16),
                          gap=48, align="center"),
                      iline(t, "Activity", "Both offices read 2 before either writes. Both sell, but free_seats goes down only once. Do that on the last seat and the hall is oversold.", 30),
                      gap=36),
        label=L2)

d.slide("l2-mark", "Then mark the critical section",
        lambda t: row(listing(t, ["while (1) {",
                                  "    int left = free_seats;       /* 1. read  */",
                                  "    if (left <= 0) break;        /* 2. check */",
                                  "    usleep(100);                 /* 3. print the ticket */",
                                  "    free_seats = left - 1;       /* 4. write */",
                                  "    o->sold++;                   /* 5. this office's count */",
                                  "    usleep(500);                 /* 6. next customer */",
                                  "}"], title="seatbot.c: box_office", size=26),
                      col(iline(t, "CheckCircle", "Tick every line that must run with <b>no other office in between</b>.", 28),
                          iline(t, "Search", "Ask of each line: does it touch <b>free_seats</b>, or sit between its read and its write?", 28),
                          iline(t, "Verified", "<b>Check lock 2</b>: the server replays your order and reads your ticks.", 28),
                          gap=24),
                      gap=40, align="center"),
        label=L2)

# ---- lock 3 ----------------------------------------------------------------
d.opener("l3-open", "LOCK 3 · TERMINAL", "Break it for real", "Swap seats now: the Navigator types for Locks 3 and 4.")

d.slide("l3-run", "Build it as in Lab 5, run it three times",
        lambda t: row(term(t, ["cat -n seatbot.c",
                               "gcc -Wall -Wextra -pthread seatbot.c -o seatbot",
                               "./seatbot", ("out", "A sold 31, B sold 27: 58 tickets for 50 seats -> OVERSOLD by 8"),
                               "./seatbot", ("out", "A sold 29, B sold 30: 59 tickets for 50 seats -> OVERSOLD by 9"),
                               "cat sales.log"], size=26),
                      col(row(art.hall(0.75), stat(t, "58", "tickets for 50 seats"), gap=24, align="center"),
                          iline(t, "Tool", "No output from gcc means it built.", 28),
                          iline(t, "Activity", "The numbers change each run: the threads take turns differently.", 28),
                          iline(t, "Verified", "<b>Check lock 3</b>: the server reads your sales.log.", 28),
                          gap=20),
                      gap=40, align="center"),
        note="Example output: your hall has its own number of seats.", label=L3)

# ---- lock 4 ----------------------------------------------------------------
d.opener("l4-open", "LOCK 4 · TERMINAL", "Fix it with a mutex", "Only one office at a time may run the critical section.")

d.slide("l4-pattern", "The pattern, on other code: a bank withdrawal",
        lambda t: row(listing(t, ["pthread_mutex_lock(&m);        /* enter: wait if taken */",
                                  "int b = balance;               /* read  */",
                                  "if (b < amount) {              /* check */",
                                  "    pthread_mutex_unlock(&m);  /* leaving early? unlock! */",
                                  "    return 0;",
                                  "}",
                                  "balance = b - amount;          /* write */",
                                  "pthread_mutex_unlock(&m);      /* leave */"], title="bank.c (an example)", size=26, hot=(0, 3, 7)),
                      col(art.gate(0.9),
                          iline(t, "Lock", "<b>lock</b> waits until no other thread holds m, then takes it.", 28),
                          iline(t, "Key", "<b>unlock</b> gives it back.", 28),
                          iline(t, "Warning", "<b>Every way out</b> unlocks, the early return too.", 28),
                          gap=18),
                      gap=40, align="center"),
        label=L4)

d.slide("l4-steps", "In seatbot.c",
        lambda t: row(col(*[row(num(t, i, 56), para(t, x, size=28), gap=20, align="center") for i, x in enumerate((
                              "<b>nano seatbot.c</b>. The mutex m is already declared at the top.",
                              "Lock just before line 1, the read.",
                              "Unlock right after line 4, the write. Lines 5 and 6 stay outside.",
                              "The break leaves too: unlock just before it (it needs braces).",
                              "Save and leave: Ctrl+O, Enter, Ctrl+X. Build, run: every line ends in OK.",
                              "Press <b>Check lock 4</b>."), 1)], gap=18, flex=3),
                      panel(t, [row(badge(t, "Verified", 44, 80, True), ptitle(t, "The server runs it 20 times", 30), gap=20, align="center")] +
                            [row(f'<x-icon name="CheckCircle" style="color:{t["accent"]};width:36px;height:36px"></x-icon>', para(t, x, size=26), gap=14, align="center") for x in (
                                "builds with no warning", "never hangs", "never oversells", "sells every seat", "both offices sell", "with your seats, 30 and 80")],
                            pad=28, gap=14, flex=2),
                      gap=48, align="stretch"),
        label=L4)

d.slide("l4-mistakes", "If the check says no",
        lambda t: grid(*[panel(t, [row(badge(t, "Warning", 40, 72), ptitle(t, a, 30, t["ink"]), gap=20, align="center"), para(t, b, size=28), iline(t, "Wrench", c, 28)], pad=26, gap=14) for a, b, c in (
                           ("A run never finished", "The break leaves with the mutex still locked.", "Unlock before break."),
                           ("Still OVERSOLD", "The lock starts after the read, or the unlock comes before the write.", "Lock before line 1, unlock after line 4."),
                           ("One office sold every seat", "The lock is too big: it covers line 6, or the whole loop.", "Keep lines 5 and 6 outside."),
                           ("gcc gives a warning", "A typo, or a missing ; or brace.", "Read gcc’s first line, fix that, build again."))],
                       cols=2),
        label=L4)

# ---- after the escape --------------------------------------------------------
d.opener("bonus-open", "AFTER THE ESCAPE", "The bonus room", "Three short experiments in your folder, 5 XP each. The server checks your answer.")

d.slide("bonus", "Three experiments",
        lambda t: row(card(t, "A lock too big", "Copy to big.c, lock the whole loop. One office sells every seat: correct, but nothing runs at the same time.", label="BONUS 1", icon_name="Lock", pad=30, title_size=32),
                      card(t, "The forgotten unlock", "Copy to forgot.c, delete the unlock before break. It never ends: Ctrl+C sends SIGINT (Lab 5).", label="BONUS 2", icon_name="Key", pad=30, title_size=32),
                      card(t, "Two locks, opposite order", "bonus/twolocks.c deadlocks. Stop it with jobs and kill %1. Which lock order fixes it?", label="BONUS 3", icon_name="Link", pad=30, title_size=32),
                      gap=32, align="stretch"),
        note="Bonus 3 leads into deadlock: a cycle of threads, each holding one lock and waiting for the next.")

d.slide("scoring", "XP and the escape board",
        lambda t: row(col(row(stat(t, "10", "each lock (11, no hint)", "Lock"), stat(t, "20", "escaping (22)", "Star"), gap=20),
                          row(stat(t, "5", "each bonus question", "Lightbulb"), stat(t, "+2", "minutes a hint, on the board", "Clock"), gap=20),
                          para(t, "XP for every member. A hint keeps 90%, two keep 70% of that lock. Speed earns no XP: it only orders the board.", size=26),
                          gap=16, flex=3),
                      panel(t, [art.board(1.0), ptitle(t, "The escape board"), para(t, "On the projector, team names only. Most locks first, then the shortest time.", size=28)], pad=28, flex=2, center=True),
                      gap=40, align="stretch"))

d.close([("Logs are evidence", "A pipeline of small commands answers a big question: grep, cut, sort, uniq -d, wc -l."),
         ("A race needs an interleaving", "Two threads read the same value before either writes it back."),
         ("The critical section", "From reading the shared value until writing it back, one thread at a time."),
         ("Every exit unlocks", "A mutex left locked freezes the other thread. Keep the lock small, but whole.")],
        "chapter 6, Synchronization Tools (the critical-section problem, mutex locks)",
        ("Lab 8: secure scripts, races and file locking", "The same race between two scripts on one file, fixed with flock."))

ORDER = list(S)

SECTIONS = {
    "s1": {"description": "Cover, what you will be able to do, and the story.", "start": "cover"},
    "s2": {"description": "How it works: the four locks, teams and roles, getting in, the screens and the rules.", "start": "locks"},
    "s3": {"description": "Lock 1: the logs, the pipeline, a worked example on other data, the answer and the usual mistakes.", "start": "l1-open"},
    "s4": {"description": "Lock 2: the four steps, a lost update step by step, the critical section.", "start": "l2-open"},
    "s5": {"description": "Lock 3: build and run SeatBot.", "start": "l3-open"},
    "s6": {"description": "Lock 4: the mutex pattern, the steps in seatbot.c and what the check says.", "start": "l4-open"},
    "s7": {"description": "The bonus room, XP and the escape board, takeaways.", "start": "bonus-open"},
}

if __name__ == "__main__":
    d.build(HERE, TITLE, CREATED_AT, SECTIONS)
