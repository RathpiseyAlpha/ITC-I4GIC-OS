// The worksheet lesson: tries every interleaving of every version shown in worksheet-lesson.html.
//   node tools/test_worksheet.cjs
// 1. the runs the page plays: every scripted step really moves (or falls asleep) and ends as its caption says
// 2. every answer holds in every order, and (problems 3 and 4) still allows every order that gives the right result
// 3. every trap fails, in the way the page says it fails
// 4. "two semaphores are needed" (3B, 3C, 4C): no placement of up to two calls per gap works with one semaphore
const path = require('path');
require(path.join(__dirname, '../lectures/visualizations/worksheet-sim.js'));
const W = globalThis.Worksheet;
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };

/* ---- a search over all interleavings. A signal here only adds one, and any process may take it: that covers every
        way a real semaphore can choose whom to wake, including a process that takes back its own signal. ---- */
function explore(v, o) {
  o = o || {};
  const names = Object.keys(o.procs || v.procs), tpl = o.procs || v.procs;
  const ops = {}; for (const k in v.code) ops[k] = v.code[k].map(W.parse);
  const s0 = { names, pc: names.map(() => 0), sem: Object.assign({}, v.sems, o.sems), out: [], cnt: 10, reg: {}, log: [], cap: o.cap || 4, buf: [], inP: 0, outP: 0, hold: [], shipped: 0, uid: 0, at: {}, inside: [], bad: null };
  names.forEach(k => { s0.reg[k] = null; s0.at[k] = 'start'; });
  if (o.cap) s0.buf = Array(o.cap).fill(null);
  const key = s => {
    const ps = names.map((k, i) => tpl[k] + s.pc[i] + (s.reg[k] == null ? '' : ':' + s.reg[k]) + (o.cap ? k : ''));
    if (o.sym) ps.sort();
    return ps.join(',') + '|' + Object.values(s.sem) + '|' + (o.noOut ? '' : s.out.map(x => x.ch).join('')) + '|' + s.cnt + '|' + (o.logKey ? s.log.join('') : '') + '|' + s.buf.map(b => b ? b.m + b.n : '-').join('') + s.inP + s.outP + s.hold.map(b => b.m + b.n).join('');
  };
  const copy = s => ({ names, pc: s.pc.slice(), sem: { ...s.sem }, out: s.out.slice(), cnt: s.cnt, reg: { ...s.reg }, log: s.log.slice(), cap: s.cap, buf: s.buf.slice(), inP: s.inP, outP: s.outP, hold: s.hold.slice(), shipped: 0, uid: 0, at: { ...s.at }, inside: s.inside.slice(), bad: null });
  const seen = new Set([key(s0)]), q = [s0], res = { states: 0, bad: new Set(), dead: [], ends: [], big: false };
  while (q.length) {
    const s = q.pop(); res.states++; let moved = false;
    if (res.states > (o.max || 3e6)) { res.big = true; break; }
    for (let i = 0; i < names.length; i++) {
      const code = ops[tpl[names[i]]], op = code[s.pc[i]];
      if (!op || (op.t === 'wait' && s.sem[op.s] <= 0)) continue;
      moved = true; const t = copy(s);
      if (op.t === 'wait') t.sem[op.s]--;
      else if (op.t === 'signal') { t.sem[op.s]++; t.inside = t.inside.filter(x => x !== names[i]); }
      else W.effect(t, names[i], op);
      if (++t.pc[i] < code.length && code[t.pc[i]].t === 'goto') t.pc[i] = 0;
      if (t.bad) { res.bad.add(t.bad); continue; }
      if (o.stop && o.stop(t)) { res.bad.add(o.stop(t)); continue; }
      const k = key(t); if (!seen.has(k)) { seen.add(k); q.push(t); }
    }
    if (!moved) (s.pc.every((p, i) => p >= ops[tpl[names[i]]].length) ? res.ends : res.dead).push(s);
  }
  return res;
}
const V = W.V, word = x => s => x.startsWith(s.out.map(y => y.ch).join('')) ? null : 'wrong word';
const text = s => s.out.map(y => y.ch).join('');

