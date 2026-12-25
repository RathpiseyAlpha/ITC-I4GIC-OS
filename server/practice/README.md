# Practice Linux Commands: runbook

Students solve short scenarios in a real shell on the course server, in the exam room's web terminal, for XP, a rank,
badges and a small capped bonus. The plan and the rules are in
[teaching/PRACTICE-SCENARIOS-PLAN.md](../../teaching/PRACTICE-SCENARIOS-PLAN.md); this file is how it runs.

## The pieces

| Piece | Where | Runs as |
|---|---|---|
| Student page | `practice.html`, `app/practice/practice.js`, `app/practice/practice.css` | the browser |
| Instructor page | `practice-board.html`, `app/practice/practice-admin.js` | the browser (admin login) |
| API routes | `app/server/app.py`, `/api/practice/*` and `/api/admin/practice/*` | the API service (the staff account) |
| Terminal | `server/examroom/gateway.py`: a ticket with `x = "practice"` opens `~/practice/<scenario>/` in tmux session `practice-<scenario>` | `examgw`, then SSH as the student |
| Runner | `runner.py`, service `itc-os-practice`, socket `/run/itc-os-practice/runner.sock` (group `itc-exam`) | root |
| Collector | `collect.py`: the student's side of a setup or a check | the student (`runuser`, `env -i`, `python3 -I -S`, a systemd scope with limits) |
| Rules | `practice.py`: catalogue, values, XP, ranks, badges, ledger, bonus | imported by the API and the runner |
| Scenarios | `scenarios/*.py` (Easy to Hard, public), `private/*.py` (Super challenges, git-ignored) | the runner (root) judges; the API reads `META`, `brief` and `hints` |
| Data | `/srv/practice/`: `ledger.jsonl`, `runs/<user>.json`, `profiles.json`, `bonus.json`, `settings.json` | written by the API |
| Recordings | `/srv/exam/rec/<user>/practice/<scenario>/*.cast`, events and the wait lock in `/srv/exam/rec/<user>/practice/` | the gateway; casts older than 14 days are removed |

**One login: the portal's.** The practice page, the exam room and both boards use the portal's sign-in (the same
browser tab). Without one they send the student to `index.html?next=<page>`, the portal's own login page, which
comes back after a successful login. Only the exam room inside Safe Exam Browser keeps its own small login form,
because SEB opens it directly and blocks the portal's other sites.

