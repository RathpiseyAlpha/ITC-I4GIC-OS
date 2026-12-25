/* The nine missions of the Deadlock Control Room: their texts, hints and drawings (for answer-room.js, which says what each
   part means), and check(), which judges an answer exactly as check_answer() of server/practice/playgrounds/deadlock.py
   does. The numbers come from the server in the class room, and from deadlock-samples.js on the public page.
   server/practice/test_deadlock_room.py compares the two checks. Change both files together. */
(function (root) {
  'use strict';
  const add = (a, b) => a.map((x, i) => x + b[i]), sub = (a, b) => a.map((x, i) => x - b[i]), fits = (a, b) => a.every((x, i) => x <= b[i]);
  const row = r => '(' + r.join(', ') + ')', names = rows => rows.map((_, i) => 'T' + i), TYPES = ['A', 'B', 'C'];

  /* ---------- the arithmetic, as in deadlock.py ---------- */
  function leftOver(work, want, alloc) {
    const left = alloc.map((_, i) => i), order = [];
    for (;;) { const i = left.find(j => fits(want[j], work)); if (i === undefined) return { left, order }; work = add(work, alloc[i]); order.push(i); left.splice(left.indexOf(i), 1); }
  }
  function after(s, t, r) { return { avail: sub(s.avail, r), alloc: s.alloc.map((x, i) => i === t ? add(x, r) : x), need: s.need.map((x, i) => i === t ? sub(x, r) : x) }; }
  function decide(s, t, r) { if (!fits(r, s.avail)) return 'free'; const n = after(s, t, r); return leftOver(n.avail, n.need, n.alloc).left.length ? 'unsafe' : 'grant'; }
  const state = v => ({ avail: v.alloc.reduce(sub, v.total), alloc: v.alloc, need: v.max.map((m, i) => sub(m, v.alloc[i])) });
  function night(v) { let s = state(v); const said = v.asks.map(([t, r]) => { const w = decide(s, t, r); if (w === 'grant') s = after(s, t, r); return w; }); return { said, avail: s.avail }; }
  const stuckIn = g => leftOver([0, 0, 0], g.req, g.alloc).left, deadlocked = g => stuckIn(g).some(t => g.alloc[t].some(Boolean));
  const smallest = needs => needs.reduce((n, k) => n + k - 1, 0) + 1;

  function held(t) { const out = []; t.lines.slice(0, t.at).forEach(l => { const [w, x] = l.split(' '); if (w === 'lock') out.push(x); else if (w === 'unlock') out.splice(out.indexOf(x), 1); }); return out; }
  const nextLock = t => t.lines[t.at].startsWith('lock ') ? t.lines[t.at].slice(5) : '';
  const arrowsOf = v => v.threads.flatMap(t => v.locks.map(x => held(t).includes(x) ? 'holds' : nextLock(t) === x ? 'asks' : 'none'));

  /* ---------- the checks ---------- */
  const bad = (n, of) => n + ' of ' + of + ' ' + (n === 1 ? 'is' : 'are') + ' not right.';
  const say = (ok, msg, marks) => ({ ok, msg, marks: marks || null }), count = l => l.filter(Boolean).length;
  const nums = a => a.map(x => /^\d{1,4}$/.test(x) ? Number(x) : -1);
  const CHECK = {
    read(v, a) {
      const want = arrowsOf(v), n = f => count(a.map((x, i) => f(x, want[i])));
      const turned = n((x, y) => x !== y && x !== 'none' && y !== 'none'), more = n((x, y) => y === 'none' && x !== 'none'), less = n((x, y) => x === 'none' && y !== 'none');
      const parts = [turned && turned + ' the wrong way round', more && more + ' too many', less && less + ' missing'].filter(Boolean);
      return parts.length ? say(false, 'Not yet. Arrows: ' + parts.join(', ') + '.') : say(true, 'The graph shows exactly this moment.');
    },
    cycle(v, a) { const n = count(v.map((g, i) => (a[i] === 'yes') !== deadlocked(g))); return n ? say(false, bad(n, 4) + ' Look for one thread that can still finish, and give back what it holds.') : say(true, 'All four are right.'); },
    pool(v, a) { const m = nums(a).map((x, i) => x === smallest(v[i])), n = count(m.map(x => !x)); return say(!n, n ? bad(n, 3) + ' Think of the worst moment: how many units can be out while nobody can finish?' : 'All three pools are as small as they can be.', m); },
    order(v, a) {
      const rule = a.slice(0, 4), mine = a.slice(4);
      for (const [name, [x, y]] of v.fixed) if (rule.indexOf(x) > rule.indexOf(y)) return say(false, 'Your order puts ' + y + ' before ' + x + ', but ' + name + ' locks ' + x + ' first, and you may not change it.');
      for (let i = 0; i < 2; i++) if (rule.indexOf(mine[i]) > rule.indexOf(mine[i + 1])) return say(false, 'Your order is good, but your program does not follow it: it locks ' + mine[i] + ' before ' + mine[i + 1] + '.');
      return say(true, 'Every program now follows one order, so no ring can close.');
    },
    need(v, a) { const s = state(v), want = s.avail.concat(...s.need.slice(1)), m = nums(a).map((x, i) => x === want[i]), n = count(m.map(x => !x));
      return say(!n, n ? bad(n, 12) + ' Need is Max minus Allocation. Available is the total minus everything that is given out.' : 'Need and Available are right.', m); },
    safe(v, a) {
      let work = v.avail;
      for (let n = 0; n < a.length; n++) { const i = Number(a[n].slice(1)); if (!fits(v.need[i], work)) return say(false, 'Stop at place ' + (n + 1) + ': ' + a[n] + ' needs ' + row(v.need[i]) + ', but Work is only ' + row(work) + '.'); work = add(work, v.alloc[i]); }
      return say(true, 'This order is safe: everybody can finish.');
    },
    ask(v, a) { const n = count(v.asks.map(([t, r], i) => a[i] !== decide(v, t, r))); return n ? say(false, bad(n, 3) + ' Is it free? Then pretend to give it, and look for a safe order.') : say(true, 'You decide like the banker.'); },
    stuck(v, a) {
      const left = leftOver(v.avail, v.req, v.alloc).left;
      if (a.some((x, i) => x === 'yes' && !left.includes(i))) return say(false, 'At least one thread that you marked can still finish. Look at what it asks for now, not at what it may ask for later.');
      return left.some(i => a[i] === 'no') ? say(false, 'At least one more thread can never finish.') : say(true, 'Exactly these threads are in the deadlock.');
    },
    night(v, a) {
      const r = night(v), n = count(r.said.map((w, i) => w !== a[i]));
      if (n) return say(false, bad(n, 6) + ' Every request that you grant changes the table for the next one.');
      return nums(a.slice(6)).join() === r.avail.join() ? say(true, 'A quiet night: nobody got stuck.') : say(false, 'All six decisions are right. What is free at the end is not: only granted requests take units away.');
    }
  };

  /* ---------- the drawings ---------- */
  let ids = 0;
  /* a resource-allocation graph: threads above, resources below, one dot for each instance.
     holds: [resource, thread, dot], asks: [thread, resource] */
  function rag(threads, res, holds, asks) {
    const k = 'rag' + ids++, long = Math.max(...res.map(r => r.name.length)) > 2, W = long ? 460 : 330, H = long ? 210 : 205, R = long ? 25 : 21, bw = Math.max(66, 18 + 10.5 * Math.max(...res.map(r => r.name.length))), bh = 54;
    const tx = i => W * (i + .5) / threads.length, rx = i => W * (i + .5) / res.length, ty = R + 5, ry = H - bh / 2 - 4;
    const dot = (r, d) => res[r].inst === 1 ? rx(r) : rx(r) + (d ? 15 : -15), dy = ry - 14;
    const end = (x0, y0, x1, y1, gap) => { const l = Math.hypot(x1 - x0, y1 - y0); return [x1 - (x1 - x0) * gap / l, y1 - (y1 - y0) * gap / l]; };
    let s = '<defs><marker id="' + k + 'h" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path class="mh" d="M0 0L10 5L0 10z"/></marker><marker id="' + k + 'q" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path class="mq" d="M0 0L10 5L0 10z"/></marker></defs>';
    res.forEach((r, i) => { s += '<rect class="r" x="' + (rx(i) - bw / 2) + '" y="' + (ry - bh / 2) + '" width="' + bw + '" height="' + bh + '" rx="9"/><text class="s" x="' + rx(i) + '" y="' + (ry + 19) + '">' + r.name + '</text>';
      for (let d = 0; d < r.inst; d++) s += '<circle class="d" cx="' + dot(i, d) + '" cy="' + dy + '" r="5.5"/>'; });
    threads.forEach((t, i) => { s += '<circle class="t" cx="' + tx(i) + '" cy="' + ty + '" r="' + R + '"/><text x="' + tx(i) + '" y="' + (ty + 6) + '">' + t + '</text>'; });
    holds.forEach(([r, t, d]) => { const x = dot(r, d || 0), [ex, ey] = end(x, dy, tx(t), ty, R + 2); s += '<line class="h" marker-end="url(#' + k + 'h)" x1="' + x + '" y1="' + dy + '" x2="' + ex + '" y2="' + ey + '"/>'; });
    asks.forEach(([t, r]) => { const lean = Math.max(-1, Math.min(1, (tx(t) - rx(r)) / 160)), x = rx(r) + (lean || (res[r].inst === 1 ? .35 : 0)) * (bw / 2 - 8), y = ry - bh / 2 - 2, [sx, sy] = end(x, y, tx(t), ty, R + 1);
      s += '<line class="q" marker-end="url(#' + k + 'q)" x1="' + sx + '" y1="' + sy + '" x2="' + x + '" y2="' + y + '"/>'; });
    const words = holds.map(([r, t]) => threads[t] + ' holds ' + res[r].name).concat(asks.map(([t, r]) => threads[t] + ' asks for ' + res[r].name));
    return '<svg class="rag" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Graph: ' + (words.join('; ') || 'no arrows yet') + '">' + s + '</svg>';
  }
  const KEYS = '<span class="key-h"></span>holds: lock → thread &nbsp; <span class="key-q"></span>asks: thread → lock';
  function graphOf(g) {
    const holds = [], asks = [];
    g.inst.forEach((_, r) => { let d = 0; g.alloc.forEach((x, t) => { if (x[r]) holds.push([r, t, d++]); }); });
    g.req.forEach((x, t) => x.forEach((n, r) => { if (n) asks.push([t, r]); }));
    return rag(names(g.alloc), g.inst.map((n, r) => ({ name: TYPES[r], inst: n })), holds, asks);
  }
  const prog = (name, lines, at) => '<div class="prog"><div class="nm">' + name + '</div>' + lines.map((l, i) => '<div class="ln' + (at == null ? '' : i < at ? ' ok' : i === at ? ' now' : '') + '"><span>' + (at == null ? '' : i < at ? '✓' : i === at ? '▶' : '') + '</span><span>' + l + '</span></div>').join('') + '</div>';
  /* a table of threads: groups of columns [title, rows of numbers or of cells] */
  function threads(rows, groups, q) {
    const n = groups[0][1][0].length, types = TYPES.slice(0, n);
    return { k: 'table', q, head: ['<th></th>' + groups.map(g => '<th class="g" colspan="' + g[1][0].length + '">' + g[0] + '</th>').join(''),
      '<th></th>' + groups.map(g => g[1][0].length === n ? types.map((x, i) => '<th' + (i ? '' : ' class="g"') + '>' + x + '</th>').join('') : '<th class="g"></th>').join('')],
    rows: rows.map((name, i) => [name].concat(...groups.map(g => g[1][i].map((c, j) => typeof c === 'object' ? Object.assign({ g: !j, label: g[0] + ' ' + types[j] }, c) : (j ? '' : '|') + c)))) };
  }
  const units = (name, r) => '<b>' + name + '</b> ' + TYPES.slice(0, r.length).map((x, i) => x + ' = <code>' + r[i] + '</code>').join(', ');
  const wants = (t, r) => '<b>T' + t + '</b> asks for <code>' + row(r) + '</code>';
  const SAY = [['grant', 'Grant'], ['free', 'Wait: not free'], ['unsafe', 'Wait: not safe']];
  const WORD = { grant: 'grant it', free: 'wait, it is not free', unsafe: 'wait, it is not safe' };
  const semi = l => l.join('; ');
  const list = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];

  /* ---------- the missions ---------- */
  const LIST = [
    { id: 'read', n: 1, title: 'Read the program', xp: 10, skill: 'resource graph',
      goal: 'Three threads stopped at this moment. Turn the programs into a graph: which arrows are there now?',
      idea: 'The arrow shows who has to act next. `lock → thread`: the lock is **held** by this thread. `thread → lock`: the thread **asks** for the lock and waits.',
      example: { title: 'An example', html: 'T5 has finished `lock lamp` and stands at `lock bell`. So there are two arrows: `lamp → T5` and `T5 → bell`.' },
      steps: () => ['Read each program from the top. ✓ means that the line is finished. ▶ marks the line where the thread is now.',
        'A finished `lock` without a finished `unlock`: the thread holds the lock.', '▶ at a `lock` line: the thread waits there. ▶ at another line: it runs and asks for nothing.', 'Choose one arrow, or none, for every pair. The graph below follows you.'],
      blocks: v => [{ html: '<div class="progs">' + v.threads.map(t => prog(t.name, t.lines, t.at)).join('') + '</div>' },
        { k: 'table', head: ['<th></th>' + v.locks.map(x => '<th>' + x + '</th>').join('')], rows: v.threads.map(t => [t.name].concat(v.locks.map(x => ({ label: x, opt: [['holds', x + ' → ' + t.name], ['asks', t.name + ' → ' + x], ['none', 'no arrow']] })))) },
        { live: a => { const holds = [], asks = []; v.threads.forEach((_, t) => v.locks.forEach((_, r) => { const x = a[3 * t + r]; if (x === 'holds') holds.push([r, t, 0]); if (x === 'asks') asks.push([t, r]); }));
          return rag(v.threads.map(t => t.name), v.locks.map(x => ({ name: x, inst: 1 })), holds, asks) + '<div class="muted">Your graph. ' + KEYS + '</div>'; } }],
      hints: v => ['Do the held locks first. For each thread, write down every `lock` with ✓, and cross out those with a finished `unlock`.',
        semi(v.threads.map(t => { const h = held(t); return t.name + ' holds ' + (h.length ? h.map(x => '`' + x + '`').join(' and ') : 'nothing'); })) + '.',
        semi(v.threads.map(t => { const x = nextLock(t); return t.name + (x ? ' waits for `' + x + '`' : ' waits for nothing'); })) + '. Every other pair has no arrow.'],
      after: '`jstack` prints this graph as text for a running Java program: each waiting thread, the lock it is waiting for, and the thread that holds it. If the arrows make a ring, it also says so.' },

    { id: 'cycle', n: 2, title: 'Stuck or not?', xp: 10, skill: 'cycles',
      goal: 'Four systems, and every unit is given out. In which of them is there a deadlock?',
      idea: 'No ring of arrows: no deadlock. A ring where every resource has **one** dot: deadlock. A ring with a resource of **two** dots: look again, because the second dot may belong to a thread that can finish.',
      example: { title: 'How to test a graph', html: 'Find a thread that asks for nothing. It can finish, so take away its arrows: its units are free again. Give them to a thread that waits, and repeat. If everybody goes, there was no deadlock.' },
      steps: () => ['Follow the arrows. Do they bring you back to where you started?', 'If there is a ring, look for a resource with two dots on it. Who holds the other dot?', 'Can this thread finish? Then it gives its unit back, and the ring opens.'],
      blocks: v => [{ html: '<span class="muted">' + KEYS.replace(/lock/g, 'resource') + '. One dot is one unit.</span>' }].concat(v.map((g, i) => ({ k: 'choice', pic: graphOf(g), q: '**Graph ' + (i + 1) + '**: is there a deadlock?', options: [['yes', 'Deadlock'], ['no', 'No deadlock']] }))),
      hints: v => ['For every graph, begin with the threads that have no dashed arrow going out. They ask for nothing, so they can finish.',
        'Who can finish at once? ' + semi(v.map((g, i) => { const f = names(g.alloc).filter((_, t) => !g.req[t].some(Boolean)); return 'graph ' + (i + 1) + ': ' + (f.length ? list(f) : 'nobody'); })) + '.',
        'What is left after everybody who can finish has gone: ' + semi(v.map((g, i) => { const l = stuckIn(g).map(t => 'T' + t); return 'graph ' + (i + 1) + ': ' + (l.length ? list(l) : 'nobody'); })) + '.'],
      after: 'A row lock in a database is a resource with one unit, so a ring always means deadlock there. PostgreSQL looks for a ring when a transaction has waited for one second, and ends one transaction of the ring.' },

    { id: 'pool', n: 3, title: 'The smallest pool', xp: 10, skill: 'counting',
      goal: 'How many units must a pool have, so that its threads can **never** deadlock?',
      idea: 'Think of the worst moment: every thread holds **one less** than it needs, and nothing is left. One more unit is enough: some thread gets it, finishes, and gives everything back.',
      example: { title: 'An example', html: '2 threads, each needs up to 3 units. Worst moment: 2 and 2 are out, and both wait. So 4 units can deadlock, and `2 × (3 − 1) + 1 = 5` can not.' },
      steps: () => ['Every thread takes its units one by one, and keeps them until it has all of them.', 'Count how many units are out at the worst moment.', 'Add one.'],
      blocks: v => v.map((needs, i) => ({ k: 'number', q: '**Pool ' + (i + 1) + '**: ' + (needs.every(x => x === needs[0]) ? needs.length + ' threads, each needs up to ' + needs[0] : needs.length + ' threads, which need up to ' + list(needs)) + ' units' })),
      hints: v => ['Units out at the worst moment = the sum of (need − 1) over all threads.', 'Pool 1: ' + v[0].length + ' threads hold ' + (v[0][0] - 1) + ' each. Pool 2: ' + v[1].length + ' threads hold ' + (v[1][0] - 1) + ' each. Pool 3: they hold ' + list(v[2].map(x => x - 1)) + '.',
        'Units out at the worst moment: ' + list(v.map((n, i) => (smallest(n) - 1) + ' in pool ' + (i + 1))) + '. The answer is one more, each time.'],
      after: 'Database connection pools are sized with this rule. The guide of HikariCP, a pool for Java, gives it as `threads × (connections each − 1) + 1`.' },

    { id: 'order', n: 4, title: 'Break the ring', xp: 10, skill: 'lock ordering',
      goal: 'These three programs can lock each other in a ring. Find one order for all four locks, and rewrite your program so that it follows it.',
      idea: 'Give the locks one order. If **every** program takes its locks in this order, nobody waits for an earlier lock while holding a later one, so no ring can close. The order must fit the programs that you cannot change.',
      example: { title: 'Tidy is not enough', html: 'From A to Z looks tidy, but it only works if every program really follows it.' },
      steps: v => ['`backup` and `report` come from a library: you may not change them. Each of them already tells you something about the order.', 'Put the four locks in one order that both of them follow.', 'Then put the lock lines of `' + v.mine[0] + '` in the same order.'],
      blocks: v => [{ html: '<div class="progs">' + v.fixed.map(f => prog(f[0] + ' 🔒', f[1].map(x => 'lock ' + x).concat('work'))).join('') + prog(v.mine[0] + ' (now)', v.mine[1].map(x => 'lock ' + x).concat('work')) + '</div>' },
        { k: 'order', q: '**The order of the locks**, for every program:', items: v.locks }, { k: 'order', q: '**Your program** `' + v.mine[0] + '` takes its locks like this:', items: v.mine[1].slice().sort() }],
      hints: v => { const [a, b] = v.fixed.find(f => f[0] === 'backup')[1], [c, d] = v.fixed.find(f => f[0] === 'report')[1], chain = b === c ? [a, b, d] : [c, d, b];
        return ['A program that takes X and then Y says: X comes before Y.', '`backup` says: `' + a + '` before `' + b + '`. `report` says: `' + c + '` before `' + d + '`. Together that is a chain of three.',
          'So the order must hold `' + chain.join('`, then `') + '`. The fourth lock, `' + v.locks.find(x => !chain.includes(x)) + '`, may stand anywhere. Your program then follows the same order.']; },
      after: 'The Linux kernel works like this. A comment at the top of `mm/rmap.c` writes down the order of the memory locks, and a checker called `lockdep` warns when some code breaks an order.' },

    { id: 'need', n: 5, title: 'Still to come', xp: 10, skill: 'Need and Available',
      goal: 'Before the banker can decide anything, it needs two things: what is free, and what every thread may still ask for.',
      idea: '**Allocation** is what a thread has now. **Max** is the most it will ever hold. **Need** is what may still come: `Need = Max − Allocation`.',
      example: { title: 'T0 is done for you', html: 'Look at its row: take away Allocation from Max, column by column.' },
      steps: v => ['Available: for each type, add up the Allocation column and take it away from the total ' + row(v.total) + '.', 'Need: for each thread, Max minus Allocation, column by column.', 'A quick test: Need is never negative.'],
      blocks: v => { const s = state(v); return [{ html: units('The system has:', v.total) },
        { k: 'table', q: '**Available now**', head: ['<th></th>' + TYPES.map(x => '<th>' + x + '</th>').join('')], rows: [['free'].concat(TYPES.map(x => ({ num: 1, label: x })))] },
        threads(names(v.alloc), [['Allocation', v.alloc], ['Max', v.max], ['Need', s.need.map((r, i) => i ? r.map(() => ({ num: 1 })) : r)]])]; },
      hints: v => { const s = state(v), sum = v.total.map((t, i) => t - s.avail[i]); return ['Do one column at a time. It is easy to take Max for Need: Need is only the part that is missing.', 'The Allocation columns add up to ' + row(sum) + '. Take this away from ' + row(v.total) + '.', 'Available is ' + row(s.avail) + '. The Need of T1 is ' + row(s.need[1]) + ', and that of T2 is ' + row(s.need[2]) + '.']; },
      after: 'An ordinary program never tells the system its Max, so Linux and Windows cannot run the banker for it. It is used where the limits are known before the start, for example in some embedded systems.' },

    { id: 'safe', n: 6, title: 'Who can finish?', xp: 10, skill: 'safe order',
      goal: 'Find a safe order: one after the other, every thread gets all it needs, finishes, and gives everything back.',
      idea: 'Start with `Work = Available`. A thread can go next if its **whole** Need row fits in Work, not only one column. When it finishes, add its Allocation to Work.',
      example: { title: 'One column is not enough', html: 'With Work `(4, 1, 2)`, a Need of `(1, 2, 0)` does not fit: B is too big.' },
      steps: () => ['Write Work on paper.', 'Find a thread whose Need fits in all three columns, and press it.', 'Add its Allocation to Work, and look again. There can be more than one right order: every right one counts.'],
      blocks: v => [{ html: units('Available now:', v.avail) }, threads(names(v.alloc), [['Allocation', v.alloc], ['Need', v.need]]), { k: 'order', q: '**A safe order**', items: names(v.alloc) }],
      hints: v => { const o = leftOver(v.avail, v.need, v.alloc).order, w1 = add(v.avail, v.alloc[o[0]]); return ['Go through the threads from the top, and stop at the first column that does not fit.', 'T' + o[0] + ' can go first: ' + row(v.need[o[0]]) + ' fits in ' + row(v.avail) + '. Then Work is ' + row(w1) + '.', 'After T' + o[0] + ', take T' + o[1] + '. Then Work is ' + row(add(w1, v.alloc[o[1]])) + '.']; },
      after: 'A safe order is a promise, not a timetable. The threads still run together. It only says: whatever they ask for, there is one way for everybody to finish.' },

    { id: 'ask', n: 7, title: 'Grant or wait?', xp: 10, skill: 'the banker’s decision',
      goal: 'Three requests arrive. Decide each one as the banker does.',
      idea: 'Two questions. **Is it free?** If not, the thread waits. **Is it safe?** Pretend to give it, and look for a safe order. If there is none, the thread waits, although the units are free.',
      example: { title: 'The three requests do not add up', html: 'Decide each request alone, always from the table on this page. All three are within the thread’s Need.' },
      steps: () => ['Compare the request with Available, column by column.', 'If it fits, change the table on paper: Available goes down, the thread’s Allocation goes up, its Need goes down.', 'Now look for a safe order. If nobody can go first, you are done: it is not safe.'],
      blocks: v => [{ html: units('Available now:', v.avail) }, threads(names(v.alloc), [['Allocation', v.alloc], ['Need', v.need]])].concat(v.asks.map(([t, r]) => ({ k: 'choice', q: wants(t, r), options: SAY }))),
      hints: v => { const free = v.asks.filter(([, r]) => fits(r, v.avail)); return ['First look only at Available. A request that is bigger in one column has to wait at once.',
        'What Available would become: ' + semi(free.map(([t, r]) => 'for T' + t + ' ' + row(sub(v.avail, r)))) + '. Can anybody finish with that?',
        'Who could go first? ' + semi(free.map(([t, r]) => { const n = after(v, t, r), f = names(n.need).filter((_, i) => fits(n.need[i], n.avail)); return 'after T' + t + '’s request ' + (f.length ? list(f) : 'nobody'); })) + '. Go on from there until all four have finished, or until nobody fits.']; },
      after: 'This is where the name comes from: a bank must not lend out all its money, even if a customer’s wish is small, when it could then no longer serve anybody in full.' },

    { id: 'stuck', n: 8, title: 'Who is stuck?', xp: 10, skill: 'detection',
      goal: 'Here nobody asked a banker. Some threads are in a deadlock **now**. Mark every thread that can never finish.',
      idea: 'Detection is the same walk as before, but with what each thread asks for **now**. What it may ask for later does not count: unsafe is a warning, a deadlock is a fact.',
      example: { title: 'Which column?', html: 'A thread that asks for `(0, 0)` now is not waiting. It can finish and give everything back, even if it may ask for more later.' },
      steps: () => ['Start with `Work = Available`.', 'Find a thread whose request **now** fits in Work. It finishes: add its Allocation to Work.', 'Repeat until nobody fits. Mark everybody who is left.'],
      blocks: v => [{ html: units('Available now:', v.avail) }, threads(names(v.alloc), [['Allocation', v.alloc], ['Asks for now', v.req], ['May ask later', v.need], ['Never finishes', v.alloc.map(() => [{ tick: 'can never finish' }])]])],
      hints: v => { const r = leftOver(v.avail, v.req, v.alloc); return ['Cover the group “May ask later” with your hand. You do not need it.', 'T' + r.order[0] + ' can finish first: it asks for ' + row(v.req[r.order[0]]) + ' and ' + row(v.avail) + ' is free. Then Work is ' + row(add(v.avail, v.alloc[r.order[0]])) + '.',
        list(r.order.map(i => 'T' + i)) + ' can finish, in this order. Then Work is ' + row(r.order.reduce((w, i) => add(w, v.alloc[i]), v.avail)) + '. Whose request fits now?']; },
      after: 'MySQL looks for such threads when a transaction has to wait for a row. It rolls one of them back, so that the others can go on, and its program gets an error and tries again.' },

    { id: 'night', n: 9, title: 'The night shift', xp: 20, skill: 'the banker, six times', boss: true,
      goal: 'You are the banker tonight. Six requests arrive, one after the other. Decide each one, and keep the table up to date.',
      idea: 'This time the requests **do** add up. Every request that you grant changes Available, Allocation and Need, and the next one is judged by the new table.',
      steps: () => ['On paper, make the start table: Available, and Need for every thread.', 'For each request: is it free? If yes, is it safe?', '**Grant**: change the table. **Wait**: change nothing, the thread gets nothing and asks for nothing more tonight.', 'Nobody finishes during the night, so nothing comes back.', 'At the end, write what is still free.'],
      blocks: v => [{ html: units('The system has:', v.total) }, threads(names(v.alloc), [['Allocation at the start', v.alloc], ['Max', v.max]])].concat(
        v.asks.map(([t, r], i) => ({ k: 'choice', q: (i + 1) + '. ' + wants(t, r), options: SAY })),
        [{ k: 'table', q: '**Free after the sixth request**', head: ['<th></th>' + TYPES.map(x => '<th>' + x + '</th>').join('')], rows: [['free'].concat(TYPES.map(x => ({ num: 1, label: x })))] }]),
      hints: v => { const s = state(v), r = night(v), first = r.said.findIndex(w => w !== 'grant'); return ['Your start table: Available is ' + row(s.avail) + '. Need: ' + semi(s.need.map((n, i) => 'T' + i + ' ' + row(n))) + '.',
        'The first request that has to wait is number ' + (first + 1) + ': ' + WORD[r.said[first]] + '.', r.said.filter(w => w === 'grant').length + ' of the six are granted. ' + (r.said.filter(w => w === 'unsafe').length > 1 ? r.said.filter(w => w === 'unsafe').length + ' have to wait although the units are free.' : 'One has to wait although the units are free: number ' + (r.said.indexOf('unsafe') + 1) + '.')]; },
      after: 'Real systems mix the methods: one order for locks (prevention), known limits for memory, and detection in databases. Few run the banker for everything, because each decision costs time and every Max must be known.' }
  ];

  root.RoomTopic = { ID: 'deadlock', TITLE: 'Deadlock Control Room', LESSON: ['deadlock-lesson.html', 'Teaching mode'], LIST,
    LOBBY: { title: 'Nine small missions, on paper and on this page', text: 'You will read programs as graphs, find out who is stuck, break a ring, and work a night as the banker. You work alone. There is no terminal in this room: you choose, count and put things in order.' },
    END: 'All nine missions are done. You can see a deadlock coming, prevent it, avoid it and find it.',
    check: (id, v, a) => CHECK[id](v, a) };
})(typeof globalThis !== 'undefined' ? globalThis : window);
