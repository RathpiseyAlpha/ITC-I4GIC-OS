# 🎬 Interactive Visualizations

Step-through, animated explanations of OS concepts. Each file is **self-contained HTML** plus the shared [os-theme.css](os-theme.css), which gives every page the palette and fonts of the lecture slides (Newsreader titles, DM Sans text, IBM Plex Mono code; light by default, with a dark switch). Offline, the pages still work and fall back to system fonts. Controls: **Next / Prev / Play / Reset**, or keyboard **→ ← Space**.

| Visualization | Topic | Activity |
|---------------|-------|----------|
| [interrupts-dual-mode.html](interrupts-dual-mode.html) | Interrupts and dual-mode operation: a device interrupt, a system call, the timer and an illegal instruction each switch the CPU from user mode to kernel mode and back | Week 1 (Ch 1) |
| [trap-vs-interrupt.html](trap-vs-interrupt.html) | Traps vs interrupts: a device, the timer, a divide by zero, a system call and a privileged instruction; guess, then follow the mode bit, the vector and the handler | Week 1 (Ch 1) |
| [storage-caching.html](storage-caching.html) | Storage hierarchy and caching: one integer from the disk to a register and back, with misses, a hit and copies that differ | Week 1 (Ch 1) |
| [system-call-path.html](system-call-path.html) | One request from a C program down to the hardware, through a monolithic, a layered and a microkernel operating system | Week 2 (Ch 2) |
| [process-memory.html](process-memory.html) | A process in memory: text, data, heap and stack while a C program runs | Week 3 (Ch 3) |
| [process-states.html](process-states.html) | Process states and the PCB: fire events and watch processes move between new, ready, running, waiting and terminated, with a context switch at each change | Week 3 (Ch 3) |
| [context-switch.html](context-switch.html) | Context switch: save to one PCB, load from the other, the timeline and the cost of switching | Week 3 (Ch 3) |
| [fork-tree.html](fork-tree.html) | `fork()` process trees: step through small C programs and count the processes and the lines of output | Week 3 (Ch 3) |
| [zombie-orphan.html](zombie-orphan.html) | Zombie and orphan processes: the process table as parent and child end in different orders | Week 3 (Ch 3) |
| [pipe.html](pipe.html) | Ordinary pipe with pipe() and fork(): file-descriptor tables, closing unused ends, end of file | Week 3 · Activity 2 |
| [bounded-buffer.html](bounded-buffer.html) | Circular bounded buffer with in and out: produce, consume, and why it holds N − 1 items | Week 3 (Ch 3) |
| [threads-in-motion.html](threads-in-motion.html) | Animated infographic (loops, or step by step): one process, its kernel threads, the cores and the matching `ps -L` output | Week 4 (Ch 4) |
| [threading-models.html](threading-models.html) | Many-to-one, one-to-one and many-to-many threading models, and what stops when one thread blocks | Week 4 (Ch 4) |
| [amdahls-law.html](amdahls-law.html) | Amdahl's law: how the serial fraction limits the speedup from more cores | Week 4 (Ch 4) |
| [cpu-scheduling.html](cpu-scheduling.html) | FCFS, SJF, SRTF, Round Robin and Priority on the same processes, one time unit at a time, with waiting-time comparison | Weeks 5–6 (Ch 5–6) |
| [burst-prediction.html](burst-prediction.html) | Predicting the next CPU burst with the exponential average, with an α slider and a chart | Week 5 (Ch 5) |
| [mlfq.html](mlfq.html) | Multilevel feedback queue: demotion after a full quantum, staying up after early I/O, and the priority boost | Week 6 (Ch 6) |
| [critical-section.html](critical-section.html) | Race conditions: you choose which thread runs each instruction and test six attempts at mutual exclusion, from no lock to Peterson and test-and-set. Two robots act out each step (door, room, shared counter, lock, turn and flags), and the lines that make each attempt work or fail are tagged in the code | Week 7 (Ch 7) |
| [semaphores-lesson.html](semaphores-lesson.html) | **Teaching mode** for semaphores: a 15-chapter animated walk-through (80 steps) that plays like an explainer video, to teach from instead of slides. It opens with where we left off (Topics 3, 4 and 6), why it matters in software, and five goals (each chapter names the goal it serves); every concept chapter ends with an *In practice* example (shell pipes, video buffering, connection pools, Go channels, SQL row locks, database deadlocks); it names the standard terms where they arise (binary and counting semaphores, busy waiting and spinlocks, mutex lock, race condition, starvation, priority inversion, liveness) and gathers 15 of them in a key-terms step; it closes with check-yourself questions and what comes next. Cooperating processes, the two hand-off rules, what breaks, a buffer, the semaphore, ordering, a pool, the buffer fixed, the ATM race, locks, deadlock and a summary. → or a click for the next step, ← back, Space to play, F for full screen, V to read each step aloud; `#ch=5&b=2` opens a given step | Week 8 (Ch 8) |
| [semaphore-quest.html](semaphore-quest.html) | **Semaphore Quest**, a puzzle game: seven levels (one arrow, no overlap, meet in the middle, spell a word, race lab, deadlock detective, and a boss: a print spooler with two-page jobs), each with a solved example to watch, a twin to try and a puzzle to solve. Students drag `wait()`/`signal()` tiles and set starting values; [quest-engine.js](quest-engine.js) tries every interleaving, accepts any correct answer and replays the order that breaks a wrong one. Here anyone can watch the examples and play anonymously (nothing is saved); `?room=semaphores` is the class room: signed in, full screen, server-checked, XP to the practice room's ledger, listed for students on `quiz-rooms.html` and opened and closed at the times the instructor sets on `quiz-board.html` (see server/practice/README.md, Lecture quests). Levels in [quest-levels.js](quest-levels.js) (no answers for Try and Solve); tests: `node tools/test_quest.cjs` | Week 8 (Ch 8) |
| [semaphore-patterns.html](semaphore-patterns.html) | Semaphore patterns: what the value counts (tokens, a pool of K), ordering with the arrow recipe (S = 0, a rendezvous, and the deadlock when each process waits first), two ATM withdrawals that lose an update and the lock that fixes it (one lock or one per account), and two transfers that deadlock until locks are taken lowest account first | Week 8 (Ch 8) |
| [producer-consumer.html](producer-consumer.html) | Semaphores & producer/consumer (bounded buffer): why FIFO buffering, precedence with a semaphore = 0, counting semaphores (`chars`/`space`), and `lock = 1` as a mutex for two producers — each shown broken ✗ then fixed ✓ | Week 8 (Ch 8) |
| [pc-sandbox.html](pc-sandbox.html) | Semaphore sandbox: place `wait()` and `signal()` yourself, interleave producer and consumer, and see data loss, races or deadlock reported live | Week 8 (Ch 8) |
| [dining-philosophers.html](dining-philosophers.html) | Dining philosophers: find the schedule that deadlocks the table, then try three fixes | Week 8 (Ch 8) |
| [readers-writers.html](readers-writers.html) | Readers–writers: who gets in, who waits and who starves under three policies | Week 8 (Ch 8) |
| [deadlock-lesson.html](deadlock-lesson.html) | **Teaching mode** for deadlock: a 17-chapter animated walk-through (102 steps): the four conditions, resource-allocation graphs, prevention, safe states and the banker's algorithm, detection and recovery, with real-world examples. Player: `lesson-engine.js` and `.css`; numbers: `deadlock-data.js`; test: `node tools/test_deadlock_lesson.cjs` | Week 9, before Activity 7 |
| [rag-deadlock.html](rag-deadlock.html) | Resource Allocation Graph & cycle-based deadlock detection (single-instance) | Activity 7 · Task 1 |
| [bankers-algorithm.html](bankers-algorithm.html) | Banker's Algorithm: safety check + resource requests | Activity 7 · Task 2 |
| [deadlock-detection.html](deadlock-detection.html) | Multi-instance deadlock detection (reduction algorithm) — shows a cycle that is *not* a deadlock | Activity 7 · Task 1 extension |
| [paging-translation.html](paging-translation.html) | Paging address translation: logical → page + offset → page-table lookup → physical address, with valid/invalid bits | Activity 8 · Task 1 (Ch 9) |
| [tlb.html](tlb.html) | TLB cache: reference-stream step-through with hits, misses, LRU eviction, and running hit ratio | Chapter 9 |
| [page-replacement.html](page-replacement.html) | Demand paging & page replacement: FIFO / LRU / OPT step-through, fault counts, Belady's anomaly | Activity 8 · Task 2 (Ch 10) |
| [demand-paging.html](demand-paging.html) | Demand paging & virtual memory: page faults, swap in / swap out, victim eviction, valid/invalid bits and page-table updates | Chapter 9 |
| [contiguous-allocation.html](contiguous-allocation.html) | Contiguous allocation with First / Best / Worst fit, external fragmentation, and compaction | Chapter 9 |
| [eat-calculator.html](eat-calculator.html) | Effective Access Time vs TLB hit ratio — interactive sliders + live graph | Chapter 9 |
| [file-allocation.html](file-allocation.html) | Contiguous, linked and indexed file allocation on a 40-block disk: fragmentation and access cost | Week 12 (File systems) |
| [file-permissions.html](file-permissions.html) | UNIX permissions: toggle the rwx bits, type `chmod` commands, and test who may do what to a file or directory | Week 12 · Lab 6 |

