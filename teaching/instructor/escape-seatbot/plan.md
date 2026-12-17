# Instructor plan — SeatBot Oversold (escape room, 30 minutes)

**Public repository notice:** this plan is public. The answers are not in it: each team's logs, seat count and Lock 2 values come from the Operator's account, and the checks live in the private quest file on the server.

A quiz room played by teams: two students (three at most), or one alone. It covers Linux commands (Labs 1, 2 and 4), the critical section (the synchronization lecture) and a pthread mutex in C (Lab 5's `gcc -pthread`). Students have done Labs 1 to 5: no scripts and no permissions are needed. The walkthrough deck is `lectures/files/Converted Slides/Labs/Operating Systems — SeatBot Oversold.pdf` (27 slides, built from `lectures/files/decks/escape-seatbot/gen.py`).

| Lock | Students | Checked by |
|---|---|---|
| 1 Find the evidence | count the SOLD lines of every CSV log (one is hidden) and list the seats sold twice | the typed answer |
| 2 Replay the crime | press A and B to make two offices oversell, then tick the critical section (lines 1 to 4) | the order is replayed on the server |
| 3 Break it for real | build `seatbot.c` with `gcc -Wall -Wextra -pthread` and run it until `sales.log` shows OVERSOLD | the runner reads `sales.log` |
| 4 Fix it | `pthread_mutex_lock(&m)` before the read, unlock after the write and before `break` | the runner builds the file and runs it 20 times |

Then three bonus questions (a lock too big, a forgotten unlock, two locks in opposite order).

## Before class

- On the **quiz board** (`quiz-board.html`), find *SeatBot Oversold* and set its time in **Settings** (or *Open now* for 35 minutes). Times are Phnom Penh time.
- Open the **Escape board** from the same section (button *Escape board ↗*). Project it: it shows team names only. The *names* button adds the students' names for your own screen; switch it off before you project.
- The practice room must be open (no exam running), and the practice `max_sessions` must be at least the number of Operators (one per team).
- Try it once with a test account: Start a team, Enter the room, run `ls -a logs` in the terminal.

## Timetable

| Minutes | Students | You |
|---|---|---|
| 0–3 | Walkthrough slides 1 to 8: the story, the locks, roles, getting in | Project the deck. Say: decide who starts the team, that laptop gets the terminal |
| 3–5 | One student per pair starts a team, the other joins with the code, both enter | Watch the board fill with team names |
| 5–25 | The four locks; swap typists after Lock 2; fast teams go to the bonus room | Switch the projector to the Escape board. Visit teams stuck on the same lock longest |
| 25–30 | Debrief | Ask the questions below |

## What to watch

- **Lock 1, wrong count:** most teams forget the hidden log (`.B-21-late.log`). The page tells them to compare `ls logs` with `ls -a logs`.
- **Lock 2:** teams that press A four times first sell a seat normally; the race needs A to read, then B to read before A writes.
- **Lock 3:** no `sales.log` means they did not run `./seatbot` in `~/practice/escape-seatbot`.
- **Lock 4:** the most common failure is the hang (no unlock before `break`). The second is a lock that covers line 6, so one office sells every seat.
- The terminal check of a team runs at most every 10 seconds.

## Debrief (5 minutes)

1. Lock 2: "Both offices read the same number. Which line made the oversell possible?" (the read happens before the other office writes).
2. Lock 4: "Why did the program hang when you forgot one unlock?" (the other office waits forever in `pthread_mutex_lock`, and `main` in `pthread_join`).
3. "A lock around the whole loop is correct. Why is it still wrong?" (nothing runs at the same time any more).
4. Bonus 3 leads to deadlock and lock ordering (Lab 9).

## Scoring

XP for every member: 10 a lock (11 with no hint), 20 for escaping (22), 5 a bonus question. One hint keeps 90% of that lock, two keep 70%; a team of one gets a third hint (40%). On the board each hint adds 2 minutes. Speed earns no XP. After the room closes, an optional late window pays half.

## Fallback

If the course server is down, the public page (`lectures/visualizations/seatbot-escape.html`) still explains the room and lets students play Lock 2 without XP. The terminal locks need the server.
