/* Semaphore Quest: the levels. Each level has three stages: WATCH a solved example, TRY a twin with part of the answer
   in place, then SOLVE one alone. The stories and numbers are our own; the puzzle types follow the six problem types of
   the synchronization worksheet used in class. Values are drawn from a seed, so each student gets their own.
   Only the WATCH examples carry their solution (sol). The Try and Solve stages have none here: the checker accepts any
   correct answer, and the reference answers live on the server only (server/practice/private/quests/, not in git). */
(function (root) {
  'use strict';
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const pick = (r, a) => a[Math.floor(r() * a.length)];
  const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const shuffle = (r, a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const D = id => ({ t: 'do', id, txt: 'section ' + id });
  const W = s => ({ t: 'wait', s }), S = s => ({ t: 'signal', s });
  const P = ch => ({ t: 'print', ch }), GOTO = { t: 'goto' };
  const T = (p, g, t, s) => ({ p, g, t, s });

  /* ---------- 1. One arrow ---------- */
  function one(r) {
    const goals = shuffle(r, [['B', 'C'], ['A', 'D'], ['A', 'C'], ['B', 'D']]);
    const g = goals[0], pos = id => ({ A: [0, 0], B: [0, 1], C: [1, 0], D: [1, 1] })[id];
    const two = () => [{ name: 'P1', lines: [D('A'), D('B')] }, { name: 'P2', lines: [D('C'), D('D')] }];
    const [pa, ia] = pos(g[0]), [pb, ib] = pos(g[1]);
    return [
      { kind: 'watch', title: 'Watch: X2 before Y3',
        text: 'Goal: <b>X2</b> must finish before <b>Y3</b> starts. The arrow recipe: s = 0, signal after X2, wait before Y3.',
        more: 'Process Y gets there first and sleeps in wait(s). It wakes only when X signals.',
        stage: { procs: [{ name: 'X', lines: [D('X1'), D('X2'), D('X3')] }, { name: 'Y', lines: [D('Y1'), D('Y2'), D('Y3')] }], sems: [{ n: 's' }], goal: { before: [['X2', 'Y3']] } },
        sol: { tiles: [T(0, 2, 'signal', 's'), T(1, 2, 'wait', 's')], init: { s: 0 } },
        schedule: ['Y', 'Y', 'Y', 'X', 'X', 'Y', 'X', 'Y', 'Y', 'X'] },
      { kind: 'program', title: 'Try: D before A',
        text: 'Goal: <b>D</b> must finish before <b>A</b> starts. signal(S) is already after D. Finish the arrow.',
        more: 'Drag a wait(S) tile to where it belongs, then set the starting value of S.',
        stage: { procs: two(), sems: [{ n: 'S' }], palette: ['S'], given: [T(1, 2, 'signal', 'S')], goal: { before: [['D', 'A']], allowAll: true } },
 min: 1,
        hint: { text: 'The wait goes at the head of the arrow: right before A. Nothing has been signalled at the start.', p: 0, g: 0 } },
      { kind: 'program', title: 'Solve: ' + g[0] + ' before ' + g[1],
        more: 'Use as few tiles as you can. The checker tries every order of the steps.',
        stage: { procs: two(), sems: [{ n: 'S' }], palette: ['S'], goal: { before: [g], allowAll: true } },
 min: 2,
        hint: { text: 'Draw the arrow from ' + g[0] + ' to ' + g[1] + ': signal at its tail, wait at its head, S = 0.', p: pb, g: ib } }
    ];
  }

  /* ---------- 2. No overlap ---------- */
  function overlap(r) {
    const two = () => [{ name: 'P1', lines: [D('A'), D('B')] }, { name: 'P2', lines: [D('C'), D('D')] }];
    const goal = { exclusive: [[['A', 'B'], ['C', 'D']]], allowAll: true };
    const all4 = s => [T(0, 0, 'wait', s), T(0, 2, 'signal', s), T(1, 0, 'wait', s), T(1, 2, 'signal', s)];
    return [
      { kind: 'watch', title: 'Watch: one at a time',
        text: 'Goal: <b>W–X</b> and <b>Y–Z</b> must never interleave, in either order. One semaphore at 1 around each block.',
        more: 'The first process to wait takes the only token; the other sleeps until it is given back.',
        stage: { procs: [{ name: 'P1', lines: [D('W'), D('X')] }, { name: 'P2', lines: [D('Y'), D('Z')] }], sems: [{ n: 'm' }], goal: { exclusive: [[['W', 'X'], ['Y', 'Z']]] } },
        sol: { tiles: [T(0, 0, 'wait', 'm'), T(0, 2, 'signal', 'm'), T(1, 0, 'wait', 'm'), T(1, 2, 'signal', 'm')], init: { m: 1 } },
        schedule: ['P1', 'P2', 'P1', 'P2', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2'] },
      { kind: 'program', title: 'Try: pick the value',
        text: 'The tiles are in place. What must <b>M</b> start at so that A–B and C–D never overlap, and nothing gets stuck?',
        more: 'Try 0, then 2, and read what the checker shows. Then find the right one.',
        stage: { procs: two(), sems: [{ n: 'M' }], palette: [], given: all4('M'), goal },
 min: 0,
        hint: { text: 'One token means one process inside at a time.', p: 0, g: 0 } },
      { kind: 'program', title: 'Solve: no overlap',
        text: 'Goal: <b>A–B</b> and <b>C–D</b> never interleave. Either may go first.',
        more: 'Both orders must stay possible: the checker rejects a solution that forces one.',
        stage: { procs: two(), sems: [{ n: 'M' }], palette: ['M'], goal },
 min: 4,
        hint: { text: 'Wrap each block: wait(M) before its first section, signal(M) after its last.', p: 0, g: 0 } }
    ];
  }

  /* ---------- 3. Meet in the middle ---------- */
  function meet(r) {
    const two = () => [{ name: 'P1', lines: [D('A'), D('B')] }, { name: 'P2', lines: [D('C'), D('D')] }];
    const goal = { before: [['A', 'D'], ['C', 'B']], allowAll: true };
    return [
      { kind: 'watch', title: 'Watch: two arrows that cross',
        text: 'Goal: <b>E before H</b> and <b>G before F</b>. One semaphore per arrow, both at 0. Each process signals, then waits.',
        more: 'P1 runs E and signals s, then sleeps on t until P2 has run G and signalled t.',
        stage: { procs: [{ name: 'P1', lines: [D('E'), D('F')] }, { name: 'P2', lines: [D('G'), D('H')] }], sems: [{ n: 's' }, { n: 't' }], goal: { before: [['E', 'H'], ['G', 'F']] } },
        sol: { tiles: [T(0, 1, 'signal', 's'), T(0, 1, 'wait', 't'), T(1, 1, 'signal', 't'), T(1, 1, 'wait', 's')], init: { s: 0, t: 0 } },
        schedule: ['P1', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2', 'P1', 'P1'] },
      { kind: 'program', title: 'Try: the second arrow',
        text: 'Goal: <b>A before D</b> and <b>C before B</b>. The arrow A → D is done with S. Add the arrow C → B with T.',
        more: 'Drop a tile onto another tile to put it in front of it.',
        stage: { procs: two(), sems: [{ n: 'S', init: 0 }, { n: 'T' }], palette: ['T'], given: [T(0, 1, 'signal', 'S'), T(1, 1, 'wait', 'S')], goal },
 min: 2,
        hint: { text: 'T is the arrow from C to B: signal(T) right after C, wait(T) right before B.', p: 1, g: 1 } },
      { kind: 'program', title: 'Solve: meet in the middle',
        text: 'Goal: <b>A before D</b> and <b>C before B</b>. B and D may then run in either order.',
        more: 'Careful: if both processes wait before they signal, they wait for ever.',
        stage: { procs: two(), sems: [{ n: 'S' }, { n: 'T' }], palette: ['S', 'T'], goal },
 min: 4,
        hint: { text: 'Two arrows, two semaphores at 0. In each process: signal first, then wait.', p: 0, g: 1 } }
    ];
  }

  /* ---------- 4. Spell it (worksheet type: print a word exactly once) ---------- */
  const WORDS = ['SLEEP', 'SPOOL', 'BLOOM', 'GREEN', 'SWEEP', 'STEEP', 'SHEEP', 'FLOOD', 'BROOK', 'CREEP'];
  function spellStage(word, given, init) {
    return { procs: [{ name: 'P1', loop: true, lines: [W('a'), P(word[0]), P(word[1]), S('b'), GOTO] },
                     { name: 'P2', loop: true, lines: [W('b'), P(word[2]), GOTO] },
                     { name: 'P3', loop: true, lines: [W('c'), P(word[4]), GOTO] }],
             sems: ['a', 'b', 'c'].map(n => ({ n, init: init && init[n] != null ? init[n] : null })), palette: ['a', 'b', 'c'], given: given || [], goal: { word } };
  }
  function spell(r) {
    const w = shuffle(r, WORDS);
    return [
      { kind: 'watch', title: 'Watch: print ' + w[0] + ' once',
        text: 'Three processes loop for ever. Only <b>' + w[0] + '</b> may be printed, exactly once. P2 prints its letter twice, so it is woken twice.',
        more: 'P3 waits twice on c, so its letter comes only after both of P2’s.',
        stage: spellStage(w[0]), sol: { tiles: [T(0, 4, 'signal', 'b'), T(1, 2, 'signal', 'c'), T(2, 1, 'wait', 'c')], init: { a: 1, b: 0, c: 0 } },
        schedule: ['P3', 'P2', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2', 'P3', 'P3', 'P2', 'P2', 'P2', 'P2', 'P3', 'P3'] },
      { kind: 'program', title: 'Try: ' + w[1],
        more: 'After the word, every process must be asleep: nothing more may be printed.',
        stage: spellStage(w[1], [T(1, 2, 'signal', 'c')], { a: 1, b: 0 }), min: 2,
        hint: { text: 'P2 must run twice, so P1 signals b twice. P3 must wait for both of P2’s signals.', p: 0, g: 4 } },
      { kind: 'program', title: 'Solve: ' + w[2],
        more: 'Semaphores cannot start below 0. Use as few tiles as you can.',
        stage: spellStage(w[2]), min: 3,
        hint: { text: 'Only P1 may start: a = 1. P1 wakes P2 twice; P2 signals c after each letter; P3 waits for c twice.', p: 2, g: 1 } }
    ];
  }

  /* ---------- 5. Race lab (worksheet type: a shared counter) ---------- */
  function raceProcs(a, b) {
    return [{ name: 'A', lines: [{ t: 'ld', id: 'A1' }, { t: 'add', k: a, id: 'A+' }, { t: 'st', id: 'A2' }] },
            { name: 'B', lines: [{ t: 'ld', id: 'B1' }, { t: 'add', k: b, id: 'B+' }, { t: 'st', id: 'B2' }] }];
  }
  function race(r) {
    const c0 = int(r, 10, 40), a = int(r, 1, 4), b = int(r, 5, 9);
    const orders = shuffle(r, [['A1', 'A2', 'B1', 'B2'], ['A1', 'B1', 'A2', 'B2'], ['A1', 'B1', 'B2', 'A2'], ['B1', 'A1', 'B2', 'A2'], ['B1', 'A1', 'A2', 'B2'], ['B1', 'B2', 'A1', 'A2']]).slice(0, 3);
    const e0 = int(r, 20, 30), ea = 2, eb = 6;
    return [
      { kind: 'watch', title: 'Watch: a lost update',
        text: 'counter = ' + e0 + '. A adds ' + ea + ', B adds ' + eb + ', each by read, add, write. Both read ' + e0 + ' before either writes.',
        more: 'A writes ' + (e0 + ea) + ', then B writes ' + (e0 + eb) + ' over it: A’s update is lost.',
        stage: { procs: raceProcs(ea, eb), sems: [], goal: { counter: e0 } }, sol: { tiles: [], init: {} },
        schedule: ['A', 'B', 'A', 'B', 'A', 'B'] },
      { kind: 'predict', title: 'Try: predict the counter',
        more: 'A1 and B1 read the counter (and add); A2 and B2 write it back.',
        start: c0, adds: { A: a, B: b }, orders, extra: [c0, c0 + a + b + 1] },
      { kind: 'program', title: 'Solve: keep both updates',
        more: 'A’s three steps and B’s three steps must never overlap.',
        stage: { procs: raceProcs(a, b), sems: [{ n: 'L' }], palette: ['L'], goal: { counter: c0, final: { eq: c0 + a + b }, allowAll: true } },
 min: 4,
        hint: { text: 'A lock at 1 around both read-add-write blocks.', p: 0, g: 0 } }
    ];
  }

  /* ---------- 6. Deadlock detective (worksheet type: can it deadlock?) ---------- */
  const proc3 = (name, waits, ch) => ({ name, lines: waits.map(W).concat([P(ch)], waits.slice().reverse().map(S)) });
  function sys(r, kind) {
    const n = shuffle(r, ['s1', 's2', 's3']), [x, y, z] = n;
    const p1 = proc3('P1', [x, y], '1'), p2 = proc3('P2', [y, z], '2');
    let p3, init = { [x]: 1, [y]: 1, [z]: 1 };
    if (kind === 'ordered') p3 = proc3('P3', [x, y, z], '3');
    else p3 = proc3('P3', [y, z, x], '3');
    if (kind === 'roomy') init[x] = 2;
    return { procs: [p1, p2, p3], sems: n.map(s => ({ n: s, init: init[s] })).sort((u, v) => u.n < v.n ? -1 : 1), goal: {} };
  }
  function detective(r) {
    const cards = shuffle(r, ['ordered', 'cycle', 'roomy']).map(k => ({ k, stage: sys(r, k) }));
    const solve = sys(r, 'cycle'), s3 = solve.procs[2];
    return [
      { kind: 'watch', title: 'Watch: two locks, opposite order',
        text: 'P1 takes x then y; P2 takes y then x. Each gets its first lock and waits for the other: <b>deadlock</b>.',
        more: 'The cure is one global order: if both take x first, one of them waits holding nothing.',
        stage: { procs: [proc3('P1', ['x', 'y'], '1'), proc3('P2', ['y', 'x'], '2')], sems: [{ n: 'x', init: 1 }, { n: 'y', init: 1 }], goal: {} }, sol: { tiles: [], init: { x: 1, y: 1 } },
        schedule: ['P1', 'P2', 'P1', 'P2'] },
      { kind: 'classify', title: 'Try: can it deadlock?',
        text: 'Three systems. Drag each card into <b>can deadlock</b> or <b>never deadlocks</b>.',
        more: 'Look for a cycle: does each process hold one semaphore while waiting for one another holds? Check the starting values too.',
        cards },
      { kind: 'program', title: 'Solve: break the cycle',
        text: 'This system can deadlock. Drag the <b>wait</b> lines into a new order so that it never can. Every process must still print.',
        more: 'Only the waits move. Keep them above the print.',
        stage: Object.assign(solve, { reorder: true, palette: [] }),
 min: 0,
        hint: { text: 'Give the semaphores one order (s1, s2, s3) and make every process wait in that order.', p: 2, g: 0 } }
    ];
  }

  /* ---------- 7. Boss: two-page jobs (worksheet type: a buffer with pairs) ---------- */
  function boss(r) {
    const procs = (inst, rep) => [{ name: 'Producer', instances: inst, lines: [{ t: 'put', n: 1 }, { t: 'put', n: 2 }] },
                                   { name: 'Printer', repeat: rep, lines: [{ t: 'take' }, { t: 'take' }, { t: 'ship' }] }];
    const sems = () => [{ n: 'space' }, { n: 'items' }, { n: 'lock' }];
    const full = [T(0, 0, 'wait', 'space'), T(0, 0, 'wait', 'lock'), T(0, 2, 'signal', 'lock'), T(0, 2, 'signal', 'items'), T(1, 0, 'wait', 'items'), T(1, 3, 'signal', 'space')];
    return [
      { kind: 'watch', title: 'Watch: the print spooler',
        text: 'Every producer puts a job of <b>two pages</b> into a 4-page buffer; one printer takes them. The pages of a job must stay together.',
        more: 'space counts free job places, items counts complete jobs, and lock keeps a job’s two pages next to each other.',
        stage: { procs: procs(['P', 'Q'], 2), sems: sems(), goal: { slots: 4 } }, sol: { tiles: full, init: { space: 2, items: 0, lock: 1 } },
        schedule: ['P', 'Q', 'Printer', 'P', 'Q', 'P', 'P', 'P', 'Q', 'Printer', 'Printer', 'Printer', 'Printer', 'Printer', 'Q', 'Q', 'Q', 'Q', 'Printer', 'Printer', 'Printer', 'Printer', 'Printer'] },
      { kind: 'program', title: 'Try: room and jobs',
        text: 'Three producers, one printer, 4 page slots. The lock is in place. Add <b>space</b> and <b>items</b>.',
        more: 'The printer must never take from an empty slot, and a producer must never overwrite a page that was not printed.',
        stage: { procs: procs(['P', 'Q', 'R'], 3), sems: [{ n: 'space' }, { n: 'items' }, { n: 'lock', init: 1 }], palette: ['space', 'items'],
                 given: [T(0, 0, 'wait', 'lock'), T(0, 2, 'signal', 'lock')], goal: { slots: 4 } },
 min: 4,
        hint: { text: 'Count jobs, not pages: 4 slots hold 2 jobs. Wait for room before taking the lock.', p: 0, g: 0 } },
      { kind: 'program', title: 'Boss: the whole spooler',
        text: 'Three producers, one printer, 4 page slots. No overflow, no empty read, no mixed pages, no deadlock.',
        more: 'Use as few tiles as you can. The producers all run the same code.',
        stage: { procs: procs(['P', 'Q', 'R'], 3), sems: sems(), palette: ['space', 'items', 'lock'], goal: { slots: 4 } },
 min: 6,
        hint: { text: 'Producer: wait(space), wait(lock), the two pages, signal(lock), signal(items). Printer: wait(items) … signal(space).', p: 0, g: 0 } }
    ];
  }

  const LEVELS = [
    { id: 'arrow', title: 'One arrow', tag: 'order · S = 0', make: one },
    { id: 'overlap', title: 'No overlap', tag: 'mutual exclusion · S = 1', make: overlap },
    { id: 'meet', title: 'Meet in the middle', tag: 'two arrows', make: meet },
    { id: 'spell', title: 'Spell it', tag: 'order in loops', make: spell },
    { id: 'race', title: 'Race lab', tag: 'a lost update', make: race },
    { id: 'deadlock', title: 'Deadlock detective', tag: 'lock order', make: detective },
    { id: 'spooler', title: 'Two-page jobs', tag: 'boss · the buffer', make: boss }
  ];
  /* The texts that carry a puzzle's own values, written from the stage itself: a puzzle from the course server has the
     student's values, so its text must come from it, not from this page's own draw (QuestLevels.text). */
  const TEXT = {
    'arrow.2': st => 'Goal: <b>' + st.stage.goal.before[0][0] + '</b> must finish before <b>' + st.stage.goal.before[0][1] + '</b> starts. Nothing else may be forced.',
    'spell.1': st => 'Print <b>' + st.stage.goal.word + '</b> exactly once. a and b are set and P2 already signals c. Two tiles and one value are missing.',
    'spell.2': st => 'Print <b>' + st.stage.goal.word + '</b> exactly once. Add the missing calls and the three starting values.',
    'race.1': st => 'counter = <b>' + st.start + '</b>. A adds <b>' + st.adds.A + '</b>, B adds <b>' + st.adds.B + '</b>. Drag the final value onto each order.',
    'race.2': st => 'counter = <b>' + st.stage.goal.counter + '</b>. Make it always end at <b>' + st.stage.goal.final.eq + '</b>, and allow every order that gives it.'
  };
  function text(i, si, st) { const f = TEXT[LEVELS[i].id + '.' + si]; return f ? f(st) : st.text; }
  function make(i, seed) { const out = LEVELS[i].make(rng((seed * 7919 + i * 104729) >>> 0)); out.forEach((st, si) => { st.text = text(i, si, st); }); return out; }
  /* The edit that a solution describes (tiles and starting values on top of the stage's own). */
  function solutionEdit(E, st) {
    const ed = E.emptyEdit(st.stage);
    if (!st.sol) return ed;
    for (const t of st.sol.tiles) { const gap = ed.tiles[t.p][t.g]; if (!gap.some(x => x.locked && x.t === t.t && x.s === t.s)) gap.push({ t: t.t, s: t.s }); }
    if (st.sol.front) for (const p of st.sol.front) for (const gap of ed.tiles[p]) gap.sort((x, y) => (y.s === 'space') - (x.s === 'space'));
    Object.assign(ed.init, st.sol.init);
    return ed;
  }
  root.QuestLevels = { LEVELS, make, rng, solutionEdit, text };
})(typeof window !== 'undefined' ? window : globalThis);