Each one has two modes:

- **Examples / Safety check** — the guided, pre-built scenarios from Activity 7.
- **Build your own / Custom data** — a sandbox where students define their own scenario:
  - *RAG*: add processes, resources, and request/assignment edges, then run cycle detection on their own graph.
  - *Banker's*: choose the number of resource types and processes, edit the Allocation / Max / Total matrices (Available is computed live), and test their own resource request for grant/deny.

**Text: Key points / Full.** The Synchronization pages (critical section, semaphore patterns, producer/consumer, sandbox, dining philosophers, readers–writers) have a switch above the theme button. *Key points* (the default) keeps the pictures and shows one short line per step with the rule as a formula; *Full* shows every explanation. The choice is remembered in the browser (`os-text`), like the theme. A page opts in by loading [viz-text.js](viz-text.js) in its `<head>`; the rules are at the end of [os-theme.css](os-theme.css).

> ⚠️ **GitHub does not run `.html` files** — clicking the links above on github.com shows the *source code*, not the animation. Use one of the live options below.

---

## Open the visualizations

Open [the visualization index](index.html) on the course site or download/clone the repository and open any HTML file locally. GitHub shows HTML source rather than running the animation. If this repository is published with GitHub Pages, the same relative links above work on that site. Configure the destination repository and Pages URL before advertising a hosted address.