**Who is trusted.** A check never runs through the student's login shell, so `~/.bashrc` cannot fake it. The runner
starts the collector as the student; the collector makes itself non-dumpable, says `ready`, receives the request,
and sends back plain data: the workspace tree (names, modes, inodes, link targets, small files' text), the student's
processes, and the output of the student's script on given inputs. The scenario's `checks` then judge that data as
root, inside the runner. Only the API writes the ledger, and only from a runner result, under a file lock, so a
double-clicked Check awards XP once.

**An exam closes practice.** While an exam is open (or its time is up but it is not closed), the API refuses practice
and the gateway ends practice sessions within 10 seconds. Practice runs in its own tmux server (`itcexam-practice`),
and `examctl open` ends it for every student and kills their processes whose working folder is under `~/practice/`
(the night shift, the zombie farm, leftover sleeps), so nothing from practice runs during the exam. The practice room
never reads `exam.json`'s lock settings.

## Install (part of `examctl install`)

```sh
# the Super challenges are not in git: copy them first, from the instructor's machine
scp server/practice/private/*_super.py USER@SERVER:ITC-I4GIC-OS/server/practice/private/
scp -r server/practice/drills USER@SERVER:ITC-I4GIC-OS/server/practice/   # the roadmap's drills are not in git either (hints and checks give the answers)
sudo python3 server/examroom/examctl.py install --staff pisey --origin https://rathpiseyalpha.github.io \
     --roster /home/pisey/ITC-I4GIC-OS/app/server/roster.json [--practice-url wss://api-os.rathpisey.site/term]
```

It copies the practice files to `/opt/itc-os-exam/practice/` (`private/` as `0640 root:itc-exam`), writes
`/etc/itc-os-exam/practice.json` (the gateway address and the roster), creates `practice.key` (the key for hidden
inputs, root only) and `/srv/practice/` (`2750 pisey:itc-exam`), and starts `itc-os-practice.service`.
`--no-practice` leaves it all out. The gateway key for each student (`examctl keys`) is the same as for the exam.

Then turn on the portal link: `features.practice: true` in `app/js/config.js`, and raise `config.js?v=N` in the pages.

Check it: `systemctl status itc-os-practice`, and the practice board (`practice-board.html`) shows "runner running".

## Adding a scenario

One file in `scenarios/` (or `private/` for a Super challenge), named after its id:

| Part | What it is |
|---|---|
| `META` | `id` (`track-level`), `track`, `level` (`easy`, `medium`, `hard`, `super`), `title`, `learn`; `xp` and `minutes` default by level |
| `values(pick)` | personal values; `pick(label, n)` is the pilot labs' picker, seeded by the student, the scenario and the attempt |
| `fixture(v)` | `{"dirs": [...], "files": {path: text or {"t": text, "m": mode, "age": days} or {"l": target} or {"h": other path}}}`; `{ROOT}` in a link target is the workspace |
| `brief(v)` | blocks: `{"p": text}`, `{"ol": [items]}`, `{"pre": text}`; `` `code` `` and `**bold**` work |
| `hints(v)` | three hints, from a nudge to the commands (none for a Super challenge) |
| `collect(v, hidden)` | what to bring back: `tree`, `texts` (only these files' text), `procs`, `again` (a second look after a few seconds), `runs` (the student's script on given inputs) |
| `checks(data, v, hidden, info)` | a list of `kit.ck(id, label, ok, why)`; `why` points at the problem without giving the answer |
| `hidden(v, hpick)` | Super challenges: the hidden inputs, drawn with the root-only key, new for each attempt |

`kit.py` has the helpers (`Tree`, `ck`, `distinct`, `procs_matching`, `zombies`). A new file is picked up without a
restart; the board lists files that fail to load.

## Tests (Linux or WSL, no root)

`test_practice.py` holds working solutions to every public scenario, so it is git-ignored like `test_examroom.py`;
`private/test_super.py` too.

```sh
python3 server/practice/test_practice.py            # rules, the 12 public scenarios, the gateway room, the API
python3 server/practice/private/test_super.py       # the 4 Super challenges (private, like the checkers)
python3 server/examroom/test_examroom.py            # the exam room is unchanged
python3 server/examroom/devstack.py --phase sealed  # local preview: practice.html and practice-board.html
```

The tests use a development runner (`runner.py --dev`), which runs the collector as you, without `runuser` or a
systemd scope. The root path (`runuser`, `systemd-run`, the socket's group) is only exercised on the server.

## Linux skill roadmap: the engine (build step 1, 2026-11-24)

Plan: `teaching/SKILL-ROADMAP-PLAN.md`. Built so far, tested in WSL (`python3 test_roadmap.py`, plus the whole of
`test_practice.py`); no drills, no quizzes, no page and no API route yet.

- `drillkit.py`: `D(...)` describes a drill and turns into an object shaped like a scenario module; `S(...)` is a
  guided step (lesson line, task, the ids of the checks that decide it, optional hint). A guided drill must declare its
  checks (`checks=[(id, label)]`): every declared check is always reported with a stable id, so steps cannot point at the
  wrong check. Drill files live in `drills/*.py` (`DRILLS = [D(...)]`).
- `practice.py`: `STAGES`, `SKILLS` (57), `drills()`, `exercise(sid)`, `all_metas()`, `steps_of()`, `step_progress()`,
  `stage_badges()`, `skills_summary()`. `catalog()`, `metas()`, `LEVELS`, `LEVEL_NAME` and `TRACK_IDS` still mean the
  scenarios only, so the API is unchanged; step 5 of the plan moves it to `all_metas()`. A drill is 15 XP and 5 minutes,
  a quiz 10 XP and 5 minutes (`BASE_XP`, `MINUTES`); a drill or quiz played again earns no XP; a quiz never adds a skill.
- `collect.py` (runs as the student): read-only facts named in the request (`kernel`, `cpus`, `memtotal_kib`,
  `osrelease`, `pid1`, `ports`, `account`, `owner:<path>`, `mount:<path>|~`, `package:<path>`; a path must be in
  `FACT_PATHS`), a process's `nice` and `sigign`/`sigcgt`, and `.tar.gz` listing without extraction (size, member and
  decompressed-byte limits, `O_NOFOLLOW`).
- `runner.py` sets up and checks drills like scenarios; `examctl install` copies `drillkit.py` and `drills/*.py`
  (public, like the Easy to Hard scenarios). Quiz keys will go in `private/quizzes/`, which `examctl` does not copy yet
  (its `private/*.py` copy is not recursive): add that in build step 2.

## Linux skill roadmap: the quiz engine (build step 2, 2026-11-24)

`quizzes.py`, tested by `test_quizzes.py` (its own sample quizzes; run with `test_roadmap.py` and `test_practice.py`).
No questions yet (steps 3 and 4 write them) and no page or API route (step 5).

- **A quiz file** is `server/practice/private/quizzes/*.py` (git-ignored: it holds the keys): `QUIZZES = [Quiz(id, stage,
  title, learn, questions=[Q(id, skill, variants)], n=5)]`. A variant is `{"q", "right", "wrong": [3 or more]}` or a
  function of `pick` that builds one from the student's personal values. The loader refuses a quiz with a skill of
  another stage, fewer than three wrong choices, a right choice that is also wrong, repeated choices, a duplicate id,
  `n` larger than the questions, or a variant function that fails on any of eight different pickers.
- **Draw.** `draw(quiz, user, attempt)` is recomputed from the student and the attempt each time, so nothing is stored,
  a reload shows the same questions, and a new attempt draws other variants and shuffles the choices (a to d) again.
  `public(draw)` is all the page gets: no key, no skill.
- **Grade.** `grade()` gives the score, pass or fail (80% rounded up: 4 of 5) and the skills to review. It never says
  which choice was right and no question is marked as you go, so the key cannot be found by trying choices.
- **Hint.** One per quiz: `use_hint()` takes two wrong choices away from the question the student is on (asking again
  for the same question is free; a second question is refused).
- **Attempts.** `begin()`, `use_hint()`, `submit()` and `state()` work on a run record the API stores: a 5-minute
  countdown, the one hint, and a 30-second wait after a fail (also after a failed revision attempt). A student who passed
  may play again at once, for no XP. `clear_entry()` is the ledger line of a pass; `practice.standings()` pays the first
  pass only (10 XP, 9 with the hint, half when late) and a quiz never adds a skill.
- **Keys and the API.** The API process reads the quiz files in `/opt/itc-os-exam/practice/private/quizzes/` (root:itc-exam,
  folder 0750, files 0640, copied by `examctl install`), the same trust as the Super challenges' checkers, which it also
  loads. Students cannot read the folder.

## Linux skill roadmap: stages 1 and 2 (build step 3, 2026-11-24)

24 guided drills and 6 quizzes (30 questions), tested in WSL by `test_drills.py` (git-ignored: it holds every solution).

- `drills/stage1_shell.py` (Shell basics, 12) and `drills/stage2_text.py` (Text and pipelines, 12). Each has a lesson
  line and a task per step, two hints, personal values (all but "Where am I?"), and declared checks. `test_drills.py` sets
  up each drill, checks that the fresh workspace fails with a reason for every failed check and the declared ids, solves
  it with real shell commands, checks that it passes with the same ids and all steps done, and tries 27 wrong answers a
  student is likely to type (a copy for a move, `rm -rf old*` that also removes the file to keep, `*.conf*` that also matches
  `.conf.bak`, an `uniq` without `sort`, and so on).
- `private/quizzes/stage1.py` and `stage2.py` (git-ignored): three quizzes per stage, five questions each, two variants
  each (60 variants), two of them built from the student's personal values. Drafted by Claude: **the instructor reviews
  every question before it goes on the server.**
- `Silence the errors` cannot see a screen, so `./scan` writes a note (`.scan-last`) of where its two outputs went in the
  last run (`readlink /proc/$$/fd/1` and `/2`), and the check reads it: results into `found.txt`, errors into `/dev/null`.
- The collector now also returns `realroot` (the workspace's real path), for "Where am I?".
- Not looked at in the practice page: there is no Roadmap tab yet (step 5).

## Linux skill roadmap: stages 3 to 6 (build step 4, 2026-11-24)

33 more drills and 12 more quizzes (60 questions), so the whole roadmap is now written: 57 drills and 18 quizzes (90 questions,
180 variants). Tested in WSL by `test_drills.py` (git-ignored): 465 checks, every drill solved with real commands, 74 wrong answers
rejected, every remix solved with its own values, and the end-to-end XP of the whole roadmap.

- `drills/stage3_perms.py` (8), `stage4_procs.py` (8), `stage5_script.py` (10), `stage6_insight.py` (7).
- **Guidance by stage.** Stages 1 and 2: guided steps. Stages 3 and 4: one step with a lesson line, one Check. Stages 5 and 6:
  goal only (no steps). Ten drills are read-only (they only look at the system); "Biggest folder" works on a folder it is given.
- **Stage 3** judges modes (`octal`, `symbolic`, `umask`, `shared`), the account (`identity`) and fixed facts about a few system
  paths (`owner`, `setuid`: the collector reads them; the student cannot change anything outside `~/practice/`).
- **Stage 4** judges the student's own processes (`procs`: pid, parent, state, command line, niceness, the signals each ignores).
  Background programs are started from `~/practice/`, so `examctl open` stops them before an exam. The drills' scripts write a log
  line when they get a signal, so "stop it with kill's default signal" and "ended by the right signal" are things a check can see.
- **Stage 5** judges a script by running it: `runs` in the collector request starts `bash SCRIPT ARGS` in a copy of the workspace
  (with temporary folders for the files it works on), as the student, and the check reads the output, the exit status and the
  folders afterwards. Some inputs are not shown in the task. `tar` is checked by listing the archive (nothing is extracted).
- **Stage 6** compares the student's answer with the real values the collector reads (`mount`, `memtotal_kib`, `osrelease`, `ports`,
  `package`, `account`). These are the same for every student, except where a drill draws a path.
- The collector's facts gained `cpus_listed`; stage 4 and 6 drills rely on `procs`, `nice`, `sigign`, `facts`, `runs` and `tars`.
- **Whole roadmap:** 57 x 16 + 18 x 10 = 1 092 XP (Power user; Operator is 1 200), all 57 skills, six stage badges and the Linux
  Journeyman. The scenarios are the way to the higher ranks.

## Linux skill roadmap: the page, the API and the board (build step 5, 2026-11-24)

Tested in WSL by `test_roadmap_api.py` (a temporary copy of the app, the development runner and sample quizzes) and by looking at
the page in a browser against a local stack. Not deployed, and not tried with the real gateway terminal.

- **The API (app/server/app.py).** A drill goes through the same routes as a scenario (`scenario`, `start`, `ticket`, `check`, `hint`,
  `reset`, `remix`, `replays`): `_practice_scenario()` now finds a drill too. The reply says `kind: drill`, two hints, the stage and skills,
  and the `steps` (without lesson lines on a remix); a Check on a guided drill returns `progress` (which step is current); an award names
  the new skills. XP, ranks, skills and badges are computed from `prac.all_metas()`; the scenarios' map still uses `prac.metas()`.
  New: `GET /api/practice/quiz?id=`, `POST /api/practice/quiz/start`, `/quiz/hint` and `/quiz/submit` (the key never leaves the server:
  the reply has the questions and four choices, and after Submit only the score and the skills to review). A quiz's run record sits in
  `runs/<user>.json` under its id, with the attempt, the countdown, the hint, the wait and `leaves` (see below).
  `home` carries `roadmap` (six stages with drills, quizzes and skills, the skill tags and `journeyman`), and the profile `skills`.
  The instructor's `overview` carries `roadmap` rows (with "stuck on step N" for guided drills), `stages` and `skills_total`, and the
  students' skill counts; the CSV export counts drill and quiz XP.
- **The page (practice.html, app/practice/practice.js and .css).** Two tabs above the map: **Scenarios** and **Roadmap** (remembered for
  the visit). The Roadmap has a card for each stage with its badge, progress bar, skill tags (green when acquired; a click lists the
  exercises that train it) and its drill and quiz tiles. A drill opens in the practice room like a scenario, with its steps in the task
  panel (the current step open, the next ones closed, a hint labelled with its step). A quiz has its own screen: one question at a
  time, four choices, answers kept in the page until Submit, the one hint (confirmed first), and a result screen with the score,
  the skills to review and the wait before the next attempt.
- **The quiz lock** (superseded the same day by "Quiz lock through the gateway" below; kept here only as history): the first build had
  a fullscreen cover and a counted `leaves`, with nothing on the server.
- **The board (practice-board.html, practice-admin.js).** A **Roadmap** tab lists every drill and quiz by stage (kind, XP, started,
  cleared, median time, hints and checks per clear, and "stuck on step"), and the Students tab has a Skills column.
- `examctl install` now also copies `quizzes.py`.

## Linux skill roadmap: skill tags and steps on the scenarios (build step 6, 2026-11-24)

The roadmap is now complete in code. Tested in WSL by `test_drills.py scenarios` and `test_roadmap_api.py`.

- **Skill tags.** Each of the 16 scenarios has `META["skills"]` (12 public, 4 private Super challenges). A clear acquires them like a
  drill's. They show on the scenario's tile, in its intro card, in the Roadmap's skill tags (a click lists drills, quizzes and scenarios
  that train the skill), and in the clear dialog ("New skill: ...").
