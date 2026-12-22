/* The synchronization worksheet as programs: a small semaphore simulator, every version of every problem shown in
   worksheet-lesson.html (the bare code, the steps of the solution, the traps, the answer), and the runs the page plays.
   The page only animates what this file computes, so the values and the sleepers on the screen cannot be wrong.
   tools/test_worksheet.cjs loads the same file in Node and tries every interleaving of every version.

   A program line is plain text. Lines the simulator understands: wait(s), signal(s), print("X"), LD(…), ADDC(R0, k, R0),
   ST(…), place Pn in buffer, fetch Pn from buffer, section X, enter / exit … (the stairs), use the buffer, go to ….
   wait(): if s > 0 take one, else sleep. signal(): wake the first sleeper (s stays 0), else add one. */
(function (root) {
  'use strict';
  const CAP = 100;                                                  // problem 1: slots in the particle buffer

  function parse(txt) {
    let m;
    if ((m = /^wait\((\w+)\)$/.exec(txt))) return { t: 'wait', s: m[1], txt };
    if ((m = /^signal\((\w+)\)$/.exec(txt))) return { t: 'signal', s: m[1], txt };
    if ((m = /^print\("(.)"\)$/.exec(txt))) return { t: 'print', ch: m[1], txt };
    if (/^LD/.test(txt)) return { t: 'ld', txt };
    if ((m = /^ADDC\(R0, (\d), R0\)$/.exec(txt))) return { t: 'add', k: +m[1], txt };
    if (/^ST/.test(txt)) return { t: 'st', txt };
    if ((m = /^place P(\d)/.exec(txt))) return { t: 'put', n: +m[1], txt };
    if ((m = /^fetch P(\d)/.exec(txt))) return { t: 'get', n: +m[1], txt };
    if ((m = /^section (\w)$/.exec(txt))) return { t: 'sec', id: m[1], txt };
    if (/^enter S/.test(txt)) return { t: 'move', to: txt.slice(6), txt };
    if (/enter landing$/.test(txt)) return { t: 'move', to: 'L', txt };
    if ((m = /enter (S\w)$/.exec(txt))) return { t: 'move', to: m[1], txt };
    if (/^exit S/.test(txt)) return { t: 'move', to: 'out', txt };
    if (txt === 'use the buffer') return { t: 'use', txt };
    if (/^go to/.test(txt)) return { t: 'goto', txt };
    if (/^(produce|package)/.test(txt)) return { t: 'nop', txt };
    throw new Error('unknown line: ' + txt);
  }

  /* ---------- the programs ---------- */
  const V = {};                                                     // name -> { sems, code: {template: [lines]}, procs }
  const def = (name, sems, code, procs, more) => { V[name] = Object.assign({ name, sems, code, procs }, more || {}); };

  // Problem 1. Producer machines M1, M2 (and M3 in the tests) run P; the packaging machine C runs C.
  const P1 = { M1: 'P', M2: 'P', C: 'C' };
  const pr = (...x) => ['produce P1, P2', ...x, 'go to PLoop'], co = (...x) => [...x, 'go to CLoop'];
  def('1.bare', {}, { P: pr('place P1 in buffer', 'place P2 in buffer'), C: co('fetch P1 from buffer', 'fetch P2 from buffer', 'package and ship') }, P1);
  def('1.pairs', { pairs: 0 }, { P: pr('place P1 in buffer', 'place P2 in buffer', 'signal(pairs)'), C: co('wait(pairs)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'package and ship') }, P1);
  def('1.spaces', { spaces: 50, pairs: 0 }, { P: pr('wait(spaces)', 'place P1 in buffer', 'place P2 in buffer', 'signal(pairs)'), C: co('wait(pairs)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'signal(spaces)', 'package and ship') }, P1);
  def('1.full', { spaces: 50, lock: 1, pairs: 0 }, { P: pr('wait(spaces)', 'wait(lock)', 'place P1 in buffer', 'place P2 in buffer', 'signal(lock)', 'signal(pairs)'), C: co('wait(pairs)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'signal(spaces)', 'package and ship') }, P1);
  def('1.trap', { spaces: 50, lock: 1, pairs: 0 }, { P: pr('wait(lock)', 'wait(spaces)', 'place P1 in buffer', 'place P2 in buffer', 'signal(pairs)', 'signal(lock)'), C: co('wait(pairs)', 'wait(lock)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'signal(lock)', 'signal(spaces)', 'package and ship') }, P1);

  // Problem 2. Three looping processes that print letters.
  const P2 = { P1: '1', P2: '2', P3: '3' };
  const w = (a, b, c) => ({ 1: [...a, 'go to Loop1'], 2: [...b, 'go to Loop2'], 3: [...c, 'go to Loop3'] });
  const H = 'print("H")', E = 'print("E")', L = 'print("L")', O = 'print("O")';
  def('2.bare', {}, w([H, E], [L], [O]), P2);
  def('2.given', { a: null, b: null, c: null }, w(['wait(a)', H, E, 'signal(b)'], ['wait(b)', L], ['wait(c)', O]), P2);
  def('2.start', { a: 1, b: 0, c: 0 }, V['2.given'].code, P2);
  def('2.two', { a: 1, b: 0, c: 0 }, w(['wait(a)', H, E, 'signal(b)', 'signal(b)'], ['wait(b)', L], ['wait(c)', O]), P2);
  def('2.full', { a: 1, b: 0, c: 0 }, w(['wait(a)', H, E, 'signal(b)', 'signal(b)'], ['wait(b)', L, 'signal(c)'], ['wait(c)', 'wait(c)', O]), P2);
  def('2.trap', { a: 1, b: 0, c: 0 }, w(['wait(a)', H, E, 'signal(b)', 'signal(b)'], ['wait(b)', L, 'signal(c)'], ['wait(c)', O]), P2);
  def('2.alt', { a: 1, b: 0, c: 0 }, w(['wait(a)', H, E, 'signal(b)'], ['wait(b)', L, 'signal(c)'], ['wait(c)', 'signal(b)', 'wait(c)', O]), P2);

  // Problem 3. A adds 1 and B adds 2 to a shared counter that starts at 10.
  const P3 = { A: 'A', B: 'B' };
  const ld = 'LD(counter, R0)', a1 = 'ADDC(R0, 1, R0)', a2 = 'ADDC(R0, 2, R0)', st = 'ST(R0, counter)';
  def('3.bare', {}, { A: [ld, a1, st], B: [ld, a2, st] }, P3);
  def('3b.full', { x: 0, y: 0 }, { A: [ld, a1, 'wait(x)', st, 'signal(y)'], B: [ld, 'signal(x)', a2, 'wait(y)', st] }, P3);
  def('3b.one', { s: 0 }, { A: [ld, a1, 'wait(s)', st, 'signal(s)'], B: [ld, 'signal(s)', a2, 'wait(s)', st] }, P3);
  def('3b.strict', { x: 0, y: 0 }, { A: ['wait(x)', ld, a1, st, 'signal(y)'], B: [ld, 'signal(x)', a2, 'wait(y)', st] }, P3);
  def('3c.full', { x: 0, y: 0 }, { A: [ld, 'signal(x)', a1, 'wait(y)', st], B: [ld, 'signal(y)', a2, 'wait(x)', st] }, P3);
  def('3c.lock', { m: 1 }, { A: ['wait(m)', ld, a1, st, 'signal(m)'], B: ['wait(m)', ld, a2, st, 'signal(m)'] }, P3);

  // Problem 4. P1 = A then B, P2 = C then D, each once.
  const P4 = { P1: '1', P2: '2' }, A = 'section A', B = 'section B', C = 'section C', D = 'section D';
  def('4.bare', {}, { 1: [A, B], 2: [C, D] }, P4);
  def('4a.full', { S: 0 }, { 1: [A, B, 'signal(S)'], 2: ['wait(S)', C, D] }, P4);
  def('4a.trap', { S: 1 }, { 1: [A, B, 'signal(S)'], 2: ['wait(S)', C, D] }, P4);
  def('4b.full', { S: 1 }, { 1: ['wait(S)', A, B, 'signal(S)'], 2: ['wait(S)', C, D, 'signal(S)'] }, P4);
  def('4b.trap', { S: 0 }, V['4b.full'].code, P4);
  def('4c.full', { S: 0, T: 0 }, { 1: [A, 'signal(S)', 'wait(T)', B], 2: [C, 'signal(T)', 'wait(S)', D] }, P4);
  def('4c.trap', { S: 0, T: 0 }, { 1: [A, 'wait(T)', 'signal(S)', B], 2: [C, 'wait(S)', 'signal(T)', D] }, P4);
  def('4c.oneside', { S: 0, T: 0 }, { 1: [A, 'wait(T)', 'signal(S)', B], 2: [C, 'signal(T)', 'wait(S)', D] }, P4);

  // Problem 5. People on two flights of stairs with a landing between them.
  const P5 = { D1: 'Down', D2: 'Down', D3: 'Down', U1: 'Up' };
  const stairs = f => ({ Down: f('SU', 'SL'), Up: f('SL', 'SU') });
  const inA = a => 'enter ' + a, mid = a => 'exit ' + a + ' / enter landing', off = b => 'exit landing / enter ' + b, out = b => 'exit ' + b;
  def('5.bare', { SU: null, L: null, SL: null }, stairs((a, b) => [inA(a), mid(a), off(b), out(b)]), P5);
  def('5.naive', { SU: 1, L: 3, SL: 1 }, stairs((a, b) => [`wait(${a})`, inA(a), 'wait(L)', mid(a), `signal(${a})`, `wait(${b})`, off(b), 'signal(L)', out(b), `signal(${b})`]), P5);
  def('5.trap', { SU: 1, L: 3, SL: 1 }, stairs((a, b) => [`wait(${a})`, 'wait(L)', inA(a), mid(a), `signal(${a})`, `wait(${b})`, off(b), 'signal(L)', out(b), `signal(${b})`]), P5);
  def('5.full', { SU: 1, L: 3, SL: 1 }, stairs((a, b) => ['wait(L)', `wait(${a})`, inA(a), mid(a), `signal(${a})`, `wait(${b})`, off(b), 'signal(L)', out(b), `signal(${b})`]), P5);

  // Problem 6 (A): one semaphore around a shared buffer, with three starting values.
  const P6 = { P1: 'X', P2: 'X', P3: 'X' }, crit = { X: ['wait(S)', 'use the buffer', 'signal(S)'] };
  def('6a.0', { S: 0 }, crit, P6); def('6a.1', { S: 1 }, crit, P6); def('6a.2', { S: 2 }, crit, P6);
  // Problem 6 (B): three sets of processes.
  const Q6 = { P1: '1', P2: '2', P3: '3' };
  const nest = (order, ch, rel) => [...order.map(s => `wait(${s})`), `print("${ch}")`, ...(rel || order.slice().reverse()).map(s => `signal(${s})`)];
  const set6 = third => ({ 1: nest(['s1', 's2'], '1'), 2: nest(['s2', 's3'], '2'), 3: third });
  def('6b1', { s1: 1, s2: 1, s3: 1 }, set6(nest(['s1', 's2', 's3'], '3')), Q6);
  def('6b2', { s1: 1, s2: 1, s3: 1 }, set6(nest(['s2', 's3', 's1'], '3')), Q6);
  def('6b3', { s1: 2, s2: 1, s3: 1 }, set6(nest(['s2', 's3', 's1'], '3')), Q6);

  /* ---------- the simulator ---------- */
  const cache = {};
  const opsOf = v => cache[v.name] || (cache[v.name] = Object.fromEntries(Object.entries(v.code).map(([k, l]) => [k, l.map(parse)])));

  function make(name, o) {
    o = o || {};
    const v = V[name]; if (!v) throw new Error('no version ' + name);
    const procs = o.procs || v.procs, names = Object.keys(procs), s = {
      v: name, names, tpl: procs, pc: {}, last: {}, zz: {}, sem: Object.assign({}, v.sems, o.sems || {}), queue: [], held: {}, lastOp: null,
      out: [], cnt: 10, reg: {}, log: [], cap: o.cap || CAP, buf: [], inP: 0, outP: 0, hold: [], shipped: 0, uid: 0, at: {}, inside: [], bad: null
    };
    for (const n of names) { s.pc[n] = 0; s.last[n] = -1; s.zz[n] = null; s.held[n] = {}; s.reg[n] = null; s.at[n] = 'start'; }
    if (/^1\./.test(name)) {
      s.buf = Array(s.cap).fill(null);
      for (let i = 0; i < (o.fill || 0); i++) { s.buf[2 * i] = { m: 'old', n: 1, u: 'o' + i + 'a' }; s.buf[2 * i + 1] = { m: 'old', n: 2, u: 'o' + i + 'b' }; }
      s.inP = (2 * (o.fill || 0)) % s.cap;
      if (o.fill) { if ('pairs' in s.sem) s.sem.pairs = o.fill; if ('spaces' in s.sem) s.sem.spaces = s.cap / 2 - o.fill; }
    }
    return s;
  }
  const opsFor = (s, n) => opsOf(V[s.v])[s.tpl[n]];
  const finished = (s, n) => s.pc[n] >= opsFor(s, n).length;
  const asleep = (s, n) => s.zz[n] != null;

  /* What an operation does, apart from the semaphores. Sets s.bad when a rule of the problem is broken. */
  function effect(s, n, op) {
    switch (op.t) {
      case 'print': s.out.push({ ch: op.ch, by: n }); break;
      case 'ld': s.reg[n] = s.cnt; s.log.push(n + '1'); break;
      case 'add': s.reg[n] += op.k; break;
      case 'st': s.cnt = s.reg[n]; s.log.push(n + '2'); break;
      case 'sec': s.log.push(op.id); break;
      case 'put': if (s.buf[s.inP]) s.bad = s.bad || 'overflow'; s.buf[s.inP] = { m: n, n: op.n, u: 'p' + (++s.uid) }; s.inP = (s.inP + 1) % s.cap; break;
      case 'get': {
        const p = s.buf[s.outP];
        if (!p) { s.bad = s.bad || 'empty'; break; }
        if (p.n !== op.n || (op.n === 2 && s.hold[0] && s.hold[0].m !== p.m)) s.bad = s.bad || 'mixed';
        s.hold.push(p); s.buf[s.outP] = null; s.outP = (s.outP + 1) % s.cap; break;
      }
      case 'nop': if (/^package/.test(op.txt)) { s.hold = []; s.shipped++; } break;
      case 'use': s.inside.push(n); if (s.inside.length > 1) s.bad = s.bad || 'two inside'; break;
      case 'move': {
        s.at[n] = op.to; const on = x => s.names.filter(k => s.at[k] === x).length;
        if (on('SU') > 1 || on('SL') > 1) s.bad = s.bad || 'two on one flight';
        if (on('L') > 3) s.bad = s.bad || 'four on the landing'; break;
      }
    }
  }
  function advance(s, n) {                                          // "go to" costs no step: the loop simply starts again
    s.pc[n]++; const ops = opsFor(s, n);
    if (s.pc[n] < ops.length && ops[s.pc[n]].t === 'goto') s.pc[n] = 0;
  }
  /* One step of process n. Returns 'ran', 'sleep' (it went to sleep now), or null (finished or already asleep). */
  function step(s, n) {
    if (finished(s, n) || asleep(s, n)) return null;
    const k = s.pc[n], op = opsFor(s, n)[k];
    s.last[n] = k; s.lastOp = { n, t: op.t, s: op.s };
    if (op.t === 'wait') {
      if (s.sem[op.s] > 0) { s.sem[op.s]--; s.held[n][op.s] = (s.held[n][op.s] || 0) + 1; }
      else { s.zz[n] = op.s; s.queue.push(n); return 'sleep'; }
    } else if (op.t === 'signal') {
      if (s.held[n][op.s]) s.held[n][op.s]--;
      if (s.inside.includes(n)) s.inside = s.inside.filter(x => x !== n);
      const w = s.queue.find(x => s.zz[x] === op.s);
      if (w) { s.queue = s.queue.filter(x => x !== w); s.zz[w] = null; s.held[w][op.s] = (s.held[w][op.s] || 0) + 1; advance(s, w); }
      else s.sem[op.s]++;
    } else effect(s, n, op);
    advance(s, n);
    return 'ran';
  }
  const stuck = s => s.names.every(n => finished(s, n) || asleep(s, n)) && s.names.some(n => asleep(s, n));

  /* ---------- the runs on the page ----------
     v: the version, o: options of make(), seq: who moves next (M1*3 = three steps), end: what the caption claims;
     the test checks that every step really happens and that the end is as claimed. */
  const R = {};
  const run = (name, v, seq, end, o) => { R[name] = { v, o: o || {}, seq: seq.trim().split(/\s+/).flatMap(x => { const [n, k] = x.split('*'); return Array(+(k || 1)).fill(n); }), end }; };
  run('1.look', '1.bare', 'M1*3 C*3', { shipped: 1 });
  run('1.empty', '1.bare', 'C', { bad: 'empty' });
  run('1.mixed', '1.bare', 'M1 M2 M1 M2 M1 M2 C C', { bad: 'mixed' });
  run('1.over', '1.pairs', 'M1*2', { bad: 'overflow' }, { fill: 50 });
  run('1.first', '1.full', 'C M1*3 M2*2 M2 M1*2 M1 M1 M2 C M2 C M2*2 C*2', { shipped: 1 });
  run('1.last', '1.full', 'M1*2 M2*2 M1*3 M1*2 C*4 M2*3 M2*2', { sem: { spaces: 0, pairs: 50, lock: 1 } }, { fill: 49 });
  run('1.dead', '1.trap', 'M1*3 C*2 M2*2', { stuck: true }, { fill: 50 });
  run('2.hloe', '2.bare', 'P1 P2 P3 P1', { out: 'HLOE' });
  run('2.lol', '2.bare', 'P2 P3 P2', { out: 'LOL' });
  run('2.good', '2.full', 'P3 P2 P1*3 P1 P2*2 P3 P2 P1 P2*2 P3 P1 P2 P3', { out: 'HELLO', stuck: true });
  run('2.bad', '2.trap', 'P1*5 P2*3 P3*2 P2*2', { out: 'HELOL' });
  const ORD = ['A1 A2 B1 B2', 'A1 B1 A2 B2', 'A1 B1 B2 A2', 'B1 A1 B2 A2', 'B1 A1 A2 B2', 'B1 B2 A1 A2'], VAL = [13, 12, 11, 11, 12, 13];
  ORD.forEach((o, i) => run('3a.' + i, '3.bare', o.replace(/(\w)1/g, '$1*2').replace(/(\w)2/g, (x, p) => p), { cnt: VAL[i], log: o }));
  run('3b.r1', '3b.full', 'A*3 B*4 A*2 B', { cnt: 12, log: ORD[1], done: true });
  run('3b.r2', '3b.full', 'B*4 A*5 B', { cnt: 12, log: ORD[4], done: true });
  run('3b.bad', '3b.one', 'A*2 B*5 A', { stuck: true });
  run('3c.r1', '3c.full', 'A*4 B*5 A', { cnt: 11, log: ORD[2], done: true });
  run('3c.r2', '3c.full', 'B*4 A*5 B', { cnt: 12, log: ORD[4], done: true });
  run('3c.bad', '3c.lock', 'A*2 B A*3 B*4', { cnt: 13, done: true });
  run('4a.bad', '4.bare', 'P1 P2 P1 P2', { log: 'A C B D' });
  run('4a.good', '4a.full', 'P2 P1*3 P2*2', { log: 'A B C D', done: true });
  run('4a.wrong', '4a.trap', 'P2*2 P1', { log: 'C A' });
  run('4b.r1', '4b.full', 'P1*2 P2 P1*2 P2*3', { log: 'A B C D', done: true });
  run('4b.r2', '4b.full', 'P2*2 P1 P2*2 P1*3', { log: 'C D A B', done: true });
  run('4b.wrong', '4b.trap', 'P1 P2', { stuck: true, log: '' });
  run('4c.bad', '4.bare', 'P1*2 P2*2', { log: 'A B C D' });
  run('4c.good', '4c.full', 'P1*3 P2*4 P1', { log: 'A C D B', done: true });
  run('4c.wrong', '4c.trap', 'P1*2 P2*2', { stuck: true, log: 'A C' });
  run('5.look', '5.bare', 'D1*2 U1*2 D1 U1 D1 U1', { done: true }, { procs: { D1: 'Down', U1: 'Up' } });
  run('5.ok', '5.naive', 'D1*5 U1*2 D1 U1*3 D1*4 U1*5', { done: true }, { procs: { D1: 'Down', U1: 'Up' } });
  run('5.dead', '5.naive', 'D1*5 D2*5 D3*5 U1*3 D1 D2 D3', { stuck: true });
  run('5.good', '5.full', 'D1*5 D2*5 D3*5 U1 D1*3 U1 D1*2 U1*3 D2 U1*5 D2*4 D3*5', { done: true });
  run('5.wrong', '5.trap', 'D1*5 D2*5 D3*5 U1*2 D1 D2 D3', { stuck: true });
  run('6a.r0', '6a.0', 'P1 P2 P3', { stuck: true });
  run('6a.r2', '6a.2', 'P1*2 P2*2', { bad: 'two inside' });
  run('6a.r1', '6a.1', 'P1*2 P2 P3 P1 P2*2 P3*2', { done: true });
  run('6b.r1', '6b1', 'P1 P2 P3 P1 P2*3 P2 P1*3 P3*6', { done: true, out: '213' });
  run('6b.r2', '6b2', 'P1 P3*2 P1 P3 P2', { stuck: true, out: '' });
  run('6b.luck', '6b2', 'P1*5 P2*5 P3*7', { done: true, out: '123' });
  run('6b.r3', '6b3', 'P1 P3*2 P1 P3 P3*4 P1*3 P2*5', { done: true, out: '312' });

  root.Worksheet = { V, R, ORD, VAL, CAP, make, step, finished, asleep, stuck, opsOf, effect, parse };
})(typeof window !== 'undefined' ? window : globalThis);
