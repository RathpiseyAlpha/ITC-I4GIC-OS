# Instructor plan — Deadlock Control Room (quiz room, about 50 minutes)

**Public repository notice:** this plan is public, and so are the missions and the code that checks them. Every student gets other numbers, so a neighbour's answer does not fit; the numbers are not secret. The room is practice for XP, not a graded test. Class Activity 7 stays the graded one: none of its graphs or tables is used here.

A quiz room for one student at a time: nine small missions about deadlock, Topic 9. There is **no terminal**: students count, choose, put things in order and fill in tables, with paper beside them. It goes with the **[Teaching-mode lesson](../../../lectures/visualizations/deadlock-lesson.html)** and follows its order.

| Mission | Students | The mistake it finds |
|---|---|---|
| 1 Read the program | choose the graph's arrows from three stopped programs | arrows drawn the wrong way; an arrow for a lock that was already given back |
| 2 Stuck or not? | decide for four graphs | "every ring is a deadlock" |
| 3 The smallest pool | find the smallest pool that can never deadlock | "one each is enough" |
| 4 Break the ring | give four locks one order, and rewrite one program | "any tidy order works" |
| 5 Still to come | fill in Available and the Need table | mixing up Need and Max |
| 6 Who can finish? | build a safe order; every right order counts | comparing only one column |
| 7 Grant or wait? | decide three separate requests | "it is free, so give it" |
| 8 Who is stuck? | run detection and mark the threads | "unsafe means deadlocked" |
| 9 The night shift ★ | six requests in a row | forgetting to update the table |

## When to use it

| Moment | Missions | Minutes |
|---|---|---|
| At home after lesson chapters 1 to 9 | 1 to 4 | 15 to 20 |
| At home after lesson chapters 10 to 17 | 5 to 8 | 20 to 25 |
| In class, as a warm-up before Class Activity 7, or for fast students | 9 | 10 to 15 |

These times are estimates: check them with the first group. The room can also be played in one go as revision.

## Before you open it

- On the **quiz board** (`quiz-board.html`), find *Deadlock Control Room*. Set its time in **Settings**, or press *Open now*. Times are Phnom Penh time. For homework, set a window of a few days and, if you like, a late window with half XP.
- For the projector, press *Mission board ↗* in the same section: every student's name and the missions they have done, without hints or wrong checks. Start a new session for each group, so that the board shows only that group. Missions a student finished in an earlier session stay ticked. Finish the debrief before you schedule the next session: the board changes to it at once.
- The practice room must be open (no exam running). The room opens no shell, so `max_sessions` does not limit it.
- Tell students to bring paper. From mission 5 on, nobody should do it in their head.
- Try it once with a test account, and look at your own row on the board.

## What to watch

- **Mission 1:** the graph under the table follows the student. If it shows two threads holding the same lock, ask: "Can that be?"
- **Mission 2:** ask for the thread that can still finish, not for the ring. Who finds nobody has found the deadlock.
- **Mission 4:** alphabetical order is never right here. The two library programs decide the order.
- **Mission 6:** the message names the place where the order breaks. Let the student say which column does not fit.
- **Mission 7:** the three requests do not add up; each starts from the table on the page. In mission 9 they do.
- **Mission 8:** students who use *May ask later* mark too many threads. That column is there on purpose.
- **Mission 9:** the usual error is a correct decision on an old table. Ask to see the paper, not the screen.

## Debrief (10 minutes)

Look at the *Class* row of the Missions table on the board: the column with the smallest number, or with many hints, is your first question.

1. "Show me a ring that is not a deadlock. Who saves it?"
2. "The units are free. Why does the banker still say wait?"
3. "Unsafe and deadlocked: which one is a fact, which one is a warning?"
4. "Your program locks A, then B. A library locks B, then A. What can you change?"

## Scoring

XP: 10 for each mission and 20 for the night shift, 10% more without a hint. One hint keeps 90%, two 70%, three 40%. A wrong answer makes the student wait 6 to 30 seconds. After the room closes, an optional late window pays half. Playing again gives new numbers and no XP.

## Fallback

If the course server is down, open the [practice version](../../../lectures/visualizations/deadlock-playground.html): the same nine missions, with example numbers. It saves nothing and gives no XP.