- **Steps.** The 8 Easy and Medium scenarios have a `steps(v, remix=False)` function (see `kit.guided`), so the practice room shows them
  one step at a time like a guided drill: Easy has up to three steps that name the commands, Medium one or two that say what to reach.
  Hard and the Super challenges stay goal only. A step names checks the scenario always reports; a test checks that the steps name
  every check once, that a fresh workspace is on step 1 and that a solved one has every step done. A remix has no lesson lines.
- **Counts of steps:** links-easy 3, links-medium 1, paths-easy 1, paths-medium 2, pipes-easy 2, pipes-medium 1, processes-easy 2,
  processes-medium 2. A check that already passes on a fresh workspace (such as "the originals are still there") is put in the same
  step as an action, never in a step of its own, so a step never shows as done before the student has done anything.
- **The board** shows "stuck on step N" in the Scenarios tab too, and the numbers of guided scenarios.

## Linux skill roadmap: quiz lock through the gateway (2026-11-24)

A quiz is now locked on the server, the way the shell is, by a **quiz session** in the gateway and a **gate** in the API.

- **Gateway** (`server/examroom/gateway.py`). `POST /api/practice/quiz/ticket` signs a practice ticket with `k = "quiz"`. The gateway opens
  a session with no shell, no recording and no place in the queue (the `max_sessions` cap counts shells only). It keeps the page's
  events, the practice room's **wait lock** (the same `rec/<user>/practice/lock.json` as the shell: leaving fullscreen starts a wait of
  30 s that doubles each time that day, up to 5 minutes, shared across drills, scenarios and quizzes) and a heartbeat:
  `rec/<user>/practice/status.json` with `kind: "quiz"`, the quiz id and the attempt, refreshed every 5 s. A reload (a new "start" without
  the "stop" of a proper exit) locks with the reason `restart`. An exam that opens ends quiz sockets within 10 s like the shells. A quiz
  socket replaces a drill's shell socket of the same student (one practice page is connected at a time) and the other way round.