/* ---- 1. the runs ---- */
for (const [name, r] of Object.entries(W.R)) {
  const s = W.make(r.v, r.o);
  r.seq.forEach((p, i) => { ok(!s.bad || name === '1.mixed', name + ' goes on after a broken rule at step ' + i); ok(W.step(s, p) !== null, name + ': step ' + i + ' (' + p + ') does nothing'); });
  const e = r.end;
  ok((s.bad || undefined) === e.bad, name + ' bad=' + s.bad);
  if ('out' in e) ok(text(s) === e.out, name + ' printed ' + text(s));
  if ('cnt' in e) ok(s.cnt === e.cnt, name + ' counter ' + s.cnt);
  if ('log' in e) ok(s.log.join(' ') === e.log, name + ' order ' + s.log.join(' '));
  if ('shipped' in e) ok(s.shipped === e.shipped, name + ' shipped ' + s.shipped);
  if (e.sem) for (const k in e.sem) ok(s.sem[k] === e.sem[k], name + ' ' + k + '=' + s.sem[k]);
  ok(W.stuck(s) === !!e.stuck, name + ' stuck=' + W.stuck(s));
  if (e.done) ok(s.names.every(p => W.finished(s, p)), name + ' not everyone finished: ' + JSON.stringify(s.pc));
}

