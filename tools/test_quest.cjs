// Semaphore Quest: tests of the public engine and levels (no answers in here: the reference answers are private).
//   node tools/test_quest.cjs            every level for 40 seeds: the examples play without a violation, every empty
//                                        puzzle fails, the deadlock cards are what they say, the race values are numbers
//   node tools/test_quest.cjs check      read [{stage, ed}] on stdin, print the engine's verdicts (for the Python copy)
//   node tools/test_quest.cjs specs N    print the Try and Solve stages of every level for seeds 1..N (for the Python copy)
const path = require('path');
require(path.join(__dirname, '../lectures/visualizations/quest-engine.js'));
require(path.join(__dirname, '../lectures/visualizations/quest-levels.js'));
const E = globalThis.QuestEngine, L = globalThis.QuestLevels;
const mode = process.argv[2];

if (mode === 'check') {
  let buf = ''; process.stdin.on('data', d => buf += d); process.stdin.on('end', () => {
    const out = JSON.parse(buf).map(c => { const r = E.check(c.stage, c.ed); return { ok: r.ok, kind: r.kind || null, msg: r.msg || null, order: r.order || null, tiles: r.tiles, trace: r.trace ? r.trace.map(t => t.i) : null }; });
    process.stdout.write(JSON.stringify(out));
  });
} else if (mode === 'specs') {
  const n = +process.argv[3] || 10, out = {};
  for (let seed = 1; seed <= n; seed++) L.LEVELS.forEach((lv, li) => { out[seed + '/' + li] = L.make(li, seed).slice(1); });
  process.stdout.write(JSON.stringify(out));
} else {
  let fails = 0, n = 0;
  const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };
  const t0 = Date.now();
  for (let seed = 1; seed <= 40; seed++) {
    L.LEVELS.forEach((lv, li) => {
      L.make(li, seed).forEach((st, si) => {
        const tag = lv.id + '/' + si + ' seed ' + seed;
        ok(!st.sol || st.kind === 'watch', tag + ' a Try or Solve stage carries an answer');
        if (st.kind === 'watch') {
          const r = E.play(st.stage, L.solutionEdit(E, st), st.schedule);
          ok(r.steps.every(x => !x.viol), tag + ' the example has a violation');
          ok(r.steps.length === st.schedule.length, tag + ' schedule length');
        } else if (st.kind === 'program') {
          const r = E.check(st.stage, E.emptyEdit(st.stage));
          ok(!r.ok, tag + ' the empty puzzle passes');
          ok(st.hint && typeof st.hint.text === 'string', tag + ' no hint');
        } else if (st.kind === 'predict') {
          ok(st.orders.every(o => Number.isInteger(E.raceValue(st.start, st.adds, o))), tag + ' race values');
        } else if (st.kind === 'classify') {
          const want = { ordered: true, cycle: false, roomy: true };
          for (const c of st.cards) { const r = E.check(c.stage, E.emptyEdit(c.stage)); ok(r.ok === want[c.k], tag + ' card ' + c.k); }
        }
      });
    });
  }
  console.log(n + ' checks, ' + fails + ' failed, ' + (Date.now() - t0) + ' ms');
  process.exit(fails ? 1 : 0);
}