- **API gate** (`_quiz_gate` in `app/server/app.py`). A quiz has no typed input to drop, so the API holds things back: the questions
  (`GET /api/practice/quiz`), the hint and the submit are refused (423) unless this attempt has a live socket (status `kind` quiz, this quiz,
  this attempt, seen in the last 15 s) and the practice lock is **off**. A finished wait does not count as off: the gateway releases the
  lock when the page, back in fullscreen, asks. `Start` therefore returns no questions; the page connects, then asks for them.
- **Page** (`practice.js`). After Start the page opens the socket, sends `start`, and fetches the questions once connected. Leaving
  fullscreen sends `fs_exit`; the gateway answers with the wait and the page **drops the questions** (and asks again after "unlocked"),
  so nothing stays in the page's memory while locked. A browser that refuses fullscreen is locked with its own reason. "← roadmap" and
  Submit send `stop` (a proper exit, so coming back is not a reload). A lost connection shows "offline: reconnecting", disables Submit
  and retries with a back-off; the answers are kept in the tab.
- **What it is, and is not.** Like the shell's lock it depends on the page reporting fullscreen exits, so it deters and records; it does
  not stop a second device. What is checked on the server: no questions, hint or submit without a live socket for that attempt (a plain
  `fetch` from the console is refused), no answers during a wait, reloads and reconnects lock, and the wait doubles across the whole
  practice room. The board's Live list shows a student in a quiz with the quiz id as the scenario.