/* ---- 2 and 3. problem by problem ---- */
{ // 1: three machines, and a small buffer of 4 slots so that full and empty both happen (spaces = 2)
  const procs = { M1: 'P', M2: 'P', M3: 'P', C: 'C' }, go = (v, sems) => explore(V[v], { procs, cap: 4, sems });
  let r = go('1.full', { spaces: 2 }); ok(!r.bad.size && !r.dead.length && !r.big, '1.full ' + [...r.bad] + ' dead ' + r.dead.length); console.log('  1 answer:', r.states, 'states');
  ok(go('1.bare').bad.has('empty') && go('1.bare').bad.has('mixed') && go('1.bare').bad.has('overflow'), '1.bare breaks all three');
  r = go('1.pairs'); ok(!r.bad.has('empty') || r.bad.has('mixed'), '1.pairs'); ok(r.bad.has('overflow'), '1.pairs still overflows');
  r = go('1.spaces', { spaces: 2 }); ok(r.bad.has('mixed'), '1.spaces still mixes pairs');
  r = go('1.trap', { spaces: 2 }); ok(r.dead.length > 0 && !r.bad.size, '1.trap deadlocks');
  const cl = { ...V['1.full'], code: { P: V['1.full'].code.P, C: ['wait(pairs)', 'wait(lock)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'signal(lock)', 'signal(spaces)', 'package and ship', 'go to CLoop'] } };
  r = explore(cl, { procs, cap: 4, sems: { spaces: 2 } }); ok(!r.bad.size && !r.dead.length, 'a lock in the consumer too (Activity 5) is safe');
  // the lock taken first is harmless when the consumer does not use it (what the page says)
  const swap = { ...V['1.full'], code: { P: ['produce P1, P2', 'wait(lock)', 'wait(spaces)', 'place P1 in buffer', 'place P2 in buffer', 'signal(lock)', 'signal(pairs)', 'go to PLoop'], C: V['1.full'].code.C } };
  r = explore(swap, { procs, cap: 4, sems: { spaces: 2 } }); ok(!r.bad.size && !r.dead.length, 'lock first, consumer without lock');
  // two waits on single slots: two machines can each hold one slot and wait for ever (small buffer)
  const slots = { ...V['1.full'], sems: { spaces: 2, lock: 1, pairs: 0 }, code: { P: ['produce P1, P2', 'wait(spaces)', 'wait(spaces)', 'wait(lock)', 'place P1 in buffer', 'place P2 in buffer', 'signal(lock)', 'signal(pairs)', 'go to PLoop'], C: ['wait(pairs)', 'fetch P1 from buffer', 'fetch P2 from buffer', 'signal(spaces)', 'signal(spaces)', 'package and ship', 'go to CLoop'] } };
  r = explore(slots, { procs, cap: 2 }); ok(r.dead.length > 0, 'counting single slots can deadlock when the buffer is tiny');
}
{ // 2
  const can = w => { const seen = explore(V['2.bare'], { stop: word(w), max: 5000 }); return seen; };
  const reach = w => { let hit = false; explore(V['2.bare'], { max: 20000, stop: s => { if (text(s) === w) hit = true; return w.startsWith(text(s)) && text(s) !== w ? null : 'x'; } }); return hit; };
  ok(!reach('LEHO') && reach('HLOE') && reach('LOL'), '2A NO YES YES');
  for (const v of ['2.full', '2.alt']) { const r = explore(V[v], { stop: word('HELLO') }); ok(!r.bad.size && r.dead.length && r.dead.every(s => text(s) === 'HELLO'), v + ' prints HELLO once'); }
  ok(explore(V['2.trap'], { stop: word('HELLO'), max: 1e5 }).bad.size, '2.trap breaks');
  const ends = new Set(explore(V['2.trap']).dead.map(text)); ok(!ends.has('HELLO') && ends.has('HELLOO'), '2.trap never prints HELLO, at best HELLOO: ' + [...ends]);
}
const orders = (v, extra) => { const r = explore({ ...V[v], ...(extra || {}) }, { logKey: true }); return { dead: r.dead.length, set: [...new Set(r.ends.map(s => s.log.join(' ')))].sort(), cnt: [...new Set(r.ends.map(s => s.cnt))].sort() }; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b.slice().sort());
{ // 3
  ok(same(orders('3.bare').set, W.ORD), '3A six orders');
  const want = f => W.ORD.filter((_, i) => f(W.VAL[i]));
  let r = orders('3b.full'); ok(!r.dead && same(r.set, want(x => x === 12)), '3B all orders with 12, and only those: ' + r.set);
  r = orders('3c.full'); ok(!r.dead && same(r.set, want(x => x !== 13)), '3C all four orders: ' + r.set);
  ok(orders('3b.one').dead > 0, '3b.one leaves someone asleep');
  r = orders('3b.strict'); ok(!r.dead && same(r.cnt, [12]) && same(r.set, ['B1 A1 A2 B2']), 'wait(x) before the load: 12, but only one order left: ' + r.set);
  r = orders('3c.lock'); ok(!r.dead && same(r.cnt, [13]), '3c.lock always gives 13');
}
{ // 4
  const all = orders('4.bare').set, before = (o, a, b) => o.indexOf(a) < o.indexOf(b);
  let r = orders('4a.full'); ok(!r.dead && same(r.set, all.filter(o => before(o, 'B', 'C'))), '4A');
  ok(orders('4a.trap').set.some(o => before(o, 'C', 'B')), '4a.trap');
  r = orders('4b.full'); ok(!r.dead && same(r.set, all.filter(o => before(o, 'D', 'A') || before(o, 'B', 'C'))), '4B');
  r = orders('4b.trap'); ok(r.dead === 1 && !r.set.length, '4b.trap: nobody ever starts');
  const c = all.filter(o => before(o, 'A', 'D') && before(o, 'C', 'B'));
  r = orders('4c.full'); ok(!r.dead && same(r.set, c), '4C'); ok(c.length === 4, '4C allows four orders');
  r = orders('4c.oneside'); ok(!r.dead && same(r.set, c), '4C: only one side waits first is still right');
  r = orders('4c.trap'); ok(r.dead > 0 && !r.set.length, '4c.trap always deadlocks');
}
{ // 5: up to five people each way
  const crowd = (d, u) => Object.fromEntries([...Array(d)].map((_, i) => ['D' + (i + 1), 'Down']).concat([...Array(u)].map((_, i) => ['U' + (i + 1), 'Up'])));
  const go = (v, d, u) => explore(V[v], { procs: crowd(d, u), sym: true });
  for (const [d, u] of [[1, 1], [3, 1], [1, 3], [4, 4], [5, 5]]) { const r = go('5.full', d, u); ok(!r.bad.size && !r.dead.length && r.ends.length && !r.big, '5.full ' + d + '/' + u + ' ' + [...r.bad]); if (d === 5) console.log('  5 answer:', r.states, 'states'); }
  for (const [d, u] of [[3, 0], [2, 1], [1, 2], [0, 3]]) ok(!go('5.naive', d, u).dead.length, '5.naive looks fine with three people ' + d + '/' + u);
  ok(go('5.naive', 3, 1).dead.length && !go('5.naive', 3, 1).bad.size, '5.naive deadlocks with 3 down and 1 up');
  ok(go('5.trap', 3, 1).dead.length, '5.trap deadlocks with 3 down and 1 up');
  // the half-credit version: one person between the floors, one semaphore for both directions
  const half = { sems: { SU: 1 }, code: { Down: ['wait(SU)', ...V['5.bare'].code.Down, 'signal(SU)'], Up: ['wait(SU)', ...V['5.bare'].code.Up, 'signal(SU)'] } };
  let r = explore(half, { procs: crowd(3, 3), sym: true }); ok(!r.bad.size && !r.dead.length, '5 half credit');
  const both = l => ['wait(SU)', 'wait(SL)', ...l, 'signal(SL)', 'signal(SU)'];
  r = explore({ sems: { SU: 1, SL: 1 }, code: { Down: both(V['5.bare'].code.Down), Up: both(V['5.bare'].code.Up) } }, { procs: crowd(3, 3), sym: true }); ok(!r.bad.size && !r.dead.length, '5 half credit, both flights booked in one order');
}
{ // 6
  ok(explore(V['6a.0']).dead.length, '6A S=0'); ok(explore(V['6a.2']).bad.has('two inside'), '6A S=2');
  const r = explore(V['6a.1']); ok(!r.bad.size && !r.dead.length, '6A S=1');
  const d = v => explore(V[v], { noOut: true }).dead.length > 0;
  ok(!d('6b1') && d('6b2') && !d('6b3'), '6B NO YES NO');
}
{ // 4. one semaphore is not enough: 0, 1 or 2 calls in each of the three gaps, starting value 0 to 2
  const G = [[], ['w'], ['s'], ['w', 'w'], ['s', 's'], ['w', 's'], ['s', 'w']].map(g => g.map(x => x === 'w' ? 'wait(S)' : 'signal(S)'));
  const one = (lines1, lines2, procs, good) => {
    let found = 0;
    const mk = (l, a, b, c) => [...a, ...l[0], ...b, ...l[1], ...c];
    const L1 = [], L2 = []; for (const a of G) for (const b of G) for (const c of G) { L1.push(mk(lines1, a, b, c)); L2.push(mk(lines2, a, b, c)); }
    for (const x of L1) for (const y of L2) for (let S = 0; S < 3; S++) { if (fits(x, y, S, good)) found++; }
    return found;
  };
  // a small fast search: positions only, visible steps are the lines that are not semaphore calls
  const fits = (x, y, S, good) => {
    const seen = new Set(), st = [[0, 0, S, '']], got = new Set();
    while (st.length) {
      const [i, j, v, o] = st.pop(); let moved = false;
      for (const [who, l, p] of [[0, x, i], [1, y, j]]) {
        if (p >= l.length) continue; const c = l[p]; let nv = v, no = o;
        if (c === 'wait(S)') { if (v <= 0) continue; nv--; } else if (c === 'signal(S)') nv++; else { no = o + c; if (!good.some(g => g.startsWith(no))) return false; }
        moved = true; const t = who ? [i, j + 1, nv, no] : [i + 1, j, nv, no], k = t.join();
        if (!seen.has(k)) { seen.add(k); st.push(t); }
      }
      if (!moved) { if (i < x.length || j < y.length) return false; got.add(o); }
    }
    return got.size === good.length;
  };
  const names = { A1: 'a', A2: 'b', B1: 'c', B2: 'd' }, g = f => W.ORD.filter((_, i) => f(W.VAL[i])).map(o => o.split(' ').map(z => names[z]).join(''));
  const t0 = Date.now();
  ok(one([['a'], ['b']], [['c'], ['d']], null, g(v => v === 12)) === 0, '3B with one semaphore');
  ok(one([['a'], ['b']], [['c'], ['d']], null, g(v => v !== 13)) === 0, '3C and 4C with one semaphore');
  ok(one([['a'], ['b']], [['c'], ['d']], null, g(v => v === 13)) > 0, 'control: the lock is found with one semaphore');
  console.log('  one semaphore: all placements tried in', Date.now() - t0, 'ms');
}
console.log(fails ? fails + ' of ' + n + ' checks FAILED' : 'all ' + n + ' checks passed');
process.exit(fails ? 1 : 0);
