/* Semaphore Quest: the checker.
   A stage describes processes (fixed lines), the gaps where a student may drop wait()/signal() tiles, the semaphores and
   the goal. check(stage, ed) builds the program from the student's edit and explores EVERY interleaving (a breadth-first
   search over states), so any correct answer is accepted and a wrong one comes back with the shortest order of steps
   that breaks it. Plain functions with no page code, so the same file runs in Node for the tests.

   Line types: do (a code section, id), print (ch), wait/signal (s), goto (back to the top: loop processes),
   ld / add (k) / st (a register t and a shared counter), put (page n) / take / ship (the page buffer). */
(function (root) {
  'use strict';
  const isSem = t => t === 'wait' || t === 'signal';
  const lineText = l => {
    switch (l.t) {
      case 'do': return l.txt || ('section ' + l.id);
      case 'print': return 'print("' + l.ch + '")';
      case 'wait': return 'wait(' + l.s + ')';
      case 'signal': return 'signal(' + l.s + ')';
      case 'goto': return 'go to top';
      case 'ld': return 't = counter';
      case 'add': return 't = t + ' + l.k;
      case 'st': return 'counter = t';
      case 'put': return 'put page ' + l.n;
      case 'take': return 'take a page';
      case 'ship': return 'print the job';
    }
    return '?';
  };

  /* ---- build the program from the stage and the student's edit ----
     ed = { tiles: [ [ [tile, ...] per gap ] per template ], init: {S: 0}, order: [ [line index, ...] per template ] }
     A template with instances ['P','Q'] runs once per instance; repeat n runs its code n times (unrolled). */
  function emptyEdit(stage) {
    const ed = { tiles: stage.procs.map(p => Array.from({ length: p.lines.length + 1 }, () => [])), init: {}, order: stage.procs.map(p => p.lines.map((_, i) => i)) };
    for (const s of stage.sems || []) ed.init[s.n] = s.init != null ? s.init : null;
    for (const g of stage.given || []) ed.tiles[g.p][g.g].push({ t: g.t, s: g.s, locked: true });
    if (stage.startOrder) ed.order = stage.startOrder.map(o => o.slice());
    return ed;
  }
  function cloneEdit(ed) { return JSON.parse(JSON.stringify(ed)); }
  function opsOf(stage, ed, p, strip) {
    const tpl = stage.procs[p], order = ed.order[p], ops = [];
    for (let g = 0; g <= order.length; g++) {
      (ed.tiles[p][g] || []).forEach((tl, k) => { if (!strip) ops.push({ t: tl.t, s: tl.s, o: { kind: 'tile', g, k } }); });
      if (g < order.length) { const li = order[g], l = tpl.lines[li]; if (!(strip && isSem(l.t))) ops.push(Object.assign({}, l, { o: { kind: 'line', li, g } })); }
    }
    return ops;
  }
  function build(stage, ed, strip) {
    const procs = [];
    stage.procs.forEach((tpl, p) => {
      let ops = opsOf(stage, ed, p, strip);
      const rep = tpl.repeat || 1;
      if (rep > 1) { const one = ops; ops = []; for (let r = 0; r < rep; r++) one.forEach(op => ops.push(Object.assign({}, op, { round: r }))); }
      for (const inst of (tpl.instances || [tpl.name])) procs.push({ name: inst, tpl: p, ops, loop: !!tpl.loop, job: inst.toLowerCase() });
    });
    const where = {};                                     // section id -> [proc index, op index]
    procs.forEach((pr, i) => pr.ops.forEach((op, k) => { if (op.t === 'do' && op.id) where[op.id] = [i, k]; }));
    return { procs, where, stage };
  }

  /* ---- states ---- */
  function initial(prog, ed) {
    const st = { pc: prog.procs.map(() => 0), sem: {}, out: '', cnt: 0, reg: prog.procs.map(() => 0), buf: [], inP: 0, outP: 0, hold: '' };
    for (const s of prog.stage.sems || []) st.sem[s.n] = ed.init[s.n] == null ? 0 : ed.init[s.n];
    const g = prog.stage.goal || {};
    if (g.counter != null) st.cnt = g.counter;
    if (g.slots) st.buf = Array(g.slots).fill('');
    return st;
  }
  const key = st => st.pc.join(',') + '|' + Object.values(st.sem).join(',') + '|' + st.out + '|' + st.cnt + '|' + st.reg.join(',') + '|' + st.buf.join(',') + '|' + st.inP + ',' + st.outP + '|' + st.hold;
  const copy = st => ({ pc: st.pc.slice(), sem: Object.assign({}, st.sem), out: st.out, cnt: st.cnt, reg: st.reg.slice(), buf: st.buf.slice(), inP: st.inP, outP: st.outP, hold: st.hold });
  const finished = (prog, st, i) => !prog.procs[i].loop && st.pc[i] >= prog.procs[i].ops.length;
  const blockedOn = (prog, st, i) => { const op = prog.procs[i].ops[st.pc[i]]; return op && op.t === 'wait' && st.sem[op.s] <= 0 ? op.s : null; };

  /* One step of process i: null when it cannot move (finished or asleep in wait), else {st, viol} */
  function step(prog, st, i) {
    const pr = prog.procs[i];
    if (finished(prog, st, i)) return null;
    const op = pr.ops[st.pc[i]];
    if (op.t === 'wait' && st.sem[op.s] <= 0) return null;
    const n = copy(st), g = prog.stage.goal || {};
    let viol = null;
    n.pc[i]++;
    switch (op.t) {
      case 'wait': n.sem[op.s]--; break;
      case 'signal': n.sem[op.s]++; break;
      case 'goto': n.pc[i] = 0; break;
      case 'print':
        n.out += op.ch;
        if (g.word != null && g.word.indexOf(n.out) !== 0) viol = 'printed "' + n.out + '", which is not the start of "' + g.word + '"';
        break;
      case 'do':
        for (const [a, b] of g.before || []) if (op.id === b && !doneSec(prog, st, a)) viol = b + ' ran before ' + a + ' finished';
        for (const [x, y] of g.exclusive || []) {
          if (x.includes(op.id) && inside(prog, st, y)) viol = op.id + ' ran while ' + y[0] + '–' + y[1] + ' was not finished';
          if (y.includes(op.id) && inside(prog, st, x)) viol = op.id + ' ran while ' + x[0] + '–' + x[1] + ' was not finished';
        }
        break;
      case 'ld': n.reg[i] = st.cnt; break;
      case 'add': n.reg[i] = st.reg[i] + op.k; break;
      case 'st': n.cnt = st.reg[i]; break;
      case 'put': {
        if (st.buf[st.inP]) viol = pr.name + "'s page " + op.n + ' overwrote page ' + st.buf[st.inP] + ', which was not printed yet (overflow)';
        n.buf[st.inP] = pr.job + op.n; n.inP = (st.inP + 1) % st.buf.length; break;
      }
      case 'take': {
        const pg = st.buf[st.outP];
        if (!pg) { viol = 'the printer took a page from an empty slot'; break; }
        n.buf[st.outP] = ''; n.outP = (st.outP + 1) % st.buf.length;
        if (!st.hold) { if (pg[1] !== '1') viol = 'the printer started a job with ' + pg + ' instead of a first page'; n.hold = pg; }
        else { if (pg[0] !== st.hold[0] || pg[1] !== '2') viol = 'the pages of two jobs were mixed: ' + st.hold + ' then ' + pg; n.hold = st.hold + pg; }
        break;
      }
      case 'ship': if (st.hold.length !== 4) viol = 'the printer printed a job without both pages'; n.hold = ''; break;
    }
    return { st: n, viol, op };
  }
  function doneSec(prog, st, id) { const w = prog.where[id]; return w ? st.pc[w[0]] > w[1] : true; }
  function inside(prog, st, blk) {                 // the block [first, last] has started and not finished
    const a = prog.where[blk[0]], b = prog.where[blk[1]];
    if (!a || !b) return false;
    return st.pc[a[0]] > a[1] && st.pc[b[0]] <= b[1];
  }
  function terminalProblem(prog, st) {             // null when this end state is fine
    const g = prog.stage.goal || {};
    const left = prog.procs.map((p, i) => i).filter(i => !finished(prog, st, i));
    if (g.word != null) {
      if (st.out === g.word) return null;
      return { kind: 'stuck', msg: 'everyone is asleep after printing "' + st.out + '"' + (st.out ? '' : ' (nothing)') + ', not "' + g.word + '"' };
    }
    const nonLoop = left.filter(i => !prog.procs[i].loop);
    if (nonLoop.length) {
      const who = nonLoop.map(i => prog.procs[i].name + ' in wait(' + blockedOn(prog, st, i) + ')').join(', ');
      return { kind: 'deadlock', msg: 'deadlock: ' + who + (nonLoop.length > 1 ? ', all asleep for ever' : ', asleep for ever') };
    }
    if (g.final) {
      if (g.final.eq != null && st.cnt !== g.final.eq) return { kind: 'value', msg: 'the counter ended at ' + st.cnt + ', not ' + g.final.eq };
      if (g.final.ne != null && st.cnt === g.final.ne) return { kind: 'value', msg: 'the counter ended at ' + st.cnt };
    }
    return null;
  }

  /* ---- breadth-first search over every interleaving ---- */
  function explore(prog, ed, cap) {
    cap = cap || 400000;
    const s0 = initial(prog, ed), seen = new Map([[key(s0), 0]]), states = [s0], par = [-1], mv = [null];
    for (let q = 0; q < states.length; q++) {
      const st = states[q]; let moved = false;
      for (let i = 0; i < prog.procs.length; i++) {
        const r = step(prog, st, i);
        if (!r) continue;
        moved = true;
        if (r.viol) return { fail: { kind: 'violation', msg: r.viol }, trace: trace(states, par, mv, q, { i, op: r.op, st: r.st }) };
        const k = key(r.st);
        if (!seen.has(k)) { seen.set(k, states.length); states.push(r.st); par.push(q); mv.push({ i, op: r.op }); if (states.length > cap) return { fail: { kind: 'big', msg: 'too many states to check' }, trace: [] }; }
      }
      if (!moved) { const t = terminalProblem(prog, st); if (t) return { fail: t, trace: trace(states, par, mv, q, null) }; }
    }
    return { fail: null, states: states.length };
  }
  function trace(states, par, mv, q, last) {
    const out = [];
    for (let x = q; par[x] !== -1; x = par[x]) out.unshift({ i: mv[x].i, op: mv[x].op, st: states[x] });
    if (last) out.push(last);
    return out;
  }

  /* Every complete run, as the order of the visible steps (sections, loads, adds, stores). Small programs only. */
  function runs(prog, ed, keep, cap) {
    cap = cap || 60000; const out = new Set(); let n = 0;
    const vis = op => op.t === 'do' || op.t === 'ld' || op.t === 'add' || op.t === 'st';
    (function dfs(st, path) {
      if (n > cap) return;
      let moved = false;
      for (let i = 0; i < prog.procs.length; i++) {
        const r = step(prog, st, i);
        if (!r) continue;
        moved = true;
        if (r.viol) { if (!keep) continue; else continue; }
        dfs(r.st, vis(r.op) ? path.concat(prog.procs[i].name + ':' + (r.op.id || r.op.t)) : path);
      }
      if (!moved && !terminalProblem(prog, st)) { out.add(path.join(' ')); n++; }
    })(initial(prog, ed), []);
    return out;
  }

  /* ---- the verdict ---- */
  function check(stage, ed) {
    for (const s of stage.sems || []) if (ed.init[s.n] == null && used(ed, s.n, stage)) return { ok: false, kind: 'invalid', msg: 'give ' + s.n + ' a starting value' };
    const prog = build(stage, ed);
    const r = explore(prog, ed);
    if (r.fail) return { ok: false, kind: r.fail.kind, msg: r.fail.msg, trace: r.trace, prog };
    if (stage.goal && stage.goal.allowAll) {
      const good = runs(build(stage, ed, true), ed), mine = runs(prog, ed);
      const missing = [...good].filter(x => !mine.has(x));
      if (missing.length) return { ok: false, kind: 'strict', msg: 'too strict: this correct order can no longer happen', order: missing[0], prog };
    }
    return { ok: true, states: r.states, tiles: tileCount(ed), prog };
  }
  const used = (ed, s, stage) => ed.tiles.some(t => t.some(g => g.some(x => x.s === s))) || stage.procs.some(p => p.lines.some(l => isSem(l.t) && l.s === s));
  const tileCount = ed => ed.tiles.reduce((a, t) => a + t.reduce((b, g) => b + g.filter(x => !x.locked).length, 0), 0);

  /* Run a given schedule (process names in order; a name whose process cannot move is skipped). For the examples. */
  function play(stage, ed, schedule) {
    const prog = build(stage, ed); let st = initial(prog, ed); const steps = [];
    for (const nm of schedule) {
      const i = prog.procs.findIndex(p => p.name === nm); if (i < 0) continue;
      const r = step(prog, st, i);
      if (!r) { steps.push({ i, sleep: blockedOn(prog, st, i), st }); continue; }
      steps.push({ i, op: r.op, st: r.st, viol: r.viol }); st = r.st;
    }
    return { prog, start: initial(prog, ed), steps };
  }
  /* Run a schedule given as process indices (the order the server's checker found), for the replay in the class room. */
  function playIdx(stage, ed, idxs) {
    const prog = build(stage, ed); let st = initial(prog, ed); const steps = [];
    for (const i of idxs) { const r = step(prog, st, i); if (!r) { steps.push({ i, sleep: blockedOn(prog, st, i), st }); continue; } steps.push({ i, op: r.op, st: r.st, viol: r.viol }); st = r.st; }
    return { prog, start: initial(prog, ed), steps };
  }
  /* The final counter for an order of loads and stores (Race lab: predict) */
  function raceValue(start, adds, order) {
    let cnt = start; const reg = {};
    for (const x of order) { const p = x[0]; if (x[1] === '1') reg[p] = cnt + adds[p]; else cnt = reg[p]; }
    return cnt;
  }

  root.QuestEngine = { lineText, emptyEdit, cloneEdit, build, initial, step, explore, runs, check, play, playIdx, raceValue, finished, blockedOn, tileCount };
})(typeof window !== 'undefined' ? window : globalThis);