- Tests: `test_practice.py gateway` (quiz session: no shell or recording, status, lock, reload, stop, no queue place, exam ends it) and
  `test_roadmap_api.py` (the gate: no socket, other attempt, other quiz, a shell session, a stale or closed socket, locked, wait over but
  not released). Also tried in the browser against a local gateway (the pane refuses fullscreen, which gave the `fs_refused` lock and its
  doubling 8, 16, 32 s).

## Individual tests in Quiz Rooms

From **Quiz Board → Create test**, choose the private bank, review the sample paper, and set the window in
Phnom Penh time. Choose a fixed variant to preview it or leave random assignment enabled. Set the minutes and
marks per question, then schedule. A new session gives everyone a fresh attempt.

Under **Questions**, choose how many questions of each type the paper has (0 to 3) and the marks for each one. 0 leaves
the type out. The first question of a type is the variant's own. The others come from the next variants, without
repeats (`testrooms.pools`), so a bank needs no change. **Monitor & mark → Edit questions** changes the counts and
marks until the first student starts. The duration does not change with the number of questions: set it yourself.

Open **Monitor & mark → Edit schedule** to change the opening time before the first student starts.
You can change the closing time and duration until the room closes. Duration is measured from each student's
original start. Shortening the test can end attempts immediately. Review the warning before saving.

During a test, **Extend time** adds the chosen number of minutes to both the per-student duration and the
closing time. Pick +5, +10, +15 or enter a custom amount, then select **Apply extension**. The total duration
can be up to 240 minutes. Active timers refresh automatically within a few seconds. New attempts get the updated
duration. Submitted and expired attempts stay final. **Close now** ends all active attempts immediately.

