/* Data and algorithms of the deadlock lesson (deadlock-lesson.html). No drawing here, so tools/test_deadlock_lesson.cjs
   can check every number. The banker's and detection data are the same as in the Week 11 slides.
   An edge of a graph is {t:'T0', r:'R1', kind:'req' | 'asg' | 'claim', dot: instance number (asg only)}, kept by name. */
(function (root) {
  const add = (a, b) => a.map((v, i) => v + b[i]);
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const le = (a, b) => a.every((v, i) => v <= b[i]);
  const sum = (rows, n) => rows.reduce(add, Array(n).fill(0));
  const availOf = (total, alloc) => sub(total, sum(alloc, total.length));
  const needOf = d => d.max.map((m, i) => sub(m, d.alloc[i]));

  /* full scan from the first row each time: who can finish, and who is left over */
  function scan(work, want, alloc) {
    const left = alloc.map((_, i) => i), order = [];
    for (;;) {
      const i = left.find(j => le(want[j], work));
      if (i === undefined) return { order, left };
      work = add(work, alloc[i]); order.push(i); left.splice(left.indexOf(i), 1);
    }
  }
  /* finish the rows in a given order; every one must fit. Returns the Work vector before each, and the last one */
  function follow(work, want, alloc, order) {
    const out = [work];
    for (const i of order) {
      if (!le(want[i], work)) throw new Error('row ' + i + ' does not fit in ' + work);
      work = add(work, alloc[i]); out.push(work);
    }
    return out;
  }
  function countSafe(work, want, alloc, left) {
    left = left || alloc.map((_, i) => i);
    if (!left.length) return 1;
    return left.filter(i => le(want[i], work)).reduce((n, i) => n + countSafe(add(work, alloc[i]), want, alloc, left.filter(j => j !== i)), 0);
  }
  /* the state after pretending to grant a request */
  function pretend(d, i, req) {
    const need = needOf(d), avail = availOf(d.total, d.alloc);
    if (!le(req, need[i])) return { ok: false, why: 'need' };
    if (!le(req, avail)) return { ok: false, why: 'available' };
    const alloc = d.alloc.map((r, j) => j === i ? add(r, req) : r), n2 = need.map((r, j) => j === i ? sub(r, req) : r), a2 = sub(avail, req);
    return { ok: scan(a2, n2, alloc).left.length === 0, why: 'safe', alloc, need: n2, avail: a2 };
  }

  /* ---- graphs ---- */
  const outOf = e => e.kind === 'asg' ? [e.r, e.t] : [e.t, e.r];
  /* the names of the edges of one ring, or [] */
  function ring(edges) {
    const names = Object.keys(edges);
    const walk = (node, path) => {
      for (const n of names) {
        const [a, b] = outOf(edges[n]);
        if (a !== node) continue;
        const at = path.findIndex(p => outOf(edges[p])[0] === b);
        if (at >= 0) return path.slice(at).concat(n);
        const r = a === b ? null : walk(b, path.concat(n));
        if (r) return r;
      }
      return null;
    };
    for (const n of names) { const r = walk(outOf(edges[n])[0], []); if (r) return r; }
    return [];
  }
  const freeOf = (inst, edges, r) => { const used = Object.values(edges).filter(e => e.kind === 'asg' && e.r === r).map(e => e.dot); return Array.from({ length: inst[r] }, (_, i) => i).filter(i => !used.includes(i)); };
  /* the threads that can never finish */
  function stuck(inst, edges, threads) {
    const rs = Object.keys(inst), count = (t, kind) => rs.map(r => Object.values(edges).filter(e => e.t === t && e.r === r && e.kind === kind).length);
    const alloc = threads.map(t => count(t, 'asg')), want = threads.map(t => count(t, 'req'));
    return scan(availOf(rs.map(r => inst[r]), alloc), want, alloc).left.map(i => threads[i]);
  }
  /* one move of a running system: grant a request that can be met, else let a thread that waits for nothing finish */
  function move(inst, edges, threads, done) {
    for (const [n, e] of Object.entries(edges)) if (e.kind === 'req') { const f = freeOf(inst, edges, e.r); if (f.length) { edges[n] = { ...e, kind: 'asg', dot: f[0] }; return 'grant ' + n; } }
    const t = threads.find(q => !done.includes(q) && !Object.values(edges).some(e => e.t === q && e.kind === 'req'));
    if (!t) return null;
    for (const n of Object.keys(edges)) if (edges[n].t === t) delete edges[n];
    done.push(t); return 'finish ' + t;
  }

  const asg = (r, t, dot) => ({ t, r, kind: 'asg', dot: dot || 0 }), req = (t, r) => ({ t, r, kind: 'req' }), claim = (t, r) => ({ t, r, kind: 'claim' });
  const G = {
    none: { inst: { R1: 1, R2: 2 }, threads: ['T0', 'T1', 'T2'], edges: { a: asg('R1', 'T0'), b: asg('R2', 'T1', 0), c: req('T1', 'R1'), d: req('T2', 'R1') } },
    single: { inst: { R1: 1, R2: 1, R3: 1 }, threads: ['T0', 'T1', 'T2'], edges: { a: asg('R1', 'T0'), b: asg('R2', 'T1'), e: asg('R3', 'T2'), f: req('T0', 'R2'), c: req('T1', 'R1'), d: req('T2', 'R1') } },
    several: { inst: { R1: 2, R2: 2 }, threads: ['T1', 'T2', 'T3', 'T4'], edges: { b: asg('R2', 'T1', 1), g: asg('R1', 'T2', 1), h: asg('R1', 'T3', 0), i: asg('R2', 'T4', 0), c: req('T1', 'R1'), j: req('T3', 'R2') } },
    pool: { inst: { P: 3 }, threads: ['T0', 'T1', 'T2'], edges: { a0: asg('P', 'T0', 0), a1: asg('P', 'T1', 1), a2: asg('P', 'T2', 2), b0: req('T0', 'P'), b1: req('T1', 'P'), b2: req('T2', 'P') } },
    claims: { inst: { R1: 1, R2: 1 }, threads: ['T0', 'T1', 'T2'], edges: { a: asg('R1', 'T0'), f: claim('T0', 'R2'), c: claim('T1', 'R1'), k: claim('T1', 'R2'), l: claim('T2', 'R2') } }
  };

  const NAMES = ['T0', 'T1', 'T2', 'T3', 'T4'], COLS = ['A', 'B', 'C'];
  const BANK = { total: [9, 6, 8], alloc: [[1, 0, 2], [2, 1, 0], [3, 0, 1], [0, 2, 2], [1, 1, 1]], max: [[6, 3, 3], [3, 2, 1], [5, 1, 4], [2, 3, 4], [4, 2, 3]] };
  const DET = { total: [6, 3, 5], alloc: [[0, 1, 0], [2, 0, 1], [3, 0, 2], [1, 1, 1], [0, 1, 1]], req: [[0, 0, 0], [1, 0, 1], [0, 0, 0], [2, 0, 0], [0, 0, 2]] };
  const UNITS = { total: 10, max: [8, 4, 7], hold: [4, 2, 2] };

  root.DL = { add, sub, le, availOf, needOf, scan, follow, countSafe, pretend, ring, freeOf, stuck, move, asg, req, claim, G, NAMES, COLS, BANK, DET, UNITS,
    /* orders shown on the slides: checked with follow(), not computed */
    ORDER: { bank: [1, 3, 2, 4, 0], bank2: [1, 3, 2, 0, 4], detect: [0, 2, 1, 3, 4] },
    ASK: { yes: [3, [1, 0, 1]], no: [4, [2, 1, 2]] } };
})(typeof globalThis !== 'undefined' ? globalThis : window);
