# Instructor plan — Permission Playground (quiz room, about 40 minutes)

**Public repository notice:** this plan is public, and so are the missions and the code that checks them. Every student gets other file names, modes and requests, so a neighbour's answer does not fit; the values are not secret. The room is practice for XP, not a graded test. Lab 6's live checkpoint stays the graded one.

A quiz room for one student at a time: nine small missions about users, groups and `rwx`. It goes with [Lab 6](../../../labs/lab6/lab6-instruction.md) and needs only Labs 1 and 2 (moving around, reading files). **Nobody needs `sudo`**: students work on their own files in `~/practice/play-permissions`, and the owner of a file may always change its mode.

Teach the idea first with the **[Teaching-mode lesson](../../../lectures/visualizations/permissions-lesson.html)** (it replaces slides), then open the room. Its nine parts and the nine missions have the same order.

| Mission | Students | The idea | Checked by |
|---|---|---|---|
| 1 Read the badge | turn three lines of `ls -l` into numbers | 4 + 2 + 1 | the typed numbers |
| 2 Set it with numbers | turn three rules in words into `chmod 640` … | one digit for each kind of person | the modes |
| 3 Make it run | give only the owner `x`, run the script | letters change only what you name | the mode and the file the script writes |
| 4 Locked out of your own file | read an own file with mode `044` | only the first triad that fits counts | the mode and the word |
| 5 Two strange doors | a folder with only `r`, a folder with only `x` | `r` is the list, `x` is the way | the modes and two words |
| 6 Be the kernel | six yes/no requests of three people | the path first, then one triad | the six answers |
| 7 Who may delete? | remove a read-only file from a closed folder | deleting asks the folder | the folder and what is left in it |
| 8 Born private | make a folder and a file with the right `umask` | rights are taken away at birth | the modes |
| 9 The night audit ★ | find and close what others can write to, in 23 files | `find -perm`, least privilege | every mode in the project |

## What students cannot do here, and what replaces it

| Needs the administrator | In the playground |
|---|---|
| Become another user (`su`), make users or groups | Mission 6: they decide for three people on the page. The practice version has buttons *Type as Sokha / Vanna* |
| `chown` to another user | They may try it once and read *Operation not permitted* (the note after mission 2) |
| Two real accounts on one file | Your demonstration in Lab 6, on a prepared machine |

## Before class

- On the **quiz board** (`quiz-board.html`), find *Permission Playground*. Set its time in **Settings**, or press *Open now* for 45 minutes. Times are Phnom Penh time.
- For the projector, press *Mission board ↗* in the same section: every student's name and the missions they have done, without hints or wrong checks. Start a new session for each group, so that the board shows only that group. Missions a student finished in an earlier session stay ticked. Finish the debrief before you schedule the next session: the board changes to it at once. Keep the quiz board itself on your own screen.
- The practice room must be open (no exam running), and the practice `max_sessions` must be at least the number of students: every student has a terminal.
- Try it once with a test account: enter the room, do mission 3, press *Reset the folder*.
- Open the lesson on the projector and press `F` for full screen. *Your turn* steps stop and show a clock.

## Timetable

The lesson has 75 short steps. All of it takes about 35 minutes with the questions; for one 90-minute session teach it in two halves.

| Minutes | Students | You |
|---|---|---|
| 0–20 | Lesson parts 1 to 5, on paper at every *Your turn* | Key `1` to `5` opens a part. Take a vote before part 5's `quiz.txt`: may the owner read it? |
| 20–40 | Missions 1 to 5 | Mission board on the projector. On your own screen the quiz board, *Live* and *Missions*: visit a student who has two hints on one mission |
| 40–55 | Lesson parts 6 to 9 | Vote before part 7: may Sokha delete the file? |
| 55–80 | Missions 6 to 9; fast students play again with new values (no XP) | Look at the *Class* row of the Missions table: the column with the smallest number is your debrief |
| 80–90 | Debrief | The questions below |

Short of time: teach parts 1 to 6 (25 minutes), give missions 1 to 6 in class, and keep the room open in the evening for 7 to 9.

## What to watch

- **Mission 2:** students who use letters here still pass; ask them for the number afterwards.
- **Mission 3:** `chmod +x` or `chmod 755` fails, on purpose: the goal says *only yourself*.
- **Mission 4:** "But others may read it!" is the misconception. The kernel stops at the first triad that fits.
- **Mission 5:** some open the tunnel with `chmod 755`. The page says that this door needs no change: `chmod 111 tunnel` brings it back. On the server `ls window` prints the name and also *cannot access*: it may read the list, not reach the file.
- **Mission 7:** they change the file first. That is useful: let them see that it does not help, and put it back to `444`.
- **Mission 8:** making the vault first and then setting the `umask` changes nothing. Remove the vault and make it again.
- **Mission 9:** `chmod -R 755 .` closes the doors and fails the second check, because it opens the private files.
- A student who is lost presses *Reset the folder*: finished missions stay finished.

## Debrief (10 minutes)

1. "A file is `---r--r--` and it is yours. What can you do, and what not?" (not read it; but `chmod` works.)
2. "The file is `rw-r--r--` and I still get *Permission denied*. Where do I look?" (every folder on the path: `namei -l`.)
3. "Your homework is `r--r--r--`. Can a classmate delete it?" (only with `w` and `x` on its folder.)
4. "Why is `chmod 777` never the fix?" (it does not answer who needs what.)
5. Bridge to Lab 6: there they get one policy sentence and must defend the whole path.

## Scoring

XP: 10 for each mission and 20 for the audit, 10% more without a hint. One hint keeps 90%, two 70%, three 40%. Checking the terminal costs nothing; a wrong typed answer makes the student wait a few seconds. After the room closes, an optional late window pays half. Playing again gives new values and no XP.

## Fallback

If the course server is down, open the [practice version](../../../lectures/visualizations/permission-playground.html): the same nine missions run in the browser, in a small simulated Linux. It saves nothing and gives no XP.