Students use **Quiz Rooms → View test → Start test**. The timer begins when the server first admits the
student through the fullscreen quiz gateway. Each attempt ends at the earlier of its own deadline and room
close. Reopening the page resumes the same attempt. The gateway's practice lock and wait apply. Only answers
saved by the server before the deadline count. The interface shows save status and asks before final submission.

Fields with `options` are answered with tiles (`app/quiz/test-answers.js`): drag, tap or keyboard. Fields labelled
`Gap N` drop into the `[N]` markers of the code, a question whose fields all share the same two options becomes two boxes,
and any other list becomes a slot. The stored answer is still the option's text. Fields without options are typed.

Use **Monitor & mark** to follow the roster. Open a finished paper to grade its written responses and leave
feedback. Each objective field has equal weight within its question. Automatic question scores are rounded to
two decimals. Blank responses earn zero. Written marks use half-point steps. **Release results** is available
after closing and completing all written marking. Release freezes the marks and shows each student their own
paper, explanations and feedback. Avoid releasing a paper while another group is still using the same questions.
Test scores are separate from practice XP and do not change course grade weights.

### Installation and storage

First run `python3 server/practice/check_tests.py`: it checks the shape of every bank (typed answers are whole numbers or
one word, choices hold their answer, gaps match the program, at least three different questions of a type) and that no
question uses the data of a graded class activity. `check_tests.py NAME --show 1` prints a variant with its answers. That
an answer is the only right one is the work of the bank's own solver, `private/test_<bank>.py`.

Copy the private question banks (`server/practice/private/tests/*.py`) to the same location in the
server checkout over the course's private transfer channel. Git deliberately excludes this folder. Keep it off
static hosting. Update the server before the pages: an older server ignores the question counts. Use the existing practice-enabled `examctl install` configuration and restart the presence API.
The installer copies `testrooms.py` and installs private banks under `/opt/itc-os-exam/practice/private/tests`
with the same restricted permissions as game keys. Publish the updated portal assets including `quiz-test.html`.
The quiz gateway and roster are shared with the games.

Each session snapshots all variants under `/srv/practice/tests/<id>/`, together with session metadata and a
versioned JSON answer record per student. Protect this directory as assessment data. There is no background
timer job. The API derives expiration from the server clock on every read and rejects late writes. A new bank
defines TITLE, MINUTES, FORMS and paper(index) for zero-based variants. Questions have title, prompt,
code (a program or the data), marks, explain, and fields. Each field has a label and either an answer with optional choices in options,
or a single written field per written question.

Run `python3 server/practice/test_testrooms.py` in Linux or WSL. It uses an isolated test roster and sample bank.

## Lecture quests: the quiz rooms (2026-12-16)

A lecture topic's puzzle game (first: `lectures/visualizations/semaphore-quest.html`, Topic 7) played for XP. The quiz rooms have
their own pages, apart from the practice room: **`quiz-rooms.html`** for students and **`quiz-board.html`** for the instructor
(both in the portal's menus, and linked from the practice page and the practice board). Their XP still goes to the practice
ledger, so it counts on the practice boards and ranks.

- **Public page** (no `?room`): every level's **Watch** example, and the Try and Solve stages **anonymously** (checked in the
  browser by `quest-engine.js`; no name, no XP, nothing stored). `quest-levels.js` carries no answers for Try and Solve.
- **Quiz rooms page** (`quiz-rooms.html`): one card per room with its state (open, half XP, opens soon, closed, no session),
  its opening and closing times, a countdown from the server's clock, and the student's progress (cleared, stars). **Enter the
  room** appears only while it is open. The page asks again every 30 seconds and when a countdown ends.
- **Class room** (`semaphore-quest.html?room=semaphores`): the portal's sign-in (the portal accepts
  `lectures/visualizations/<name>-quest.html?room=<topic>`, `quiz-rooms.html` and `quiz-board.html` as `next`). **Enter the
  room** goes full screen and opens a quiz socket to the gateway (`k = "quiz"`, scenario `quest-<topic>`), so the practice
  room's lock and wait apply. The page asks the API for each stage's puzzle and sends the answer; the API rebuilds the puzzle
  from the student's own values, checks it with `questkit.py` (a Python copy of `quest-engine.js`) and pays XP from the ledger.
  A wrong answer returns the breaking order as process indices; the page replays it with its own engine. The header shows how
  long the room stays open. The page reads the schedule again every 20 seconds: when the room closes (at its time, or early
  from the board) the student is taken out of it, and a room that opens while the page is open lets them in.
