// Deadlock lesson (lectures/visualizations/deadlock-lesson.html): numbers, and every step of every chapter, without a browser.
//   node tools/test_deadlock_lesson.cjs
// The expected values below were worked out by a separate Python program (check_lesson_numbers.py, kept with the
// Week 11 deck), so a mistake in deadlock-data.js does not check itself.
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = path.join(__dirname, '../lectures/visualizations');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };
const same = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ': ' + JSON.stringify(a) + ' instead of ' + JSON.stringify(b));

const html = read('deadlock-lesson.html');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop();
const ctx = vm.createContext({ window: {}, console });
vm.runInContext(read('lesson-engine.js') + '\n' + read('deadlock-data.js') + '\n' + inline + '\n;globalThis.OUT={SC,DL,without,STUCK,VICTIM,ORDER,ASK2,DETAV};', ctx);
const { SC, DL, without, STUCK, VICTIM, ORDER, ASK2, DETAV } = ctx.OUT;

/* ---- numbers ---- */
const { BANK, DET, G } = DL, need = DL.needOf(BANK), av = DL.availOf(BANK.total, BANK.alloc);
same(need, [[5, 3, 1], [1, 1, 1], [2, 1, 3], [2, 1, 2], [3, 1, 2]], 'Need');
same(av, [2, 2, 2], 'Available');
same(DL.follow(av, need, BANK.alloc, ORDER.bank), [[2, 2, 2], [4, 3, 2], [4, 5, 4], [7, 5, 5], [8, 6, 6], [9, 6, 8]], 'Work, slide order');
same(DL.follow(av, need, BANK.alloc, ORDER.bank2).pop(), BANK.total, 'Work, the other order');
same(DL.scan(av, need, BANK.alloc).order, [1, 3, 2, 0, 4], 'plain scan');
same(DL.countSafe(av, need, BANK.alloc), 20, 'number of safe sequences');
const yes = DL.pretend(BANK, ...DL.ASK.yes), no = DL.pretend(BANK, ...DL.ASK.no);
ok(yes.ok, 'T3 (1,0,1) is granted'); same(yes.avail, [1, 2, 1], 'Available after it');
same(DL.follow(yes.avail, yes.need, yes.alloc, ORDER.bank), [[1, 2, 1], [3, 3, 1], [4, 5, 4], [7, 5, 5], [8, 6, 6], [9, 6, 8]], 'Work after granting');
ok(!no.ok && no.why === 'safe', 'T4 (2,1,2) is refused by the safety check'); same(no.avail, [0, 1, 0], 'Available if it were granted'); same(no.need[4], [1, 0, 0], 'what T4 would still need');
same(DETAV, [0, 0, 0], 'detection: Available');
same(DL.follow(DETAV, DET.req, DET.alloc, ORDER.detect), [[0, 0, 0], [0, 1, 0], [3, 1, 2], [5, 1, 3], [6, 2, 4], [6, 3, 5]], 'detection: Work');
same(STUCK, [1, 2, 3, 4], 'detection: who is stuck after T2 asks for one more C');
STUCK.forEach(v => same(without(v).left, [], 'ending T' + v + ' frees the others')); same(VICTIM, 4, 'the victim');
const g = k => [G[k].inst, G[k].edges, G[k].threads];
same(DL.ring(G.none.edges).length, 0, 'first graph has no ring'); same(DL.stuck(...g('none')), [], 'first graph');
same(DL.ring(G.single.edges).length, 4, 'second graph: a ring of two threads'); same(DL.stuck(...g('single')), ['T0', 'T1', 'T2'], 'second graph');
same(DL.ring(G.several.edges).length, 4, 'third graph has a ring'); same(DL.stuck(...g('several')), [], 'third graph');
same(DL.stuck(...g('pool')), ['T0', 'T1', 'T2'], 'pool of 3');
same(DL.ring(G.claims.edges).length, 0, 'claims: no ring at first');

/* ---- nothing from Class Activity 7, which is graded ---- */
ok(JSON.stringify(BANK.total) !== '[10,5,7]' && JSON.stringify(DET.total) !== '[2,1,2]', 'Class Activity 7 data');

/* ---- every step ---- */
const steps = b => (Array.isArray(b.do) ? b.do : [b.do]).filter(f => typeof f === 'function');
const plain = h => h.replace(/<br>/g, ' ').replace(/<[^>]+>/g, '');
same(SC.length, 17, 'chapters');
let beats = 0, frames = 0;
const look = (sc, m, tag) => {
  frames++;
  const items = sc.view(m).filter(Boolean), keys = items.map(i => (i.t === 'edge' || i.t === 'arrow' ? i.t + ' ' : '') + i.k);   // lines have their own names
  ok(new Set(keys).size === keys.length, tag + ' two items with one name: ' + keys.filter((k, i) => keys.indexOf(k) !== i));
  for (const i of items) {
    const txt = JSON.stringify(i); ok(!/undefined|NaN|null,null,null\]\}$/.test(txt), tag + ' ' + i.k + ' has a missing value');
    const pts = i.t === 'edge' ? [i.a, i.b] : i.t === 'arrow' ? i.pts : [[i.x, i.y], [i.x + (i.w || 0), i.y + (i.h || 0)]];
    pts.forEach(p => ok(p[0] >= 20 && p[0] <= 1260 && p[1] >= 50 && p[1] <= 590, tag + ' ' + i.k + ' outside the picture: ' + p));
  }
  return JSON.stringify(items);
};
SC.forEach((sc, s) => {
  let m = sc.init();
  sc.beats.forEach((b, i) => {
    beats++;
    const tag = 'ch ' + (s + 1) + ' step ' + (i + 1); let last;
    ok(b.cap && b.more, tag + ' has both texts'); ok(plain(b.cap).length <= 125, tag + ' caption is long: ' + plain(b.cap).length);
    ok(plain(b.more).length <= 170, tag + ' second line is long: ' + plain(b.more).length);
    steps(b).forEach((f, j) => { f(m); last = look(sc, m, tag + '.' + (j + 1)); });
    let r = sc.init(); for (let k = 0; k <= i; k++) steps(sc.beats[k]).forEach(f => f(r));   // what going back shows
    ok(look(sc, r, tag + ' again') === last, tag + ' looks different when rebuilt');
  });
});
console.log(SC.length + ' chapters, ' + beats + ' steps, ' + frames + ' pictures, ' + n + ' checks, ' + fails + ' failed');
process.exit(fails ? 1 : 0);
