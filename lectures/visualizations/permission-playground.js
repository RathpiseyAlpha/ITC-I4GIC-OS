/* Permission Playground: the page of the permissions room (Lab 6).
   Public (no ?room): the nine missions in a small Linux in the browser (permission-sim.js). Nothing is saved.
   Class room (?room=permissions): signed in through the portal, full screen, a real terminal in the student's own
   account. The folder, the checks, the hints counted and the XP come from /api/practice/playground.
   The missions' texts are the same in both (permission-missions.js). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id), M = window.PermMissions, Sim = window.PermSim, T = window.QuizTime;
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // the missions' texts: `code` and **bold**; they may hold HTML of their own (they are written in permission-missions.js)
  const fmt = s => s.replace(/`([^`]+)`/g, (m, c) => '<code>' + c.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const QS = new URLSearchParams(location.search), ROOM = QS.get('room') || '';
  const LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
  let API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
  if (LINK.api) API = LINK.api;
  const GW = LINK.gw, token = sessionStorage.getItem('authToken') || '';
  const SELF = 'lectures/visualizations/permission-playground.html?room=' + encodeURIComponent(ROOM) + (LINK.api ? '&api=' + encodeURIComponent(LINK.api) : '');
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
  const act = (what, body) => api('/api/practice/playground/' + what, Object.assign({ topic: ROOM }, body));
  const mmss = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); };
  function toast(text, bad) { const el = $('toast'); el.textContent = text; el.style.borderColor = bad ? 'var(--bad)' : 'var(--ok)'; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => { el.style.display = 'none'; }, 4500); }

  /* ───────────────────────── one mission, drawn the same way in both versions ─────────────────────────
     G: what the panel shows. v: the values the page may know; prog(id) -> {done, hints, wait}; the four actions. */
  const G = { cur: 'read', v: null, prog: null, inputs: {}, msg: null, busy: false, waitEnd: 0, askReset: false, live: false };
  const mission = id => M.LIST.find(m => m.id === id), text = (x, v) => fmt(typeof x === 'function' ? x(v) : x);
  const firstOpen = () => (M.LIST.find(m => !G.prog(m.id).done) || M.LIST[0]).id;
  const allDone = () => M.LIST.every(m => G.prog(m.id).done);

  function pillsHtml() {
    return M.LIST.map(m => { const d = G.prog(m.id).done; return '<button class="pill' + (d ? ' done' : '') + (G.cur === m.id ? ' cur' : '') + '" data-go="' + m.id + '" title="' + esc(m.title) + '" aria-label="Mission ' + m.n + ': ' + esc(m.title) + (d ? ', done' : '') + '"' + (G.cur === m.id ? ' aria-current="step"' : '') + '>' + (d ? '✓ ' : '') + m.n + (m.boss ? ' ★' : '') + '</button>'; }).join('');
  }
  function answerHtml(m, p) {
    if (m.id === 'read') {
      const a = G.inputs.read || (G.inputs.read = ['', '', '']), marks = G.msg && G.msg.id === 'read' && G.msg.marks;
      return '<div class="fields">' + G.v.read.map((f, i) => '<label>' + esc(f) + '<input data-num="' + i + '" inputmode="numeric" autocomplete="off" maxlength="4" value="' + esc(a[i]) + '"' + (marks ? ' class="' + (marks[i] ? 'good' : 'bad') + '" aria-invalid="' + !marks[i] + '"' : '') + '></label>').join('') + '</div>';
    }
    const k = G.v.kernel, a = G.inputs.kernel || (G.inputs.kernel = Array(6).fill('')), row = (n, dir) => { const b = M.rwx(k[n]); return '<tr><td>' + (dir ? 'd' : '-') + '<span class="cu">' + b.slice(0, 3) + '</span><span class="cg">' + b.slice(3, 6) + '</span><span class="co">' + b.slice(6) + '</span></td><td class="cu">Dara</td><td class="cg">class</td><td>' + M.PATH[n] + (dir ? '/' : '') + '</td></tr>'; };
    return '<div class="tree"><table><tbody>' + row('class', 1) + row('plan') + row('quiz') + row('start') + row('vault', 1) + row('key') + '</tbody></table></div>' +
      '<div><span class="chip"><span class="cu">●</span> Dara: the owner</span> <span class="chip"><span class="cg">●</span> Sokha: in the group class</span> <span class="chip"><span class="co">●</span> Vanna: others</span></div>' +
      '<ul class="asks">' + k.ask.map((q, i) => '<li><span class="q"><b>' + M.PEOPLE[q[0]] + '</b> wants to <b>' + M.ACT[q[1]] + '</b> <code>' + M.PATH[q[2]] + '</code></span><span class="yn" role="radiogroup" aria-label="Request ' + (i + 1) + '">' +
        ['yes', 'no'].map(x => '<label><input type="radio" name="ask' + i + '" data-ask="' + i + '" value="' + x + '"' + (a[i] === x ? ' checked' : '') + '>' + (x === 'yes' ? 'Yes' : 'No') + '</label>').join('') + '</span>' +
        (p.done ? '<span class="why">' + (M.may(k, ...q) ? 'Yes. ' : 'No. ') + fmt(esc(M.why(k, q))) + '</span>' : '') + '</li>').join('') + '</ul>';
  }
  function missionHtml() {
    const m = mission(G.cur), p = G.prog(m.id), v = G.v, hints = m.hints(v), next = M.LIST[m.n], r = G.msg && G.msg.id === m.id ? G.msg : null;
    return '<div class="lockhead"><span class="num' + (p.done ? ' done' : '') + '">' + (p.done ? '✓' : m.n) + '</span><h2>' + esc(m.title) + '</h2>' + (m.boss ? '<span class="chip boss">★ Boss</span>' : '') + '<span class="chip">' + esc(m.skill) + '</span><span class="chip">' + m.xp + ' XP</span></div>' +
      '<p class="goal">' + text(m.goal, v) + '</p>' +
      '<div class="thought"><span class="hd">The idea</span>' + text(m.idea, v) + '</div>' +
      (m.example ? '<div class="ex"><span class="hd">' + esc(m.example.title) + '</span><pre>' + esc(m.example.pre) + '</pre></div>' : '') +
      '<ol class="steps">' + m.steps(v).map(s => '<li><div>' + fmt(s) + '</div></li>').join('') + '</ol>' +
      (m.kind === 'answer' ? answerHtml(m, p) : '') +
      (p.hints ? '<div class="hints">' + hints.slice(0, p.hints).map((h, i) => '<div class="h"><b>Hint ' + (i + 1) + '.</b> ' + fmt(h) + '</div>').join('') + '</div>' : '') +
      (r && r.checks ? '<ul class="checks">' + r.checks.map(c => '<li><span class="' + (c.ok ? 'y' : 'n') + '" aria-label="' + (c.ok ? 'right' : 'not yet') + '">' + (c.ok ? '✓' : '✗') + '</span><span>' + esc(c.label) + '</span>' + (c.ok ? '' : '<span class="why">' + esc(c.why) + '</span>') + '</li>').join('') + '</ul>' : '') +
      (r && (!r.checks || r.ok) ? '<p class="note ' + (r.ok ? 'good' : 'bad') + '" role="status">' + esc(r.text) + '</p>' : '') +
      '<div class="actions">' + (p.done ? '<span class="note good" style="margin:0">✓ Done' + (p.xp ? ' · +' + p.xp + ' XP' : '') + '</span>' : '<button class="btn primary" id="bCheck"' + (G.busy ? ' disabled' : '') + '>' + (G.busy ? 'Checking…' : 'Check mission ' + m.n) + '<span id="waitLeft"></span></button>' +
        (p.hints < 3 ? '<button class="btn" id="bHint"' + (G.busy ? ' disabled' : '') + '>' + (p.hints ? 'Next hint' : 'Hint') + ' (' + p.hints + ' of 3 used)</button>' : '')) +
        (p.done && next ? '<button class="btn primary" data-go="' + next.id + '">Mission ' + next.n + ' ▶</button>' : '') + '</div>' +
      (p.done ? '<div class="ex"><span class="hd">Good to know</span>' + text(m.after, v) + '</div>' : '') +
      (allDone() ? '<div class="note good">All nine missions are done. You can read, set, find and explain Linux permissions.</div><div class="actions"><button class="btn" id="bAgain">Play again with new values' + (G.live ? ' (no XP)' : '') + '</button></div>' : '');
  }
  function draw() {
    const box = G.box, old = box.querySelector('.mission'), at = document.activeElement, key = at && box.contains(at) && (at.id || at.getAttribute('data-num') || '');
    const same = old && old.getAttribute('data-id') === G.cur, top = box.scrollTop;
    box.innerHTML = '<article class="mission' + (G.live ? '' : ' card') + '" data-id="' + G.cur + '">' + missionHtml() + '</article>';
    G.pills.innerHTML = pillsHtml();
    if (same) box.scrollTop = top; else box.scrollTop = 0;
    if (key) { const el = document.getElementById(key) || box.querySelector('[data-num="' + key + '"]'); if (el && !el.disabled) el.focus(); }
    tick();
  }
  function go(id) { G.cur = id; G.msg = null; draw(); if (G.moved) G.moved(); }
  document.addEventListener('click', e => {
    const g = e.target.closest('[data-go]'); if (g && G.box) { go(g.getAttribute('data-go')); const h = G.box.querySelector('h2'); if (h && !G.live) h.scrollIntoView({ block: 'nearest' }); return; }
    if (e.target.closest('#bCheck')) check(); else if (e.target.closest('#bHint')) G.hint(G.cur); else if (e.target.closest('#bAgain')) G.again();
  });
  document.addEventListener('input', e => {
    const n = e.target.getAttribute && e.target.getAttribute('data-num'), a = e.target.getAttribute && e.target.getAttribute('data-ask');
    if (n != null) { G.inputs.read[+n] = e.target.value; e.target.className = ''; } if (a != null) G.inputs.kernel[+a] = e.target.value;
  });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.getAttribute && e.target.getAttribute('data-num') != null) { e.preventDefault(); check(); } });
  function check() {
    const m = mission(G.cur), a = m.kind === 'answer' ? G.inputs[m.id] : undefined;
    if (G.busy || G.waitEnd > Date.now()) return;
    if (a && a.some(x => !String(x).trim())) { G.msg = { id: m.id, ok: false, text: m.id === 'read' ? 'Write all three numbers first.' : 'Answer all six requests first.' }; draw(); return; }
    G.check(m, a);
  }
  function tick() {   // the wait after a wrong typed answer
    const w = $('waitLeft'), b = $('bCheck'); if (!w) return;
    const left = Math.max(0, Math.ceil((G.waitEnd - Date.now()) / 1000));
    w.textContent = left ? ' (wait ' + left + ' s)' : ''; if (!G.busy) b.disabled = left > 0;
  }
  setInterval(tick, 500);

  /* ───────────────────────── the public page: a small Linux in the browser ───────────────────────── */
  function publicPage() {
    let v = M.values(), sim = M.room(v), done = {}, hints = {}, hist = [], hi = 0, sel = '';
    const NAMES = { student: 'You', sokha: 'Sokha', vanna: 'Vanna' };
    $('page').innerHTML = '<div class="bar"><span class="pills" id="pills" role="group" aria-label="Missions"></span><span class="grow"></span><span class="muted">Practice version: nothing is saved, no XP</span><button class="btn small" id="sReset">Reset the folder</button></div>' +
      '<div class="play2"><div class="leftcol"><section class="simbox" aria-label="Terminal"><div class="simhead"><span>Type as</span>' +
      Object.keys(NAMES).map(u => '<button data-user="' + u + '">' + { student: 'You (owner)', sokha: 'Sokha (group)', vanna: 'Vanna (others)' }[u] + '</button>').join('') + '</div><div id="simOut"></div></section>' +
      '<section class="card xray" aria-label="X-ray"></section></div><div class="mcol" id="mcol"></div></div>';
    const out = $('simOut'), xr = document.querySelector('.xray');
    const form = document.createElement('form'); form.innerHTML = '<label for="simIn"></label><input id="simIn" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Type a command">'; out.appendChild(form);
    const input = form.querySelector('input'), label = form.querySelector('label');
    const print = (t, c) => { if (!t) return; const s = document.createElement('span'); if (c) s.className = c; s.textContent = t; out.insertBefore(s, form); };
    const ready = () => { label.textContent = sim.ask ? sim.ask.text : sim.prompt().replace(/(~|\/home\/student)\/practice\/play-permissions/, '$1/…');   // short: the X-ray below shows the whole path
      out.scrollTop = out.scrollHeight; document.querySelectorAll('[data-user]').forEach(b => b.setAttribute('aria-pressed', b.getAttribute('data-user') === sim.user)); xray(); };
    const run = line => {
      print(label.textContent, sim.ask ? '' : 'p'); print(line + '\n', 'c');
      const r = sim.run(line); if (r.clear) [...out.childNodes].forEach(n => { if (n !== form) n.remove(); }); print(r.out); ready();
    };
    form.onsubmit = e => { e.preventDefault(); const l = input.value; input.value = ''; if (l.trim() && !sim.ask) { hist.push(l); hi = hist.length; } run(l); };
    out.onclick = () => { if (!String(window.getSelection())) input.focus({ preventScroll: true }); };
    input.onkeydown = e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); hi = Math.max(0, Math.min(hist.length, hi + (e.key === 'ArrowUp' ? -1 : 1))); input.value = hist[hi] || ''; }
      else if (e.key === 'Tab' && !e.shiftKey && input.value.trim()) { e.preventDefault(); complete(); }
      else if (e.ctrlKey && e.key === 'c' && !String(window.getSelection())) { e.preventDefault(); print(label.textContent, 'p'); print(input.value + '^C\n', 'c'); input.value = ''; sim.ask = null; ready(); }
      else if (e.ctrlKey && e.key === 'l') { e.preventDefault(); run('clear'); }
    };
    function complete() {   // Tab: the rest of a command or of a name this person may see
      const m = /^(.*?)([^\s;|&<>]*)$/.exec(input.value), w = m[2]; let list;
      if (!m[1].trim()) list = Sim.commands.filter(c => c.startsWith(w)).map(c => c + ' ');
      else { const i = w.lastIndexOf('/') + 1, d = sim.walk(sim.user, w.slice(0, i) || '.'); if (d.err || !d.node.d || !(sim.bits(sim.user, d.node) & 4)) return;
        list = Object.keys(d.node.d).filter(k => k.startsWith(w.slice(i)) && (w[i] === '.' || k[0] !== '.')).map(k => w.slice(0, i) + k + (d.node.d[k].d ? '/' : ' ')); }
      if (!list.length) return; let p = list[0]; list.forEach(x => { while (!x.startsWith(p)) p = p.slice(0, -1); });
      if (p.length > w.length) input.value = m[1] + p; else if (list.length > 1) { print(label.textContent, 'p'); print(input.value + '\n', 'c'); print(list.map(x => x.trim()).join('  ') + '\n'); ready(); }
    }
    const be = u => { if (u === sim.user) return; sim.stack = []; sim.user = u; sim.umask = 0o022; sim.ask = null; print({ student: '# You are yourself again: the owner of these files.\n', sokha: '# You are Sokha now: not the owner, but in the group class.\n', vanna: '# You are Vanna now: not the owner, not in the group.\n' }[u], 's'); ready(); };
    document.querySelectorAll('[data-user]').forEach(b => { b.onclick = () => { be(b.getAttribute('data-user')); input.focus({ preventScroll: true }); }; });

    /* X-ray: the modes of the folder you are in, and what each of the three people may do. */
    function xray() {
      const dir = sim.get(sim.cwd) || sim.get('/'), names = Object.keys(dir.d).sort().slice(0, 14); if (!names.includes(sel)) sel = names[0] || '';
      const at = k => (sim.cwd === '/' ? '' : sim.cwd) + '/' + k, W = [['u', 6], ['g', 3], ['o', 0]];
      const row = k => { const n = dir.d[k]; return '<tr' + (k === sel ? ' class="sel"' : '') + '><td class="nm"><button data-x="' + esc(k) + '" aria-pressed="' + (k === sel) + '">' + (n.d ? '📁 ' : '📄 ') + esc(k) + '</button></td>' +
        W.map(([w, s]) => '<td>' + ['r', 'w', 'x'].map((b, i) => { const on = n.m >> (s + 2 - i) & 1, cmd = 'chmod ' + w + (on ? '-' : '+') + b + ' ' + (/\s/.test(k) ? "'" + k + "'" : k); return '<button class="tile ' + w + (on ? ' on' : '') + '" data-cmd="' + esc(cmd) + '" title="' + esc(cmd) + '" aria-label="' + esc(cmd) + '">' + (on ? b : '–') + '</button>'; }).join('') + '</td>').join('') +
        '<td class="nm">' + (done.read ? M.oct(n.m) : '?') + '</td></tr>'; };
      let who = '';
      if (sel) {
        const n = dir.d[sel], q = n.d ? [['r', 'see the names (ls)'], ['x', 'go in (cd)'], ['+', 'add and delete files']] : [['r', 'read it'], ['w', 'change it'], ['x', 'run it'], ['d', 'delete it']];
        const may = (u, w) => w === '+' ? sim.can(u, at(sel), 'w').ok && sim.can(u, at(sel), 'x').ok : w === 'x' && !n.d ? sim.can(u, at(sel), 'x').ok && sim.can(u, at(sel), 'r').ok : sim.can(u, at(sel), w).ok;
        who = '<div class="who">' + Object.keys(NAMES).map(u => { const w = sim.walk(u, at(sel)); return '<div><b>' + NAMES[u] + '</b> <span class="muted">' + { u: 'owner', g: 'group', o: 'others' }[sim.cls(u, n)] + '</span>' + q.map(([x, t]) => { const y = may(u, x); return '<div><span class="' + (y ? 'y' : 'n') + '">' + (y ? '✓' : '✗') + '</span> <span class="muted">' + (y ? 'may ' : 'may not ') + '</span>' + t + '</div>'; }).join('') + (w.err === 'EACCES' ? '<div class="n">the way is closed at ' + esc(w.at.split('/').pop() || '/') + '</div>' : '') + '</div>'; }).join('') + '</div>';
      }
      xr.innerHTML = '<h3>X-ray of <code>' + esc(sim.prompt().replace(/^[^:]*:|\$ $/g, '')) + '</code></h3>' + (names.length ? '<div class="rows"><table><thead><tr><th>name</th><th>owner</th><th>group</th><th>others</th><th>number</th></tr></thead><tbody>' + names.map(row).join('') + '</tbody></table></div>' + who +
        '<p class="muted" style="margin:8px 0 0;font-size:14px">Press a letter: its <code>chmod</code> command is written in the terminal, and Enter runs it.' + (done.read ? '' : ' The numbers appear after mission 1.') + '</p>' : '<p class="muted">This folder is empty.</p>');
    }
    xr.onclick = e => { const x = e.target.closest('[data-x]'), c = e.target.closest('[data-cmd]'); if (x) { sel = x.getAttribute('data-x'); xray(); const b = [...xr.querySelectorAll('[data-x]')].find(y => y.getAttribute('data-x') === sel); if (b) b.focus(); } if (c) { input.value = c.getAttribute('data-cmd'); input.focus({ preventScroll: true }); } };

    const fresh = (again) => { if (again) { v = M.values(); done = {}; hints = {}; G.inputs = {}; } const cwd = sim.cwd; sim = M.room(v); if (!again && sim.get(cwd)) sim.cwd = cwd; G.v = M.pub(v); };
    Object.assign(G, { box: $('mcol'), pills: $('pills'), v: M.pub(v), prog: id => ({ done: !!done[id], hints: hints[id] || 0 }),
      hint: id => { hints[id] = (hints[id] || 0) + 1; draw(); },
      check: (m, a) => {
        let r; if (m.kind === 'answer') { const x = M.checkAnswer(m.id, v, a); r = { ok: x.ok, text: x.msg, marks: x.marks }; if (!x.ok) G.waitEnd = Date.now() + 5000; }
        else { sim.collect = true; const c = M.checks(sim.snapshot(M.TOP), v).filter(x => x.id.startsWith(m.id + '-')); r = { ok: c.every(x => x.ok), checks: c, text: 'Mission ' + m.n + ' is done.' }; }
        if (r.ok) { done[m.id] = true; toast('Mission ' + m.n + ' is done!'); } G.msg = Object.assign(r, { id: m.id }); draw(); xray();
      },
      again: () => { fresh(true); go('read'); print('# New values, a new folder.\n', 's'); ready(); } });
    $('sReset').onclick = () => { fresh(false); print('# The starting files are back. Finished missions stay finished.\n', 's'); ready(); };
    print('A small Linux in your browser. Everything in this folder is yours: chmod works without sudo.\nType help for the commands. Tab completes a name, the up arrow brings back the last line.\n\n', 's');
    ready(); draw();
    window.PermPlayground = { get sim() { return sim; }, get v() { return v; }, run, G };   // for the tests
  }

  /* ───────────────────────── the class room ───────────────────────── */
  const S = { view: null, entered: false, ws: null, wsOpen: false, connecting: false, retry: 0, q: [], ping: null, locked: '', term: null, fit: null, pasteOff: false, stopRetry: false, lobbyKey: '' };
  const LOCK_WHY = { fs_exit: 'You left full screen.', restart: 'The room was opened again (the page was reloaded or opened somewhere else).', panel: 'A side panel was opened beside the page.', leave: 'You left the page.', fs_refused: 'This browser did not go full screen. Use Chrome or Edge and allow full screen.' };
  const TOP = M.FOLDER;
  function take(v) { T.sync(v.now); S.view = v; G.v = v.values; return v; }
  const load = () => api('/api/practice/playground?topic=' + encodeURIComponent(ROOM)).then(take);
  const keyOf = v => [v.closed_why, T.state(v.schedule), v.schedule && v.schedule.closes_at, v.attempt, JSON.stringify(v.missions.map(m => [m.done, m.hints]))].join('|');

  function lobby(err) {
    const v = S.view; S.lobbyKey = v ? keyOf(v) : '';
    if (!v) { $('page').innerHTML = '<div class="wrap"><div class="card"><p class="note bad">' + esc(err) + '</p><div class="actions"><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a></div></div></div>'; return; }
    const st = T.state(v.schedule), at = T.nextChange(v.schedule), n = v.missions.filter(m => m.done).length, r = v.rules, pc = x => Math.round(100 * x) + '%';
    $('page').innerHTML = '<div class="wrap">' + (err ? '<p class="note bad" role="alert" style="margin:0">' + esc(err) + '</p>' : '') +
      '<div class="card"><h2>Nine small missions, one terminal</h2><p>You will read badges, set them, lock and unlock folders, and hunt open files in a project. You work alone, in your own account, in <code>' + esc(v.folder) + '</code>. Those files are yours, so <code>chmod</code> works <b>without sudo</b>.</p>' +
      (v.closed_why ? '<p class="note">' + esc(v.closed_why) + (st === 'scheduled' ? ' It opens ' + esc(T.when(at)) + '.' : '') + '</p>' : '<p class="muted">The room closes ' + esc(T.when(at)) + (st === 'late' ? ' (half XP now)' : '') + '.</p>') +
      '<div class="actions">' + (v.closed_why ? '' : '<button class="btn primary big" id="bEnter">⛶ ' + (n ? 'Go on' : 'Enter the room') + ' (full screen)</button>') +
      '<a class="btn" href="permissions-lesson.html">Teaching mode</a><a class="btn" href="permission-playground.html">Practice version (no XP)</a><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a></div></div>' +
      '<div class="card"><h2>Your missions · ' + n + ' of ' + v.missions.length + ' done</h2><ul class="mlist">' + v.missions.map(m => '<li><span class="num' + (m.done ? ' done' : '') + '">' + (m.done ? '✓' : m.n) + '</span><b>' + esc(m.title) + '</b><span class="muted">' + m.xp + ' XP</span></li>').join('') + '</ul></div>' +
      '<div class="card"><h2>Rules</h2><ul><li>Do the missions in any order. The numbers go from easy to hard.</li><li>Checking the terminal costs nothing. After a wrong typed answer you wait a few seconds.</li>' +
      '<li>Three hints for each mission: you keep ' + pc(r.hint_share[1]) + ', ' + pc(r.hint_share[2]) + ' or ' + pc(r.hint_share[3]) + ' of its XP. No hint: ' + pc(r.no_hint_bonus) + ' more.</li>' +
      '<li>Stay in full screen. If you leave it, the room locks for a while.</li><li>Broke the folder? <b>Reset the folder</b> brings the starting files back. Finished missions stay finished.</li></ul></div></div>';
    if ($('bEnter')) $('bEnter').onclick = enterRoom;
  }
  function goFull() {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().then(() => { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {}); })
      .catch(() => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit', why: 'refused' }); });
  }
  function enterRoom() {
    goFull();   // inside the click, while the browser allows it
    const b = $('bEnter'); b.disabled = true; b.textContent = 'Making your folder…';
    act('enter').then(v => {
      take(v); S.entered = true; S.stopRetry = false; S.q = [{ t: 'e', k: 'start', cts: Date.now() }];
      document.documentElement.classList.add('playing'); G.cur = firstOpen(); G.msg = null; G.moved(); setupTerm(); connect(); draw();
    }).catch(err => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); lobby(err.message); });
  }
  function leaveRoom(why) {
    const w = S.ws; S.ws = null; S.wsOpen = false; S.connecting = false; clearInterval(S.ping);
    if (w) { w.onclose = w.onmessage = null; try { w.send(JSON.stringify({ t: 'e', k: 'stop', cts: Date.now() })); w.close(); } catch (e) {} }
    if (S.entered) act('leave').catch(() => {});
    S.entered = false; G.busy = false; hideLock(); document.documentElement.classList.remove('playing');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    load().then(() => lobby(why || '')).catch(() => lobby(why || ''));
  }
  function setupTerm() {
    if (!S.term) {
      S.term = new window.Terminal({ fontFamily: '"Fira Code", ui-monospace, Consolas, monospace', fontSize: 16, lineHeight: 1.2, cursorBlink: false, scrollback: 5000,
        theme: { background: '#0d1117', foreground: '#c9d1d9', cursor: '#00ff41', selectionBackground: '#00d4ff40' } });
      S.fit = new window.FitAddon.FitAddon(); S.term.loadAddon(S.fit); S.term.open($('term'));
      S.term.onData(d => { if (S.wsOpen) S.ws.send(JSON.stringify({ t: 'i', d: d })); });
      S.term.onResize(sz => { if (S.wsOpen) S.ws.send(JSON.stringify({ t: 'r', cols: sz.cols, rows: sz.rows })); });
      window.addEventListener('resize', fitNow);
      $('term').addEventListener('paste', e => { const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
        if (S.pasteOff) { e.preventDefault(); e.stopPropagation(); sendEv({ k: 'paste_blocked', n: t.length }); toast('Pasting is switched off: type the command.', true); return; }
        sendEv({ k: 'paste', n: t.length }); }, true);
    }
    setTimeout(fitNow, 50);
  }
  function fitNow() { if (S.fit) try { S.fit.fit(); } catch (e) {} }
  function typeLine(line) { if (S.wsOpen) S.ws.send(JSON.stringify({ t: 'i', d: line + '\r' })); if (S.term) S.term.focus(); }
  function sendEv(ev) { ev.t = 'e'; ev.cts = Date.now(); if (S.wsOpen) { try { S.ws.send(JSON.stringify(ev)); } catch (e) {} } else if (S.q.length < 100) S.q.push(ev); }
  function tstat(t, bad) { const el = $('gTstat'); el.textContent = t || ''; el.className = 'tstat' + (bad ? ' bad' : ''); }
  function connect() {
    if (!S.entered || S.wsOpen || S.connecting || S.stopRetry) return;
    S.connecting = true; tstat('connecting…');
    act('ticket').then(t => {
      if (!S.entered) { S.connecting = false; return; }
      const w = S.ws = new WebSocket(GW || t.url); w.binaryType = 'arraybuffer';
      w.onopen = () => w.send(JSON.stringify({ t: 'auth', ticket: t.ticket, cols: S.term.cols, rows: S.term.rows }));
      w.onmessage = m => {
        if (S.ws !== w) return;
        if (typeof m.data !== 'string') { S.term.write(new Uint8Array(m.data)); return; }
        let msg; try { msg = JSON.parse(m.data); } catch (e) { return; }
        if (msg.t === 'hello') {
          S.wsOpen = true; S.connecting = false; S.retry = 0; S.pasteOff = msg.paste === 'block'; tstat('');
          while (S.q.length) w.send(JSON.stringify(S.q.shift()));
          clearInterval(S.ping); S.ping = setInterval(() => { if (S.wsOpen) try { w.send(JSON.stringify({ t: 'ping' })); } catch (e) {} }, 5000);
          if (!document.fullscreenElement) sendEv({ k: 'fs_exit', why: document.documentElement.requestFullscreen ? '' : 'refused' });
          fitNow(); S.term.focus();
        } else if (msg.t === 'queue') tstat('the practice room is full: you are number ' + msg.pos + ' in the queue');
        else if (msg.t === 'lock') showLock(msg);
        else if (msg.t === 'unlocked') hideLock();
        else if (msg.t === 'note' && msg.what === 'paste_blocked') toast('Pasting is switched off: type the command.', true);
        else if (msg.t === 'note' && msg.what === 'shell_end') S.term.write('\r\n\x1b[33m[the shell ended; a new one opens]\x1b[0m\r\n');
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
    else if (why === 'idle') { S.stopRetry = true; tstat('disconnected after 15 minutes without typing: press a key in the terminal to reconnect', true); const d = S.term.onData(() => { d.dispose(); S.stopRetry = false; S.retry = 0; connect(); }); }
    else if (why === 'shell_end') { S.ws = null; S.connecting = false; setTimeout(connect, 500); }
    else tstat('the room closed this connection (' + why + ')', true);
  }
  function showLock(msg) {
    S.locked = msg.why || 'fs_exit'; $('lkWhy').textContent = LOCK_WHY[S.locked] || LOCK_WHY.fs_exit;
    S.lockEnd = Date.now() + Math.max(0, msg.left || 0) * 1000; $('lkErr').textContent = msg.bad === 'early' ? 'The wait is not over yet.' : '';
    $('lockDlg').style.display = 'flex'; $('game').setAttribute('inert', '');
    clearInterval(S.lockT);
    const t = () => { const left = Math.max(0, Math.ceil((S.lockEnd - Date.now()) / 1000)); $('lkCount').textContent = left > 0 ? mmss(left) : 'You can go back now.'; $('lkBack').disabled = left > 0 || !S.wsOpen; };
    t(); S.lockT = setInterval(t, 250);
  }
  function hideLock() { S.locked = ''; clearInterval(S.lockT); $('lockDlg').style.display = 'none'; $('game').removeAttribute('inert'); }
  function trouble(err) {   // an action the server refused
    G.busy = false;
    if (err.data && err.data.view) take(err.data.view);
    if (err.status === 409 && /closed|not open|no session/.test(err.message)) { leaveRoom(err.message); return; }
    if (err.status === 423 && err.data && err.data.gate && err.data.gate.why === 'socket') connect();
    if (err.data && err.data.retry_s) G.waitEnd = Date.now() + 1000 * err.data.retry_s;
    G.msg = { id: G.cur, ok: false, text: err.message }; draw();
  }
  function classRoom() {
    const by = id => S.view.missions.find(m => m.id === id) || {}, paid = {};
    Object.assign(G, { live: true, box: $('gMission'), pills: $('gPills'), prog: id => ({ done: by(id).done, hints: by(id).hints || 0, xp: paid[id] }),
      moved: () => { const w = by(G.cur).wait; G.waitEnd = w ? Date.now() + 1000 * w : 0; $('gPlay').classList.toggle('answer', G.cur === 'kernel'); setTimeout(fitNow, 50); },
      hint: id => { if (G.busy) return; G.busy = true; draw(); act('hint', { mission: id }).then(v => { G.busy = false; take(v); draw(); }).catch(trouble); },
      check: (m, a) => {
        G.busy = true; G.msg = null; draw();
        act('check', { mission: m.id, answer: a }).then(d => {
          G.busy = false; take(d.view); G.msg = { id: m.id, ok: d.ok, text: d.msg, checks: d.checks, marks: d.marks };
          if (d.ok) { if (d.award && d.award.xp) paid[m.id] = d.award.xp; toast('Mission ' + m.n + ' is done!' + (d.award && d.award.xp ? ' +' + d.award.xp + ' XP' : '')); }
          const w = by(m.id).wait; G.waitEnd = w ? Date.now() + 1000 * w : 0; draw();
        }).catch(trouble);
      },
      again: () => { if (G.busy) return; G.busy = true; draw(); act('again').then(v => { G.busy = false; take(v); G.inputs = {}; go('read'); typeLine('cd ' + TOP + ' && clear'); if (S.ws) try { S.ws.close(); } catch (e) {} }).catch(trouble); } });
    $('gReset').onclick = () => {
      const b = $('gReset');
      if (!b.classList.contains('primary')) { b.classList.add('primary'); b.textContent = 'Sure? Your changes are lost'; clearTimeout(b.t); b.t = setTimeout(() => { b.classList.remove('primary'); b.textContent = 'Reset the folder'; }, 5000); return; }
      clearTimeout(b.t); b.classList.remove('primary'); b.disabled = true; b.textContent = 'Resetting…';
      const end = () => { b.disabled = false; b.textContent = 'Reset the folder'; };
      act('reset').then(v => { end(); take(v); G.msg = null; draw(); toast('The starting files are back.'); typeLine('cd ' + TOP); }).catch(err => { end(); trouble(err); });
    };
    $('gLeave').onclick = () => leaveRoom('');
    $('lkBack').onclick = () => { goFull(); if (S.wsOpen) try { S.ws.send(JSON.stringify({ t: 'unlock' })); } catch (e) {} };
    document.addEventListener('fullscreenchange', () => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit' }); setTimeout(fitNow, 100); });
    setInterval(() => {   // the schedule may change on the quiz board
      if (document.hidden || !S.view || G.busy) return;
      const old = keyOf(S.view);
      load().then(v => { if (S.entered && v.closed_why) leaveRoom(v.closed_why); else if (keyOf(v) !== old) { if (S.entered) draw(); else lobby(); } }).catch(() => {});
    }, 10000);
    setInterval(() => { if (!S.entered || !S.view) return; const s = S.view.schedule, st = T.state(s), at = T.nextChange(s); $('gRoom').textContent = st === 'open' ? 'room closes in ' + T.left(at - T.now()) : st === 'late' ? 'half XP for ' + T.left(at - T.now()) : ''; }, 1000);
    load().then(() => lobby()).catch(err => lobby(err.message));
  }

  /* ── start ── */
  (function () { const r = document.documentElement, b = document.createElement('button'); b.className = 'themeBtn'; document.body.appendChild(b);
    const lab = () => b.textContent = r.getAttribute('data-theme') === 'light' ? '☾ Dark' : '☀ Light'; lab();
    b.onclick = () => { const t = r.getAttribute('data-theme') === 'light' ? 'dark' : 'light'; if (t === 'light') r.setAttribute('data-theme', 'light'); else r.removeAttribute('data-theme'); try { localStorage.setItem('os-theme', t); } catch (e) {} lab(); }; })();
  if (!ROOM) publicPage(); else if (!token) toPortal(); else classRoom();
})();
