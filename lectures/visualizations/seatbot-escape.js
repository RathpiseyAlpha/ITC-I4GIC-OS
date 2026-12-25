/* SeatBot Oversold: the escape room page.
   Public (no ?room): how it works, and a practice run of Lock 2 (nothing is saved).
   Class room (?room=seatbot): signed in through the portal. A student starts a team (they become its Operator: the
   terminal opens in their account) or joins one with its four-letter code (Navigator: the Mission page only). The room
   runs in full screen with a socket to the practice room's gateway (the Operator's socket is the terminal). Lock answers
   go to /api/practice/escape/check; the terminal locks are checked by the runner in the Operator's folder. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const md = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const QS = new URLSearchParams(location.search), ROOM = QS.get('room') || '';
  const LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
  let API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
  if (LINK.api) API = LINK.api;
  const GW = LINK.gw;
  let token = sessionStorage.getItem('authToken') || '';
  const SELF = 'lectures/visualizations/seatbot-escape.html?room=' + encodeURIComponent(ROOM) + (LINK.api ? '&api=' + encodeURIComponent(LINK.api) : '');
  const T = window.QuizTime;
  function toPortal() { location.replace('../../index.html?next=' + encodeURIComponent(SELF)); }
  function api(path, body) {
    const h = { 'Content-Type': 'application/json' }; if (token) h.Authorization = 'Bearer ' + token;
    return fetch(API + path, { method: body ? 'POST' : 'GET', headers: h, mode: 'cors', body: body ? JSON.stringify(body) : undefined })
      .then(r => r.json().catch(() => ({})).then(d => {
        if (r.status === 401) { sessionStorage.removeItem('authToken'); toPortal(); }
        if (!r.ok) { const e = new Error(d.error || ('HTTP ' + r.status)); e.status = r.status; e.data = d; throw e; }
        return d;
      }));
  }
  const mmss = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + x).slice(-2); };

  /* ───────────────────────── the lock texts (the answers stay on the server) ───────────────────────── */
  const EXAMPLE_LOG =
    '$ cat example.csv\n' +
    'time,office,event,seat,ticket\n' +
    '19:02:11,A,VIEW,12,-\n' +
    '19:02:15,A,SOLD,12,T-0041\n' +
    '19:02:16,B,SOLD,12,T-0042\n' +
    '19:03:40,B,SOLD,30,T-0043\n' +
    '19:04:02,A,PAYFAIL,30,-\n\n' +
    '$ grep \',SOLD,\' example.csv | wc -l\n' +
    '3\n' +
    '$ grep \',SOLD,\' example.csv | cut -d, -f4\n' +
    '12\n12\n30\n' +
    '$ grep \',SOLD,\' example.csv | cut -d, -f4 | sort -n | uniq -d\n' +
    '12';
  const EXAMPLE_BANK =
    'pthread_mutex_lock(&m);        /* enter: wait here while another thread is inside */\n' +
    'int b = balance;               /* read  */\n' +
    'if (b < amount) {              /* check */\n' +
    '    pthread_mutex_unlock(&m);  /* leaving early? unlock first! */\n' +
    '    return 0;\n' +
    '}\n' +
    'balance = b - amount;          /* write */\n' +
    'pthread_mutex_unlock(&m);      /* leave: the next thread may enter */';

  function lockText(n, v, team) {
    const pair = team && !team.solo;
    const seats = v ? v.seats : 50, left = v ? v.left : 1;
    if (n === 1) return {
      who: pair ? [['op', 'Operator: types the commands'], ['nav', 'Navigator: reads each step aloud and checks the output']] : [['op', 'You type the commands and read the steps']],
      goal: 'Find out how many tickets SeatBot sold in all, and which seats it sold <b>twice</b>.',
      know: 'The logs are in <code>logs/</code>. Each line is one event, in CSV like <code>events.csv</code> in Lab 4: ' +
        '<code>time,office,event,seat,ticket</code>. The events are VIEW, HOLD, PAYFAIL and SOLD. Only a SOLD line is a ticket.',
      example: { title: 'Example, on other data: three sales, seat 12 sold twice', pre: EXAMPLE_LOG },
      steps: [
        'The terminal opens in your folder <code>~/practice/escape-seatbot</code>. Look around: <pre>ls\ncat README.txt</pre>',
        'List the logs two ways, and compare: <pre>ls logs\nls -a logs</pre>What does the second list show that the first does not?',
        'Look at the start of one log: <pre>head logs/A-18.log</pre>',
        'Count the SOLD lines of <b>every</b> log, the hidden one too. Use the example above: <code>grep</code>, then <code>wc -l</code>. ' +
        '<span class="muted">Tip: <code>cat logs/*.log logs/.*.log</code> prints every log, one after the other.</span>',
        'Find the seats that appear in two SOLD lines, as in the example: <code>grep</code>, <code>cut</code>, <code>sort</code>, <code>uniq -d</code>.',
        'Type both answers below, then press <b>Check lock 1</b>.'
      ]
    };
    if (n === 2) return {
      who: pair ? [['nav', 'Navigator: presses the buttons'], ['op', 'Operator: says which office should move next']] : [['op', 'You are the scheduler']],
      goal: 'Be the scheduler: make the two offices sell <b>more tickets than seats</b>. Then mark the <b>critical section</b>.',
      know: 'Each box office is a thread running the same loop on the shared variable <code>free_seats</code> (' + left + ' seat' + (left === 1 ? '' : 's') +
        ' left). The scheduler can stop a thread after <b>any</b> step and run the other one. Here you are the scheduler: each press moves one office one step.',
      example: { title: 'Example: one office alone sells one seat the normal way', pre:
        'A: left = free_seats      (A reads ' + left + ')\nA: if (left <= 0) stop    (' + left + ' is more than 0: go on)\nA: free_seats = left - 1  (free_seats is now ' + (left - 1) + ')\nA: sell the ticket         (1 ticket)' },
      steps: [
        'Press <b>A</b> and <b>B</b> in an order that sells more than ' + left + ' ticket' + (left === 1 ? '' : 's') + '. Watch each office’s own copy of <code>left</code>.',
        'When the red <b>OVERSOLD</b> banner shows, stop pressing. <span class="muted">Undo and Start over help you try another order.</span>',
        'Below, tick the lines of <code>seatbot.c</code> that must run with <b>no other office in between</b>: the critical section.',
        'Press <b>Check lock 2</b>.'
      ]
    };
    if (n === 3) return {
      swap: pair ? 'Swap seats now: the Navigator types for Locks 3 and 4, and the Operator reads.' : '',
      who: pair ? [['op', 'At the terminal: whoever types now'], ['nav', 'The other one reads the steps and the code comments aloud']] : [['op', 'You build and run it']],
      goal: 'Build SeatBot and watch it <b>oversell on the real server</b>.',
      know: 'In <code>seatbot.c</code> two threads (offices A and B) run <code>box_office</code> at the same time. They share <code>free_seats</code> (' + seats + ' seats), and nothing stops them from interleaving.',
      steps: [
        'Read the program with line numbers: <pre>cat -n seatbot.c</pre>Find the loop in <code>box_office</code>: its comments number the steps 1 to 6.',
        'Build it, with the same command as in Lab 5: <pre>gcc -Wall -Wextra -pthread seatbot.c -o seatbot</pre>No output from gcc means it built.',
        'Run it three times: <pre>./seatbot\n./seatbot\n./seatbot</pre>Each run prints one line and adds it to <code>sales.log</code>.',
        'Read them all: <pre>cat sales.log</pre>Why does the number change from run to run? Say it to your partner before you go on.',
        'Press <b>Check lock 3</b>. The server reads your <code>sales.log</code>.'
      ]
    };
    return {
      who: pair ? [['op', 'At the terminal: edits, builds, runs'], ['nav', 'Reads the example and checks each line typed']] : [['op', 'You fix it']],
      goal: 'Only <b>one office at a time</b> may run lines 1 to 4. Use the mutex <code>m</code>: it is already declared at the top of <code>seatbot.c</code>.',
      know: '<code>pthread_mutex_lock(&amp;m)</code> waits until no other thread holds <code>m</code>, then takes it. <code>pthread_mutex_unlock(&amp;m)</code> gives it back. ' +
        'Every way out of the critical section must unlock, or the other thread waits forever.',
      example: { title: 'Example, on other code: a bank withdrawal with a mutex', pre: EXAMPLE_BANK },
      steps: [
        'Open the program: <pre>nano seatbot.c</pre>',
        'Put <code>pthread_mutex_lock(&amp;m);</code> just before line 1 (the read), as the first line inside <code>while (1) {</code>.',
        'Put <code>pthread_mutex_unlock(&amp;m);</code> right after line 4 (the write). Lines 5 and 6 stay outside the lock.',
        'The <code>break</code> leaves the loop too: unlock just before it. It needs braces, like the bank example’s <code>if</code>.',
        'Save and leave nano: <kbd>Ctrl+O</kbd>, <kbd>Enter</kbd>, <kbd>Ctrl+X</kbd>.',
        'Build and run it three times: <pre>gcc -Wall -Wextra -pthread seatbot.c -o seatbot\n./seatbot</pre>Every line should end in <b>OK</b>, and both offices should sell.',
        'Press <b>Check lock 4</b>. The server builds your file and runs it 20 times, also with 30 and 80 seats.'
      ],
      mistakes: [
        '<b>It never finishes</b> (press Ctrl+C): the <code>break</code> leaves without unlocking.',
        '<b>Still OVERSOLD</b>: the lock starts after the read, or the unlock comes before the write.',
        '<b>One office sells every seat</b>: the lock is too big (it covers line 6, or the whole loop).'
      ]
    };
  }

  /* ───────────────────────── Lock 2: the race widget ───────────────────────── */
  const STEPS = ['left = free_seats', 'if (left <= 0) stop', 'free_seats = left - 1', 'sell the ticket'];
  function race(left, order) {   // the same rules as the server's race_run
    const st = { free: left, tickets: 0, pc: { A: 0, B: 0 }, left: { A: null, B: null }, done: { A: false, B: false }, sold: { A: 0, B: 0 }, log: [] };
    for (const who of order) {
      if (st.done[who]) continue;
      const pc = st.pc[who];
      if (pc === 0) { st.left[who] = st.free; st.log.push(who + ' reads ' + st.free); }
      else if (pc === 1) { if (st.left[who] <= 0) { st.done[who] = true; st.log.push(who + ' stops'); continue; } st.log.push(who + ' checks ' + st.left[who] + ' > 0'); }
      else if (pc === 2) { st.free = st.left[who] - 1; st.log.push(who + ' writes ' + st.free); }
      else { st.tickets++; st.sold[who]++; st.log.push(who + ' sells'); }
      st.pc[who] = (pc + 1) % 4;
    }
    return st;
  }
  const R = { order: [], lines: new Set(), left: 1 };
  function raceHtml(code, withLines) {
    const st = race(R.left, R.order), over = st.tickets > R.left;
    const office = w => '<div class="office ' + w + (st.done[w] ? ' stopped' : '') + '"><h4><span>Office ' + w + '</span><span class="muted">' + (st.done[w] ? 'closed' : 'sold ' + st.sold[w]) + '</span></h4><ol>' +
      STEPS.map((s, i) => '<li class="' + (!st.done[w] && st.pc[w] === i ? 'next' : '') + '">' + (i + 1) + '. ' + esc(s) + '</li>').join('') + '</ol>' +
      '<div class="mem">its own <code>left</code> = <b>' + (st.left[w] == null ? '—' : st.left[w]) + '</b></div></div>';
    let h = '<div class="race">' + office('A') +
      '<div class="shared"><div class="muted" style="font-size:13px;font-weight:700">SHARED</div><div>free_seats</div><div class="v">' + st.free + '</div>' +
      '<div class="tk">tickets sold: <b>' + st.tickets + '</b><br>seats at the start: <b>' + R.left + '</b></div></div>' + office('B') + '</div>' +
      '<div class="stepbtns"><button class="btn A" data-r="A" ' + (st.done.A ? 'disabled' : '') + '>▶ Step A</button><button class="btn B" data-r="B" ' + (st.done.B ? 'disabled' : '') + '>▶ Step B</button>' +
      '<button class="btn ghost" data-r="undo" ' + (R.order.length ? '' : 'disabled') + '>↶ Undo</button><button class="btn ghost" data-r="reset" ' + (R.order.length ? '' : 'disabled') + '>↺ Start over</button></div>' +
      '<div class="trail">' + (st.log.length ? 'order: ' + esc(st.log.join(' · ')) : 'order: (nothing yet)') + '</div>' +
      (over ? '<div class="banner over">OVERSOLD: ' + st.tickets + ' tickets for ' + R.left + ' seat' + (R.left === 1 ? '' : 's') + '</div>' : '');
    if (withLines) h += '<h3>Mark the critical section</h3><p class="muted" style="margin:0">The loop of <code>box_office</code> in <code>seatbot.c</code>. Tick every line that must run with no other office in between.</p>' +
      '<div class="codepick">' + code.map(l => '<label class="' + (R.lines.has(l.n) ? 'on' : '') + '"><input type="checkbox" aria-label="line ' + l.n + ': ' + esc(l.code) + '" data-line="' + l.n + '"' + (R.lines.has(l.n) ? ' checked' : '') + '><b>' + l.n + '.</b><span><span class="c">' + esc(l.code) + '</span><span class="nt">' + esc(l.note) + '</span></span></label>').join('') + '</div>';
    return h;
  }
  function wireRace(root, redraw) {
    root.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      const k = b.getAttribute('data-r');
      if (k === 'undo') R.order.pop(); else if (k === 'reset') R.order = []; else R.order.push(k);
      redraw();
    });
    root.querySelectorAll('[data-line]').forEach(c => c.onchange = () => {
      const n = +c.getAttribute('data-line'); if (c.checked) R.lines.add(n); else R.lines.delete(n);
      c.closest('label').classList.toggle('on', c.checked);
    });
  }

  /* ───────────────────────── the public page: how it works ───────────────────────── */
  const DEMO_CODE = [{ n: 1, code: 'int left = free_seats;', note: 'read' }, { n: 2, code: 'if (left <= 0) break;', note: 'check' },
    { n: 3, code: 'usleep(100);', note: 'print the ticket' }, { n: 4, code: 'free_seats = left - 1;', note: 'write' },
    { n: 5, code: 'o->sold++;', note: 'this office’s own count' }, { n: 6, code: 'usleep(500);', note: 'the next customer walks up' }];
  function howItWorks() {
    return '<div class="card"><h2>The story</h2><p>Last night <b>SeatBot</b>, the ticket server of the concert hall, sold more tickets than there are seats. ' +
      'Two box offices, A and B, sell the same seats at the same time. You are the engineers on call. Four locks keep you in the server room: open them in order to escape.</p></div>' +
      '<div class="card"><h2>The four locks</h2><table class="t"><thead><tr><th>Lock</th><th>What you do</th><th>Where</th><th>You use</th></tr></thead><tbody>' +
      '<tr><td><b>1</b> Find the evidence</td><td>Count the tickets in the logs and find the seats sold twice</td><td>Terminal</td><td><code>ls -a</code>, <code>cat</code>, <code>grep</code>, <code>cut</code>, <code>sort</code>, <code>uniq -d</code>, <code>wc -l</code></td></tr>' +
      '<tr><td><b>2</b> Replay the crime</td><td>Be the scheduler: make two threads oversell, then mark the critical section</td><td>Mission page</td><td>race condition, critical section</td></tr>' +
      '<tr><td><b>3</b> Break it for real</td><td>Build SeatBot in C and watch it oversell</td><td>Terminal</td><td><code>gcc -pthread</code> (Lab 5), <code>./seatbot</code></td></tr>' +
      '<tr><td><b>4</b> Fix it</td><td>Put a mutex around the critical section; the server tests it 20 times</td><td>Terminal</td><td><code>nano</code>, <code>pthread_mutex_lock</code>, <code>pthread_mutex_unlock</code></td></tr>' +
      '</tbody></table><p class="muted">Then a bonus room with three short experiments, for teams that escape early.</p></div>' +
      '<div class="card"><h2>Teams and roles</h2><div class="grid2"><div class="opt"><h3>👥 A pair (or three)</h3><ul>' +
      '<li>One student <b>starts the team</b> and becomes its <b>Operator</b>: the terminal opens on their laptop, in their account.</li>' +
      '<li>The partner <b>joins with the team’s four-letter code</b> and is the <b>Navigator</b>: the Mission page on their own laptop (or phone).</li>' +
      '<li>After Lock 2 you <b>swap seats</b>: the Navigator types for Locks 3 and 4.</li>' +
      '<li>One laptop only? The partner joins once from a phone, so both get the XP.</li></ul></div>' +
      '<div class="opt"><h3>👤 Alone</h3><ul><li>Start a team and play it alone: the terminal and the Mission page share your screen.</li>' +
      '<li>Same four locks and the same XP, and a <b>third hint</b> on every lock.</li>' +
      '<li>A late partner can still join with your code (XP for the locks opened after that).</li></ul></div></div></div>' +
      '<div class="card"><h2>Scoring</h2><ul style="margin:0;padding-left:20px;line-height:1.6">' +
      '<li><b>XP</b> for every member: 10 a lock (11 with no hint), 20 for escaping, 5 a bonus question. A hint keeps 90% of that lock’s XP, two keep 70%.</li>' +
      '<li><b>Escape board</b> (on the projector, team names only): most locks first, then the shortest time. Each hint adds <b>2 minutes</b> to your time.</li>' +
      '<li>A wrong typed answer starts a short wait (6, 12, 24, then 30 seconds). Speed earns no XP: it only orders the board.</li>' +
      '<li>The room runs in <b>full screen</b>, like the practice room. No AI. Nothing needs <code>sudo</code>.</li></ul></div>' +
      '<div class="card"><h2>Try Lock 2 here</h2><p class="muted" style="margin-top:0">A practice run with 1 seat left. Nothing is saved; the class room gives the XP.</p><div id="demo"></div></div>';
  }
  function publicPage() {
    $('page').innerHTML = howItWorks();
    R.left = 1;
    const draw = () => { $('demo').innerHTML = raceHtml(DEMO_CODE, true) + '<div class="actions"><button class="btn primary" id="demoCheck">Check (practice)</button><span id="demoRes"></span></div>'; wireRace($('demo'), draw);
      $('demoCheck').onclick = () => { const st = race(R.left, R.order), L = R.lines;
        const ok = st.tickets > R.left && [1, 2, 3, 4].every(x => L.has(x)) && !L.has(6);
        $('demoRes').innerHTML = ok ? '<span class="note good">Right: that order oversells, and lines 1 to 4 are the critical section.</span>' :
          st.tickets <= R.left ? '<span class="note bad">Nothing went wrong yet: let A read, then switch to B before A writes.</span>' :
          '<span class="note bad">It oversells: good. Now the lines: from reading free_seats until writing it back.</span>'; }; };
    draw();
  }

  /* ───────────────────────── the class room ───────────────────────── */
  const S = { view: null, entered: false, ws: null, wsOpen: false, connecting: false, retry: 0, q: [], ping: null, locked: '', lastKey: '', lastSeen: 0,
    term: null, fit: null, pasteOff: false, busy: false, msg: null, checks: null, inputs: {}, bonusPick: {}, stopRetry: false };
  const LOCK_WHY = { fs_exit: 'You left full screen.', restart: 'The room was opened again (the page was reloaded or opened somewhere else).', panel: 'A side panel was opened beside the page.', leave: 'You left the page.', fs_refused: 'This browser did not go full screen. Use Chrome or Edge and allow full screen.' };

  function load() {
    return api('/api/practice/escape?topic=' + encodeURIComponent(ROOM)).then(v => { T.sync(v.now); S.view = v; return v; });
  }
  function team() { return S.view && S.view.team; }

  function lobbyKey(v) {
    const t = v.team;
    return [v.closed_why, T.state(v.schedule), v.schedule && v.schedule.closes_at, t ? t.id + ':' + t.members.length + ':' + Object.keys(t.locks).length : ''].join('|');
  }
  function lobby(err) {
    const v = S.view, t = v.team, st = T.state(v.schedule);
    S.lobbyKey = err ? '' : lobbyKey(v);
    let h = '';
    if (err) h += '<div class="note bad">' + esc(err) + '</div>';
    if (v.closed_why && !t) {
      h += '<div class="card"><h2>' + (st === 'scheduled' ? 'The room opens soon' : 'The room is closed') + '</h2><p>' + esc(v.closed_why) + '</p>' +
        (st === 'scheduled' ? '<p>It opens at <b>' + esc(T.when(v.schedule.opens_at)) + '</b>. This page looks again every 20 seconds.</p>' : '') +
        '<p><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a> <a class="btn ghost" href="seatbot-escape.html">How it works</a></p></div>';
      $('page').innerHTML = h; return;
    }
    if (!t) {
      h += '<div class="card"><h2>Make your team</h2><p>Decide with your partner who <b>starts</b> the team: that student’s laptop gets the terminal. ' +
        'The other one <b>joins</b> with the code that appears on the first screen. Alone? Start a team and play solo.</p>' +
        '<div class="grid2"><div class="opt primary"><h3>Start a team</h3><ul><li>You become the <b>Operator</b>: the terminal is in your account.</li>' +
        '<li>You get a four-letter code to give your partner.</li><li>Alone? This is your button too.</li></ul>' +
        '<div><button class="btn primary big" id="bCreate">Start a team ▶</button></div></div>' +
        '<div class="opt"><h3>Join a team</h3><ul><li>You become the <b>Navigator</b>: the Mission page on your screen.</li><li>Type the code shown on your partner’s screen.</li></ul>' +
        '<div class="fields"><label>Team code<input class="codein" id="iCode" maxlength="4" autocomplete="off" spellcheck="false" placeholder="ABCD"></label>' +
        '<button class="btn big" id="bJoin">Join ▶</button></div></div></div></div>' + rulesCard();
      $('page').innerHTML = h;
      $('bCreate').onclick = () => teamAction({ action: 'create' }, $('bCreate'));
      $('bJoin').onclick = () => teamAction({ action: 'join', code: $('iCode').value }, $('bJoin'));
      $('iCode').onkeydown = e => { if (e.key === 'Enter') $('bJoin').click(); };
      return;
    }
    const op = t.role === 'operator';
    h += '<div class="card"><div class="grid2"><div><h2>Team “' + esc(t.name) + '”</h2>' +
      '<p class="members">' + t.members.map(m => '<span class="chip ' + (m.operator ? 'op' : 'nav') + '">' + (m.operator ? '⌨ ' : '🧭 ') + esc(m.name) + (m.me ? ' (you)' : '') + '</span>').join('') + '</p>' +
      '<p>' + (op ? 'You are the <b>Operator</b>: the terminal opens on <b>this</b> screen, in your account.' : 'You are the <b>Navigator</b>: this screen shows the mission. <b>' + esc(t.operator) + '</b>’s screen has the terminal.') + '</p>' +
      (t.solo ? '<p class="muted">Alone for now: you play both roles, with a third hint on each lock. A partner can still join with the code.</p>' : '') +
      (Object.keys(t.locks).length ? '<p><b>' + Object.keys(t.locks).length + ' of 4 locks open.</b> Enter to go on.</p>' : '') +
      '</div><div style="text-align:center"><div class="muted">Partner’s code</div><div class="bigcode">' + esc(t.code) + '</div>' +
      '<p class="muted" style="font-size:14px">A partner types it in “Join a team”.</p></div></div>' +
      '<div class="actions"><button class="btn primary big" id="bEnter">⛶ Enter the room</button>' +
      (!Object.keys(t.locks).length ? '<button class="btn ghost" id="bLeaveTeam">Leave this team</button>' : '') + '</div></div>' + rulesCard();
    $('page').innerHTML = h;
    $('bEnter').onclick = enterRoom;
    if ($('bLeaveTeam')) $('bLeaveTeam').onclick = () => teamAction({ action: 'leave' }, $('bLeaveTeam'));
  }
  function rulesCard() {
    const v = S.view, s = v.schedule;
    return '<div class="card"><h3 style="margin-top:0">Before you enter</h3><ul style="margin:0;padding-left:20px;line-height:1.6">' +
      '<li>The room runs in <b>full screen</b>. Leaving it, reloading or opening a side panel starts a <b>wait</b> (30 seconds, doubling each time today), shared with the practice room.</li>' +
      '<li><b>No AI.</b> Talk to your partner instead: that is the point.</li>' +
      '<li>Hints: ' + v.rules.hints_team + ' a lock (' + v.rules.hints_solo + ' alone). Each hint adds 2 minutes to your time and keeps 90% (then 70%) of that lock’s XP.</li>' +
      '<li>Every member gets the XP of every lock opened while they are in the team.</li>' +
      (s && s.closes_at ? '<li>The room closes at <b>' + esc(T.when(s.closes_at)) + '</b>' + (s.late_until ? '; after that a lock earns half the XP until ' + esc(T.clock(s.late_until, s.closes_at)) : '') + '.</li>' : '') +
      '<li><a href="seatbot-escape.html" target="_blank" rel="noopener">How it works</a> (the four locks and the scoring).</li></ul></div>';
  }
  function teamAction(body, btn) {
    if (btn) btn.disabled = true;
    body.topic = ROOM;
    api('/api/practice/escape/team', body).then(v => { S.view = v; lobby(); })
      .catch(err => { if (err.data && err.data.view) S.view = err.data.view; lobby(err.message); });
  }

  /* ── entering: full screen, then the socket ── */
  function goFull() {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().then(() => { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {}); })
      .catch(() => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit', why: 'refused' }); });
  }
  function enterRoom() {
    goFull();   // inside the click, while the browser allows it
    $('bEnter').disabled = true;
    api('/api/practice/escape/enter', { topic: ROOM }).then(v => {
      S.view = v; S.entered = true; S.stopRetry = false; S.q = [{ t: 'e', k: 'start', cts: Date.now() }];
      document.documentElement.classList.add('playing');
      setupPlay(); connect(); drawMission(true);
    }).catch(err => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); lobby(err.message); });
  }
  function leaveRoom(why) {
    const w = S.ws; S.ws = null; S.wsOpen = false; clearInterval(S.ping);
    if (w) { w.onclose = w.onmessage = null; try { w.send(JSON.stringify({ t: 'e', k: 'stop', cts: Date.now() })); w.close(); } catch (e) {} }
    S.entered = false; hideLock();
    document.documentElement.classList.remove('playing');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    load().then(() => lobby(why || '')).catch(() => lobby(why || ''));
  }
  function setupPlay() {
    const t = team(), op = t.role === 'operator';
    $('gPlay').className = 'play' + (op ? '' : ' nav');
    $('gTermBox').style.display = op ? '' : 'none';
    if (op && !S.term) {
      S.term = new window.Terminal({ fontFamily: '"Fira Code", ui-monospace, Consolas, monospace', fontSize: 16, lineHeight: 1.2, cursorBlink: false, scrollback: 5000,
        theme: { background: '#0d1117', foreground: '#c9d1d9', cursor: '#00ff41', selectionBackground: '#00d4ff40' } });
      S.fit = new window.FitAddon.FitAddon(); S.term.loadAddon(S.fit); S.term.open($('term'));
      S.term.onData(d => { if (S.wsOpen) S.ws.send(JSON.stringify({ t: 'i', d: d })); });
      S.term.onResize(sz => { if (S.wsOpen) S.ws.send(JSON.stringify({ t: 'r', cols: sz.cols, rows: sz.rows })); });
      window.addEventListener('resize', fitNow);
      $('term').addEventListener('paste', e => { const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
        if (S.pasteOff) { e.preventDefault(); e.stopPropagation(); sendEv({ k: 'paste_blocked', n: text.length }); toast('Pasting is switched off: type the command.', true); return; }
        sendEv({ k: 'paste', n: text.length }); }, true);
    }
    setTimeout(fitNow, 50);
  }
  function fitNow() { if (!S.fit) return; try { S.fit.fit(); } catch (e) {} }
  function sendEv(ev) { ev.t = 'e'; ev.cts = Date.now(); if (S.wsOpen) { try { S.ws.send(JSON.stringify(ev)); } catch (e) {} } else if (S.q.length < 100) S.q.push(ev); }
  function tstat(text, bad) { const el = $('gTstat'); el.textContent = text || ''; el.className = 'tstat' + (bad ? ' bad' : ''); }
  function connect() {
    if (!S.entered || S.wsOpen || S.connecting || S.stopRetry) return;
    S.connecting = true; tstat('connecting…');
    api('/api/practice/escape/ticket', { topic: ROOM }).then(t => {
      const w = S.ws = new WebSocket(GW || t.url); w.binaryType = 'arraybuffer';
      w.onopen = () => w.send(JSON.stringify({ t: 'auth', ticket: t.ticket, cols: S.term ? S.term.cols : 80, rows: S.term ? S.term.rows : 24 }));
      w.onmessage = m => {
        if (S.ws !== w) return;
        if (typeof m.data !== 'string') { if (S.term) S.term.write(new Uint8Array(m.data)); return; }
        let msg; try { msg = JSON.parse(m.data); } catch (e) { return; }
        if (msg.t === 'hello') {
          S.wsOpen = true; S.connecting = false; S.retry = 0; S.pasteOff = msg.paste === 'block'; tstat('');
          while (S.q.length) w.send(JSON.stringify(S.q.shift()));
          clearInterval(S.ping); S.ping = setInterval(() => { if (S.wsOpen) try { w.send(JSON.stringify({ t: 'ping' })); } catch (e) {} }, 5000);
          if (!document.fullscreenElement) sendEv({ k: 'fs_exit', why: document.documentElement.requestFullscreen ? '' : 'refused' });
          if (S.term) { fitNow(); S.term.focus(); }
        } else if (msg.t === 'queue') tstat('the practice room is full: you are number ' + msg.pos + ' in the queue');
        else if (msg.t === 'lock') showLock(msg);
        else if (msg.t === 'unlocked') hideLock();
        else if (msg.t === 'note' && msg.what === 'paste_blocked') toast('Pasting is switched off: type the command.', true);
        else if (msg.t === 'note' && msg.what === 'shell_end' && S.term) S.term.write('\r\n\x1b[33m[the shell ended; a new one opens]\x1b[0m\r\n');
        else if (msg.t === 'bye') onBye(msg.why);
      };
      w.onclose = () => { if (S.ws !== w) return; S.wsOpen = false; S.connecting = false;
        if (S.entered && !S.stopRetry) { S.retry = Math.min(S.retry + 1, 5); tstat('offline: reconnecting. Do not reload.', true); setTimeout(connect, [0, 1000, 2000, 4000, 8000, 10000][S.retry]); } };
    }).catch(err => { S.connecting = false; tstat('error: ' + err.message, true); if (err.status === 409) { S.stopRetry = true; leaveRoom(err.message); } else setTimeout(connect, 4000); });
  }
  function onBye(why) {
    S.wsOpen = false;
    if (why === 'replaced') { S.stopRetry = true; leaveRoom('This room was opened in another tab or by another practice page: only one page is connected at a time.'); }
    else if (why === 'exam') { S.stopRetry = true; leaveRoom('An exam has started: practice is closed.'); }
    else if (why === 'idle') { S.stopRetry = true; tstat('disconnected after 15 minutes without typing: press a key in the terminal to reconnect', true);
      if (S.term) { const d = S.term.onData(() => { d.dispose(); S.stopRetry = false; S.retry = 0; connect(); }); } }
    else if (why === 'shell_end') { S.ws = null; setTimeout(connect, 500); }
    else { tstat('the room closed this connection (' + why + ')', true); }
  }
  function showLock(msg) {
    S.locked = msg.why || 'fs_exit'; $('lkWhy').textContent = LOCK_WHY[S.locked] || LOCK_WHY.fs_exit;
    S.lockEnd = Date.now() + Math.max(0, msg.left || 0) * 1000; $('lkErr').textContent = msg.bad === 'early' ? 'The wait is not over yet.' : '';
    $('lockDlg').style.display = 'flex'; $('game').setAttribute('inert', '');
    clearInterval(S.lockT);
    const tick = () => { const left = Math.max(0, Math.ceil((S.lockEnd - Date.now()) / 1000)); $('lkCount').textContent = left > 0 ? mmss(left) : 'You can go back now.'; $('lkBack').disabled = left > 0 || !S.wsOpen; if (!left) clearInterval(S.lockT); };
    tick(); S.lockT = setInterval(tick, 250);
  }
  function hideLock() { S.locked = ''; clearInterval(S.lockT); $('lockDlg').style.display = 'none'; $('game').removeAttribute('inert'); }
  $('lkBack').onclick = () => { goFull(); if (S.wsOpen) try { S.ws.send(JSON.stringify({ t: 'unlock' })); } catch (e) {} };
  document.addEventListener('fullscreenchange', () => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit' }); setTimeout(fitNow, 100); });
  $('gLeave').onclick = () => leaveRoom('');

  /* ── the mission panel ── */
  function toast(text, bad) { const el = $('toast'); el.textContent = text; el.style.borderColor = bad ? 'var(--bad)' : 'var(--ok)'; el.style.display = 'block'; clearTimeout(S.toastT); S.toastT = setTimeout(() => { el.style.display = 'none'; }, 4500); }
  function drawBar() {
    const t = team(); if (!t) return;
    $('gTeam').textContent = '“' + t.name + '”' + (t.solo ? ' · solo' : ' · code ' + t.code);
    $('gPills').innerHTML = S.view.locks.map(l => '<span class="pill' + (t.locks[l.n] ? ' open' : '') + (t.current === l.n ? ' cur' : '') + '" title="' + esc(l.title) + '">' + (t.locks[l.n] ? '🔓' : '🔒') + ' ' + l.n + '</span>').join('') +
      (t.escaped ? '<span class="pill open">🚪 escaped</span>' : '');
    $('gPlay').classList.toggle('wide', t.role === 'operator' && t.current === 2);
    setTimeout(fitNow, 30);
  }
  function tickClock() {
    const t = team(); if (!t || !S.entered) return;
    const now = T.now(), el = t.escaped ? t.escaped - t.created : now - t.created;
    $('gClock').textContent = '⏱ ' + mmss(el + t.penalty) + (t.penalty ? ' (+' + Math.round(t.penalty / 60) + ' min hints)' : '');
    const s = S.view.schedule, st = T.state(s), at = T.nextChange(s);
    $('gRoom').textContent = st === 'open' ? 'room closes in ' + T.left(at - now) : st === 'late' ? 'half XP for ' + T.left(at - now) : '';
    const w = $('waitLeft'); if (w) { const left = Math.max(0, Math.ceil((S.waitEnd || 0) - Date.now() / 1000)); w.textContent = left ? ' (wait ' + left + ' s)' : ''; const b = $('bCheck'); if (b && !S.busy) b.disabled = left > 0; }
  }
  function keyOf(v) { const t = v.team; return t ? [t.current, JSON.stringify(t.locks), JSON.stringify(t.hints), JSON.stringify(t.bonus), t.escaped, t.members.length, t.last && t.last.at].join('|') : ''; }

  function drawMission(force) {
    const v = S.view, t = v.team; if (!t) return;
    drawBar();
    const k = keyOf(v); if (!force && k === S.lastKey) return; S.lastKey = k;
    const vals = t.values, n = t.current;
    let h = '';
    if (t.escaped) h += escapedHtml(t);
    else {
      const L = lockText(n, vals, t), lk = v.locks[n - 1];
      if (L.swap) h += '<div class="note"><b>🔁 ' + esc(L.swap) + '</b></div>';
      h += '<div class="card"><div class="lockhead"><span class="n">Lock ' + n + ' of 4 · ' + esc(lk.where === 'terminal' ? 'in the terminal' : 'on this page') + '</span></div>' +
        '<h2>' + esc(lk.title) + '</h2><div class="who">' + L.who.map(w => '<span class="chip ' + w[0] + '">' + esc(w[1]) + '</span>').join('') + '</div>' +
        '<p><b>Goal:</b> ' + L.goal + '</p><p>' + L.know + '</p>' +
        (L.example ? '<div class="ex"><b>' + esc(L.example.title) + '</b><pre>' + esc(L.example.pre) + '</pre></div>' : '') +
        '<h3>Step by step</h3><ol class="steps">' + L.steps.map(s => '<li><div>' + s + '</div></li>').join('') + '</ol>' +
        (L.mistakes ? '<h3>If the check says no</h3><ul class="mistakes">' + L.mistakes.map(m => '<li>' + m + '</li>').join('') + '</ul>' : '') + '</div>';
      h += '<div class="card" id="answerCard">' + answerHtml(n, t) + '</div>';
    }
    h += teamCard(t);
    $('gMission').innerHTML = h;
    const stage = t.escaped ? 'escaped' : n;
    if (S.stage !== stage) { $('gMission').scrollTop = 0; S.stage = stage; }   // a new lock starts at its top
    wireMission(n, t);
  }
  function answerHtml(n, t) {
    let h = '<h3 style="margin-top:0">' + (n === 2 ? 'The scheduler' : 'Your answer') + '</h3>';
    if (n === 1) h += '<div class="fields"><label>Tickets sold in all (every log)<input type="text" id="a1sold" inputmode="numeric" autocomplete="off" value="' + esc(S.inputs.a1sold || '') + '"></label>' +
      '<label>Seats sold twice (spaces between)<input type="text" id="a1seats" autocomplete="off" value="' + esc(S.inputs.a1seats || '') + '"></label></div>';
    else if (n === 2) { R.left = t.values.left; h += '<div id="raceBox">' + raceHtml(t.lock2.code, true) + '</div>'; }
    else h += '<p class="muted" style="margin:0">' + (n === 3 ? 'The check reads <code>sales.log</code> in ' : 'The check builds and runs <code>seatbot.c</code> in ') + 'the Operator’s folder (<code>' + esc(t.values.folder) + '</code>).</p>';
    const used = (t.hints[n] || []).length, left = t.hint_limit - used;
    h += '<div class="actions"><button class="btn primary big" id="bCheck">Check lock ' + n + '</button>' +
      '<button class="btn" id="bHint" ' + (left > 0 ? '' : 'disabled') + '>💡 Hint (' + left + ' left · +2 min)</button><span class="muted" id="waitLeft"></span></div>';
    h += '<div id="resBox">' + resHtml(n, t) + '</div>';
    if (used) h += '<div class="hints">' + t.hints[n].map((x, i) => '<div class="h"><b>Hint ' + (i + 1) + ':</b> ' + md(x) + '</div>').join('') + '</div>';
    return h;
  }
  function resHtml(n, t) {
    const m = S.msg && S.msg.lock === String(n) ? S.msg : (t.last && t.last.key === String(n) && !t.last.ok ? { ok: false, text: t.last.msg, by: t.last.by_name } : null);
    let h = '';
    if (m) h += '<div class="note ' + (m.ok ? 'good' : 'bad') + '" style="margin-top:10px">' + md(m.text) + (m.by && !S.msg ? ' <span class="muted">(' + esc(m.by) + '’s check)</span>' : '') + '</div>';
    if (S.checks && S.checks.lock === n) h += '<ul class="checks">' + S.checks.list.map(c => '<li><span class="' + (c.ok ? 'y' : 'n') + '">' + (c.ok ? '✓' : '✗') + '</span><span>' + esc(c.label) + '</span>' + (c.ok ? '' : '<span class="why">' + md(c.why) + '</span>') + '</li>').join('') + '</ul>';
    return h;
  }
  function teamCard(t) {
    return '<div class="card"><h3 style="margin-top:0">Your team</h3><p class="members">' + t.members.map(m => '<span class="chip ' + (m.operator ? 'op' : 'nav') + '">' + (m.operator ? '⌨ Operator · ' : '🧭 ') + esc(m.name) + (m.me ? ' (you)' : '') + '</span>').join('') + '</p>' +
      (t.solo ? '<p class="muted" style="margin:0">Alone: a partner can still join with the code <b>' + esc(t.code) + '</b>.</p>' : '<p class="muted" style="margin:0">Code <b>' + esc(t.code) + '</b> · up to ' + S.view.rules.max_members + ' students.</p>') + '</div>';
  }
  function escapedHtml(t) {
    const mins = Math.round((t.escaped - t.created + t.penalty) / 60);
    let h = '<div class="card escaped"><div class="door">🚪</div><h2>You escaped!</h2><p>Team “' + esc(t.name) + '” opened all four locks in <b>' + mmss(t.escaped - t.created) + '</b>' +
      (t.penalty ? ' (+' + Math.round(t.penalty / 60) + ' min for hints: ' + mins + ' min on the board)' : '') + '.</p>' +
      '<p>You found the race in the logs, replayed it, broke SeatBot for real, and fixed it with a mutex. Look for your team on the escape board.</p></div>';
    h += '<div class="card"><h2>Bonus room</h2><p class="muted" style="margin-top:0">Three short experiments in the terminal, ' + S.view.bonus_xp + ' XP each. Do them in your folder; the server checks only your answer.</p>';
    (t.bonus_q || []).forEach(b => {
      const done = t.bonus[b.n], why = (t.bonus_why || {})[b.n];
      h += '<div class="card" style="box-shadow:none;margin-top:10px"><h3 style="margin-top:0">Bonus ' + b.n + ': ' + esc(b.title) + (done ? ' ✅' : '') + '</h3><ol class="steps">' + b.task.map(s => '<li><div>' + md(s) + '</div></li>').join('') + '</ol>' +
        '<p><b>' + esc(b.q) + '</b></p>' + (done ? '<div class="note good">' + esc(why || 'Right.') + '</div>' :
          '<div class="choices">' + b.choices.map((c, i) => '<label class="' + (S.bonusPick[b.n] === i ? 'on' : '') + '"><input type="radio" name="bq' + b.n + '" data-bq="' + b.n + '" value="' + i + '"' + (S.bonusPick[b.n] === i ? ' checked' : '') + '> <span>' + esc(c) + '</span></label>').join('') + '</div>' +
          '<div class="actions"><button class="btn primary" data-bcheck="' + b.n + '">Check</button></div>' + (S.msg && S.msg.lock === 'b' + b.n ? '<div class="note ' + (S.msg.ok ? 'good' : 'bad') + '" style="margin-top:8px">' + esc(S.msg.text) + '</div>' : '')) + '</div>';
    });
    return h + '</div>';
  }
  function wireMission(n, t) {
    if (t.escaped) {
      document.querySelectorAll('[data-bq]').forEach(r => r.onchange = () => { S.bonusPick[+r.getAttribute('data-bq')] = +r.value; r.closest('.choices').querySelectorAll('label').forEach(l => l.classList.toggle('on', l.contains(r))); });
      document.querySelectorAll('[data-bcheck]').forEach(b => b.onclick = () => { const k = +b.getAttribute('data-bcheck'); check('b' + k, { choice: S.bonusPick[k] }, b); });
      return;
    }
    if (n === 1) ['a1sold', 'a1seats'].forEach(id => { const el = $(id); el.oninput = () => { S.inputs[id] = el.value; }; el.onkeydown = e => { if (e.key === 'Enter') $('bCheck').click(); }; });
    if (n === 2) { const redraw = () => { $('raceBox').innerHTML = raceHtml(t.lock2.code, true); wireRace($('raceBox'), redraw); }; wireRace($('raceBox'), redraw); }
    $('bCheck').onclick = () => {
      let ans = null;
      if (n === 1) ans = { sold: $('a1sold').value, seats: $('a1seats').value };
      if (n === 2) ans = { order: R.order.slice(), lines: Array.from(R.lines).sort() };
      check(String(n), ans, $('bCheck'));
    };
    $('bHint').onclick = () => { $('bHint').disabled = true;
      api('/api/practice/escape/hint', { topic: ROOM, lock: n }).then(v => { S.view = v; drawMission(true); }).catch(err => { toast(err.message, true); $('bHint').disabled = false; }); };
    const w = t.wait && t.wait[String(n)]; S.waitEnd = w ? Date.now() / 1000 + w : 0;
  }
  function check(lock, answer, btn) {
    if (S.busy) return; S.busy = true; if (btn) { btn.disabled = true; btn.textContent = lock === '3' || lock === '4' ? 'Checking… (a few seconds)' : 'Checking…'; }
    api('/api/practice/escape/check', { topic: ROOM, lock: lock, answer: answer }).then(d => {
      S.busy = false; S.view = d.view; S.msg = { lock: lock, ok: d.ok, text: d.msg };
      S.checks = d.checks ? { lock: +lock, list: d.checks } : null;
      if (d.ok) { toast(lock[0] === 'b' ? 'Right!' : 'Lock ' + lock + ' is open!'); S.msg = null; S.checks = null; if (lock === '2') { R.order = []; R.lines = new Set(); } S.inputs = {}; }
      drawMission(true);
    }).catch(err => {
      S.busy = false;
      if (err.data && err.data.retry_s) { S.waitEnd = Date.now() / 1000 + err.data.retry_s; }
      S.msg = { lock: lock, ok: false, text: err.message };
      if (err.status === 423 && err.data && err.data.gate && err.data.gate.why === 'socket') connect();
      if (err.status === 409 && /closed|not open/.test(err.message)) { leaveRoom(err.message); return; }
      drawMission(true);
    });
  }

  /* ── keep in step with the partner and the schedule ── */
  setInterval(() => {
    if (!ROOM || !token || document.hidden || !S.view) return;
    const before = team();
    load().then(v => {
      const t = v.team;
      if (S.entered) {
        if (!t) { leaveRoom('You are no longer in a team.'); return; }
        if (before && t.last && (!before.last || t.last.at !== before.last.at) && t.last.by_name && !t.members.find(m => m.me && m.name === t.last.by_name)) {
          if (t.last.ok) toast(t.last.by_name + ' opened ' + (t.last.key[0] === 'b' ? 'bonus ' + t.last.key.slice(1) : 'lock ' + t.last.key) + '!');
          else toast(t.last.by_name + '’s check: not yet.', true);
        }
        if (before && t.members.length > before.members.length) toast(t.members[t.members.length - 1].name + ' joined your team.');
        if (v.closed_why) { leaveRoom(v.closed_why); return; }
        drawMission(false);
      } else if (lobbyKey(v) !== S.lobbyKey) lobby();   // only when something changed: a code being typed is kept
    }).catch(() => {});
  }, 4000);
  setInterval(tickClock, 1000);

  /* ── start ── */
  (function () { const r = document.documentElement, b = document.createElement('button'); b.className = 'themeBtn'; document.body.appendChild(b);
    const lab = () => b.textContent = r.getAttribute('data-theme') === 'light' ? '☾ Dark' : '☀ Light'; lab();
    b.onclick = () => { const t = r.getAttribute('data-theme') === 'light' ? 'dark' : 'light'; if (t === 'light') r.setAttribute('data-theme', 'light'); else r.removeAttribute('data-theme'); try { localStorage.setItem('os-theme', t); } catch (e) {} lab(); }; })();
  if (ROOM) {
    document.documentElement.classList.add('room');
    if (!token) toPortal();
    else load().then(() => lobby()).catch(err => { $('page').innerHTML = '<div class="card"><p class="note bad">' + esc(err.message) + '</p><p><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a></p></div>'; });
  } else publicPage();
  window.SeatBotEscape = { race: race };   // for the tests
})();