- **Schedule.** Each room has its own session, set on the quiz board: **opens at**, **closes at**, and an optional **half XP
  until** (a window after closing in which a solve earns half the XP). Before the opening time and after the closing time (and
  the half-XP window) the API refuses enter, ticket, stage, hint and check (409), on the server's clock. `room_state()` in
  `quests.py` gives `none | scheduled | open | late | closed`. Practice being off, or an exam running, closes the rooms too.
  Times are typed and shown in Phnom Penh time (`app/quiz/quiz-time.js`, UTC+7, whatever the computer's own zone).
- **Files.** `quests.py` (rules: ids, XP, stars, waits, the schedule), `questkit.py` (the checker), `private/quests/<topic>.py`
  (git-ignored: `TOPIC`, `LEVELS`, `make(i, seed)` with the reference answers; `examctl install` copies it to
  `/opt/itc-os-exam/practice/private/quests/`, root:itc-exam 0640). `/srv/practice/quests.json` holds each room's schedule
  (`opens_at`, `closes_at`, `late_until`, who set it and when). Pages: `quiz-rooms.html`, `quiz-board.html`, `app/quiz/`.
- **XP.** Each Try and Solve is an exercise of its own (`quest-<topic>-<level>-try|solve`, level `quest`): 10 and 20 XP with
  the usual hint share (one hint, 90%) and no-hint bonus (+10%), half in the half-XP window. Replays and new values earn
  nothing; stars (no hint, at most one wrong check, fewest tiles) are kept in the run record for the page and the board.
  A wrong check waits 6, 12, 24, then 30 seconds (enforced by the API).
- **Routes.** `GET /api/practice/quests` (every room, its schedule and the student's progress, and the server's `now`),
  `GET /api/practice/quest?topic=`, `POST /api/practice/quest/{enter,leave,ticket,stage,hint,check}`; the instructor:
  `GET /api/admin/practice/quests`, `POST /api/admin/practice/quests/schedule` with `{topic, opens_at, closes_at, late_until}`
  (seconds; checked: closes after opens, the window ends after closing, not all in the past) or `{topic, now: "open", minutes}`,
  `{topic, now: "close"}` (closes an open room now, with no half-XP window; cancels one that has not opened) or
  `{topic, now: "clear"}`. Check and hint also go through `_quiz_gate` (a live socket for this room's attempt, lock off).
- **Board.** `quiz-board.html`, one panel per room: its state and countdown, how many students are in it now, the session form
  (opens, closes, half XP until; Save, Undo, Close now or Cancel, Clear an old session), **Open now for N minutes**, every
  student's try / solve stars per level, and per puzzle: started, solved, wrong checks, hints, the most common mistake. On a
  phone the tables stack, one small grid per row.
- **Tests.** `node tools/test_quest.cjs` (public: examples, empty puzzles, cards); `python3 server/practice/private/test_quests.py`
  (private, WSL: the Python levels draw the same puzzles as the JavaScript ones, every reference answer passes, Python and
  JavaScript give the same verdict and breaking order on every case, and the API: the schedule and its checks, refused before opening and after closing, XP in and after the window, and the board).

## Escape rooms (2026-12-18)

A quiz room played by teams, scheduled on the quiz board like a lecture quest. `escape.py` holds the team rules
(public); a room's content and answers are a private quest file with `TOPIC["kind"] == "escape"`
(`private/quests/seatbot.py`: SeatBot Oversold, four locks on Linux commands, the critical section and a pthread mutex).

- **Teams.** A student starts a team and is its Operator: the terminal is in their account, in
  `~/practice/<WORKSPACE id>` (`escape-seatbot`), made by the runner like a scenario's workspace
  (`practice.exercise` finds it through `escape.workspaces()`; it is on no practice map). Partners join with the
  team's four-letter code (three students at most) and see the Mission page only. A team lives for one quiz-board
  session. Data: `/srv/practice/escape/<topic>.json`.
- **Locks** open in order. Typed answers (Locks 1 and 2, bonus) are checked by the API with a wait after a wrong one;
  the terminal locks (3 and 4) call the runner for the Operator's folder (one check per 10 s). Lock 4's harness builds
  the student's `seatbot.c` with `gcc -Wall -Wextra -pthread` in a temporary copy and runs it 20 times.
- **XP** is paid to every member already in the team when a lock opens (ledger lines carry `team`). Hints are per
  team: two a lock, three for a team of one; each adds 2 minutes on the board.
- **Routes:** `GET /api/practice/escape`, `POST /api/practice/escape/{team,enter,ticket,hint,check}`,
  `GET /api/admin/practice/escape/board` (`escape-board.html`, project it: team names only).
- **Page:** `lectures/visualizations/seatbot-escape.html?room=seatbot` (`seatbot-escape.js`); the public page explains
  the room and lets anyone try Lock 2.
- **Tests:** `python3 server/practice/test_escape.py` (team rules) and, private, `python3 server/practice/private/test_seatbot.py`
  (the logs, the race and Locks 3 and 4 through the real collector with gcc).
- **Deploy:** copy `private/quests/seatbot.py` to the server like the other quests, then `examctl install`
  (it copies `escape.py`), then restart the API.

## Playground rooms (2026-12-24)

A quiz room for one student: small missions, scheduled on the quiz board like a lecture quest. The Permission Playground
has a real terminal; the Deadlock Control Room below is played on the page.
`playground.py` holds the rules; a room's content is a file in `playgrounds/` with `TOPIC["kind"] == "playground"`
(`playgrounds/permissions.py`: the Permission Playground, nine missions on users, groups and `rwx` for Lab 6).

- **These files are public**, unlike the quests in `private/`: the practice version in the browser needs the same missions
  and checks, and each student's values are their own (they come from the practice key). It is practice for XP, not a test.
- **No `sudo`.** Every task is something an ordinary account may do to its own files: `chmod`, `umask`, `find`, and making and
  deleting files. What needs a second account is a question on the page (mission 6).
- **The folder** is `~/practice/play-permissions`, made by the runner like a scenario's workspace. `META["plain_modes"]`
  keeps it free of the staff ACL, because an ACL shows as `+` in `ls -l` and changes the group's letters; `"modes"` in a
  fixture sets the modes of folders last, so that a folder may start without `w` or `x`.
- **Missions** may be done in any order. Terminal missions are checked by the runner, typed answers (1 and 6) by the API, with
  a wait of 6 to 30 s after a wrong one. Three hints a mission keep 90, 70 or 40% of its XP; no hint gives 10% more.
  *Reset the folder* keeps finished missions; *Play again* gives new values and no XP.
- **Data:** the student's `runs.json`, record `quest-<topic>`, key `play`.
- **Routes:** `GET /api/practice/playground?topic=`, `POST /api/practice/playground/{enter,leave,ticket,hint,check,reset,again}`.
- **Page:** `lectures/visualizations/permission-playground.html?room=permissions`. The quiz board shows a table of students
  and missions.
- **Mission board:** `mission-board.html?room=<topic>`, for the projector and for every room of this kind (button *Mission board*
  on the quiz board). One row per student of the current session, by name, and the missions each has done. Its route,
  `GET /api/admin/practice/playground/board?topic=`, sends no hint, wrong check, student ID or account name (two students with one
  name get the last three characters of their ID). The class fits one window; a class too large to read turns pages.
- **Tests:** `python3 server/practice/test_playground.py` (rules, API, and the runner's folder and checks as a plain user)
  and `node tools/test_permissions.cjs` (the browser's Linux against the real one, and page against server).
- **Deploy:** pull, `examctl install` (it copies `playground.py` and `playgrounds/`), then restart the API and the runner.

### Rooms without a terminal (2026-12-24)

A room file without `WORKSPACE` and `FOLDER`, but with its own `values(pick)`, is played on the page: every mission is an
`"answer"`. `playgrounds/deadlock.py` is the first one (the Deadlock Control Room, nine missions for Topic 9).

- **No folder and no shell.** *Enter* asks nothing of the runner, and the ticket is a quiz's (`"k": "quiz"`): the gateway keeps
  the full-screen lock, and the student takes no place in the queue of `max_sessions`. There is no *Reset the folder*.
- **An answer is a flat list of strings**, one for each field from top to bottom. `check_answer()` raises `ValueError` for a
  wrong shape (HTTP 400, no wait). It marks single fields only where they are numbers: marks on a yes or no give it away.
- **The page** is thin: `lectures/visualizations/deadlock-playground.html` loads `answer-room.js` (lobby, lock, socket, hints,
  five kinds of answer; for every room of this kind) and `deadlock-missions.js` (texts, hints, drawings, and the same check
  for the practice version). Name a page `<topic>-playground.html`, or the portal does not come back to it after the sign-in.
- **The practice version** has no generator of its own: `python3 tools/make_room_samples.py deadlock` writes its numbers. Run
  it again after a change to `values()`.
- **Tests:** `python3 server/practice/test_deadlock_room.py` solves every mission another way for 200 made-up students,
  compares the page's check with the server's, and plays the room through the API.
- **Deploy:** the server first, then the pages: pull, `examctl install`, and straight after it restart the API **and the
  runner**. Both read new room files at once, but keep the old `playground.py` in memory until they restart; the old one
  expects a `WORKSPACE` in every room, so until then the Permission Playground's terminal fails too.
