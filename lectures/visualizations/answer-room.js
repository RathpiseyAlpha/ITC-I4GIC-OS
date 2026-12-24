/* A game room that is played on the page, without a terminal. One script for every such room; the topic is in its own file
   (deadlock-missions.js), which sets window.RoomTopic and is loaded before this one:

     ID, TITLE, LESSON [address, label], LOBBY {title, text}, END (said when all missions are done)
     LIST      the missions: {id, n, title, xp, skill, boss, goal, idea, example {title, html}, steps(v), blocks(v), hints(v), after}
     check(mission, v, answer) -> {ok, msg, marks}: the same rule as check_answer() of the server's file
     window.RoomSamples: value sets for the practice version, made by tools/make_room_samples.py

   Public (no ?room): the practice version, nothing is saved. Class room (?room=<id>): signed in through the portal, full
   screen, values, checks, hints and XP from /api/practice/playground, and a socket to the gateway that opens no shell.

   blocks(v) is what the student works on, from top to bottom. Every field has one place in the answer, a flat list of strings:
     {html}                                     text or a picture
     {live: a => html}                          a picture that follows the answers so far
     {k:'number', q}                            a whole number
     {k:'choice', q, options:[[value,text]], pic}   one of a few; with pic, the choices stand side by side as cards
     {k:'order', q, items:[...]}                put the items in order: one place for each item
     {k:'table', head:[html rows], rows:[[cell]]}   a cell is html, {num:1}, {opt:[[value,text]]} or {tick:label} (yes or no);
                                                a cell or a string that starts with '|' begins a new group of columns
   In the texts, `code` and **bold** are drawn; they are written in the topic's file, so they may hold HTML of their own. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id), M = window.RoomTopic, T = window.QuizTime;
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmt = s => s.replace(/`([^`]+)`/g, (m, c) => '<code>' + c.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const QS = new URLSearchParams(location.search), ROOM = QS.get('room') || '';
  const LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
  let API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
  if (LINK.api) API = LINK.api;
  const GW = LINK.gw, token = sessionStorage.getItem('authToken') || '', FILE = location.pathname.split('/').pop() || M.ID + '-playground.html';
  const SELF = 'lectures/visualizations/' + FILE + '?room=' + encodeURIComponent(ROOM) + (LINK.api ? '&api=' + encodeURIComponent(LINK.api) : '');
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
     v: the values; prog(id) -> {done, hints, xp}; hint(id), check(mission, answer), again(): what the buttons do. */
  const G = { cur: M.LIST[0].id, v: null, prog: null, inputs: {}, msg: null, busy: false, waitEnd: 0, live: false };
  const mission = id => M.LIST.find(m => m.id === id), text = (x, v) => fmt(typeof x === 'function' ? x(v) : x);
  const firstOpen = () => (M.LIST.find(m => !G.prog(m.id).done) || M.LIST[0]).id;
  const allDone = () => M.LIST.every(m => G.prog(m.id).done);
  const isTick = c => c && typeof c === 'object' && c.tick, isField = c => c && typeof c === 'object' && (c.num || c.opt || c.tick);

  /* the places of a mission's answer: one empty string for each field, "no" for a cell to tick */
  function empty(blocks) {
    return blocks.reduce((a, b) => a.concat(b.k === 'number' || b.k === 'choice' ? [''] : b.k === 'order' ? b.items.map(() => '') :
      b.k === 'table' ? b.rows.flat().filter(isField).map(c => isTick(c) ? 'no' : '') : []), []);
  }
  const answerOf = m => G.inputs[m.id] || (G.inputs[m.id] = empty(m.blocks(G.v[m.id])));

  function blocksHtml(m, off) {
    const a = answerOf(m), marks = G.msg && G.msg.id === m.id && G.msg.marks, dis = off ? ' disabled' : ''; let at = 0, orders = 0, html = '', cards = '';
    const num = (i, label) => '<input class="n' + (marks ? marks[i] ? ' good' : ' bad' : '') + '"' + (marks ? ' aria-invalid="' + !marks[i] + '"' : '') + ' id="f' + i + '" data-slot="' + i + '" inputmode="numeric" autocomplete="off" maxlength="4" value="' + esc(a[i]) + '"' + (label ? ' aria-label="' + esc(label) + '"' : '') + dis + '>';
    const radios = (i, options, label) => '<span class="yn" role="radiogroup" aria-label="' + esc(label) + '">' + options.map((o, k) => '<label><input type="radio" id="f' + i + '-' + k + '" name="f' + i + '" data-slot="' + i + '" value="' + esc(o[0]) + '"' + (a[i] === o[0] ? ' checked' : '') + dis + '>' + esc(o[1]) + '</label>').join('') + '</span>';
    const plain = s => s.replace(/<[^>]*>/g, ' ').replace(/[`*]/g, '').trim();
    const flush = () => { if (cards) html += '<div class="pics">' + cards + '</div>'; cards = ''; };
    m.blocks(G.v[m.id]).forEach((b, bi) => {
      if (!b.pic) flush();
      if (b.live) html += '<div data-live="' + bi + '">' + b.live(a) + '</div>';
      else if (b.html != null) html += '<div>' + fmt(b.html) + '</div>';
      else if (b.k === 'number') { html += '<div class="f"><label class="q" for="f' + at + '">' + fmt(b.q) + '</label>' + num(at) + '</div>'; at++; }
      else if (b.k === 'choice') {
        const one = '<div class="f">' + (b.pic || '') + '<span class="q">' + fmt(b.q) + '</span>' + radios(at, b.options, plain(b.q)) + '</div>'; at++;
        if (b.pic) cards += one; else html += one;
      } else if (b.k === 'order') {
        const n = b.items.length, got = a.slice(at, at + n).filter(Boolean), from = at, o = orders++;
        html += '<div class="ord" role="group" aria-label="' + esc(plain(b.q)) + '"><span>' + fmt(b.q) + '</span><div class="row">' +
          b.items.map((x, i) => got[i] ? '<button class="slot" id="s' + o + '-' + i + '" data-back="' + from + ',' + n + ',' + i + '" title="Take it back" aria-label="Place ' + (i + 1) + ': ' + esc(got[i]) + '. Take it back"' + dis + '><b>' + (i + 1) + '</b>' + esc(got[i]) + '</button>' : '<span class="slot"><b>' + (i + 1) + '</b></span>').join('') + '</div>' +
          (got.length < n ? '<div class="row"><span class="muted">Press the next one:</span>' + b.items.filter(x => !got.includes(x)).map(x => '<button class="tileb" id="t' + o + '-' + esc(x) + '" data-put="' + from + ',' + n + '" data-x="' + esc(x) + '"' + dis + '>' + esc(x) + '</button>').join('') + '</div>' : off ? '' : '<span class="muted">Press a place to take it back.</span>') + '</div>';
        at += n;
      } else if (b.k === 'table') {
        const cell = (c, tag, row, i) => {
          let group = ''; if (typeof c === 'string' && c[0] === '|') { group = ' class="g"'; c = c.slice(1); } else if (c && c.g) group = ' class="g"';
          const label = row + (c && c.label ? ': ' + c.label : ''), at0 = at; let h = c;
          if (isField(c)) { at++;
            h = c.num ? num(at0, label) : c.tick ? '<input type="checkbox" id="f' + at0 + '" data-slot="' + at0 + '" aria-label="' + esc(row + ': ' + c.tick) + '"' + (a[at0] === 'yes' ? ' checked' : '') + dis + '>' :
              '<select id="f' + at0 + '" data-slot="' + at0 + '" aria-label="' + esc(label) + '"' + dis + '><option value="">…</option>' + c.opt.map(o => '<option value="' + esc(o[0]) + '"' + (a[at0] === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>'; }
          return '<' + tag + group + (tag === 'th' && i === 0 ? ' scope="row"' : '') + (c && c.opt ? ' data-label="' + esc(c.label) + '"' : '') + '>' + h + '</' + tag + '>';
        };
        html += (b.q ? '<div>' + fmt(b.q) + '</div>' : '') + '<div class="tb' + (b.rows.flat().some(c => c && c.opt) ? ' sel' : '') + '"><table><thead>' + b.head.map(h => '<tr>' + h + '</tr>').join('') + '</thead><tbody>' +
          b.rows.map(r => '<tr>' + r.map((c, i) => cell(c, i ? 'td' : 'th', plain(String(r[0])), i)).join('') + '</tr>').join('') + '</tbody></table></div>';
      }
    });
    flush();
    return html;
  }

  function pillsHtml() {
    return M.LIST.map(m => { const d = G.prog(m.id).done; return '<button class="pill' + (d ? ' done' : '') + (G.cur === m.id ? ' cur' : '') + '" data-go="' + m.id + '" title="' + esc(m.title) + '" aria-label="Mission ' + m.n + ': ' + esc(m.title) + (d ? ', done' : '') + '"' + (G.cur === m.id ? ' aria-current="step"' : '') + '>' + (d ? '✓ ' : '') + m.n + (m.boss ? ' ★' : '') + '</button>'; }).join('');
  }
  function missionHtml() {
    const m = mission(G.cur), p = G.prog(m.id), v = G.v[m.id], next = M.LIST[m.n], r = G.msg && G.msg.id === m.id ? G.msg : null, off = G.busy ? ' disabled' : '';
    return '<div class="side"><div class="lockhead"><span class="num' + (p.done ? ' done' : '') + '">' + (p.done ? '✓' : m.n) + '</span><h2>' + esc(m.title) + '</h2>' + (m.boss ? '<span class="chip boss">★ Boss</span>' : '') + '<span class="chip">' + esc(m.skill) + '</span><span class="chip">' + m.xp + ' XP</span></div>' +
      '<p class="goal">' + text(m.goal, v) + '</p>' +
      '<div class="thought"><span class="hd">The idea</span>' + text(m.idea, v) + '</div>' +
      (m.example ? '<div class="ex"><span class="hd">' + esc(m.example.title) + '</span>' + fmt(m.example.html) + '</div>' : '') +
      '<ol class="steps">' + m.steps(v).map(s => '<li><div>' + fmt(s) + '</div></li>').join('') + '</ol></div>' +
      '<div class="work"><div class="fields">' + blocksHtml(m, p.done || G.busy) + '</div>' +
      (p.hints ? '<div class="hints">' + m.hints(v).slice(0, p.hints).map((h, i) => '<div class="h"><b>Hint ' + (i + 1) + '.</b> ' + fmt(h) + '</div>').join('') + '</div>' : '') +
      (r ? '<p class="note ' + (r.ok ? 'good' : 'bad') + '" role="status">' + esc(r.text) + '</p>' : '') +
      '<div class="actions">' + (p.done ? '<span class="note good">✓ Done' + (p.xp ? ' · +' + p.xp + ' XP' : '') + '</span>' : '<button class="btn primary" id="bCheck"' + off + '>' + (G.busy ? 'Checking…' : 'Check mission ' + m.n) + '<span id="waitLeft"></span></button>' +
        (p.hints < 3 ? '<button class="btn" id="bHint"' + off + '>' + (p.hints ? 'Next hint' : 'Hint') + ' (' + p.hints + ' of 3 used)</button>' : '')) +
        (p.done && next ? '<button class="btn primary" data-go="' + next.id + '">Mission ' + next.n + ' ▶</button>' : '') + '</div>' +
      (p.done ? '<div class="ex"><span class="hd">In practice</span>' + text(m.after, v) + '</div>' : '') +
      (allDone() ? '<p class="note good">' + esc(M.END) + '</p><div class="actions"><button class="btn" id="bAgain">Play again with new numbers' + (G.live ? ' (no XP)' : '') + '</button></div>' : '') + '</div>';
  }
  function draw(focus) {
    const box = G.box, old = box.querySelector('.mission'), el = document.activeElement, key = focus || (el && box.contains(el) ? el.id : '');
    const same = old && old.getAttribute('data-id') === G.cur, top = box.scrollTop;
    box.innerHTML = '<article class="mission" data-id="' + G.cur + '">' + missionHtml() + '</article>';
    G.pills.innerHTML = pillsHtml();
    box.scrollTop = same ? top : 0;
    const back = key && $(key); if (back && !back.disabled) back.focus({ preventScroll: true });
    tick();
  }
  function go(id) { G.cur = id; G.msg = null; if (G.moved) G.moved(); draw(); }
  document.addEventListener('click', e => {
    if (!G.box) return;
    const g = e.target.closest('[data-go]'), put = e.target.closest('[data-put]'), back = e.target.closest('[data-back]');
    if (g) { go(g.getAttribute('data-go')); if (!G.live) G.box.scrollIntoView({ block: 'start' }); return; }
    if (put || back) {   // an order: the next place gets the item, or a place gives it back
      const m = mission(G.cur), a = answerOf(m), [from, n, i] = (put || back).getAttribute(put ? 'data-put' : 'data-back').split(',').map(Number), id = (put || back).id;
      const got = a.slice(from, from + n).filter(Boolean); if (put) got.push(put.getAttribute('data-x')); else got.splice(i, 1);
      for (let j = 0; j < n; j++) a[from + j] = got[j] || '';
      G.msg = null; draw(id);
      if (document.activeElement === document.body) { const o = G.box.querySelectorAll('.ord')[+id.slice(1).split('-')[0]], t = o && (o.querySelector('.tileb') || o.querySelector('button.slot')); if (t) t.focus({ preventScroll: true }); }
      return;
    }
    if (e.target.closest('#bCheck')) check(); else if (e.target.closest('#bHint')) G.hint(G.cur); else if (e.target.closest('#bAgain')) G.again();
  });
  function typed(e) {
    const i = e.target.getAttribute && e.target.getAttribute('data-slot'); if (i == null || !G.box) return;
    const m = mission(G.cur), a = answerOf(m), el = e.target;
    a[+i] = el.type === 'checkbox' ? (el.checked ? 'yes' : 'no') : el.value;
    el.classList.remove('good', 'bad'); el.removeAttribute('aria-invalid');
    const blocks = m.blocks(G.v[m.id]); G.box.querySelectorAll('[data-live]').forEach(d => { d.innerHTML = blocks[+d.getAttribute('data-live')].live(a); });
  }
  document.addEventListener('input', typed);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches && e.target.matches('input.n')) { e.preventDefault(); check(); } });
  function check() {
    const m = mission(G.cur), a = answerOf(m).map(x => x.trim()), left = a.filter(x => !x).length;
    if (G.busy || G.waitEnd > Date.now() || G.prog(m.id).done) return;
    if (left) { G.msg = { id: m.id, ok: false, text: left === 1 ? 'One answer is still empty.' : left + ' answers are still empty.' }; draw(); return; }
    G.check(m, a);
  }
  function tick() {   // the wait after a wrong answer
    const w = $('waitLeft'), b = $('bCheck'); if (!w) return;
    const left = Math.max(0, Math.ceil((G.waitEnd - Date.now()) / 1000));
    w.textContent = left ? ' (wait ' + left + ' s)' : ''; if (!G.busy) b.disabled = left > 0;
  }
  setInterval(tick, 500);

  /* ───────────────────────── the public page: practice, nothing is saved ───────────────────────── */
  function publicPage() {
    const all = window.RoomSamples; let n = Math.floor(Math.random() * all.length), done = {}, hints = {};
    $('page').innerHTML = '<div class="bar"><span class="pills" id="pills" role="group" aria-label="Missions"></span><span class="grow"></span><span class="muted">Practice version: nothing is saved, no XP</span><button class="btn small" id="bNew">New numbers</button></div><div id="mcol"></div>';
    const fresh = () => { n = (n + 1) % all.length; done = {}; hints = {}; G.inputs = {}; G.waitEnd = 0; G.v = all[n]; };
    Object.assign(G, { box: $('mcol'), pills: $('pills'), v: all[n], prog: id => ({ done: !!done[id], hints: hints[id] || 0 }),
      hint: id => { hints[id] = (hints[id] || 0) + 1; draw(); },
      check: (m, a) => {
        const r = M.check(m.id, G.v[m.id], a); G.msg = { id: m.id, ok: r.ok, text: r.msg, marks: r.marks };
        if (r.ok) { done[m.id] = true; toast('Mission ' + m.n + ' is done!'); } else G.waitEnd = Date.now() + 5000;
        draw();
      },
      again: () => { fresh(); go(M.LIST[0].id); G.box.scrollIntoView({ block: 'start' }); } });
    $('bNew').onclick = () => { fresh(); G.msg = null; draw(); toast('New numbers, and every mission is open again.'); };
    draw();
    window.AnswerRoom = { G, draw, go, M };   // for the tests
  }

  /* ───────────────────────── the class room ───────────────────────── */
  const S = { view: null, entered: false, ws: null, wsOpen: false, connecting: false, retry: 0, q: [], ping: null, locked: '', stopRetry: false };
  const LOCK_WHY = { fs_exit: 'You left full screen.', restart: 'The room was opened again (the page was reloaded or opened somewhere else).', panel: 'A side panel was opened beside the page.', leave: 'You left the page.', fs_refused: 'This browser did not go full screen. Use Chrome or Edge and allow full screen.' };
  function take(v) { T.sync(v.now); S.view = v; G.v = v.values; return v; }
  const load = () => api('/api/practice/playground?topic=' + encodeURIComponent(ROOM)).then(take);
  const keyOf = v => [v.closed_why, T.state(v.schedule), v.schedule && v.schedule.closes_at, v.attempt, JSON.stringify(v.missions.map(m => [m.done, m.hints]))].join('|');

  function lobby(err) {
    const v = S.view;
    if (!v) { $('page').innerHTML = '<div class="wrap"><div class="card"><p class="note bad">' + esc(err) + '</p><div class="actions"><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a></div></div></div>'; return; }
    const st = T.state(v.schedule), at = T.nextChange(v.schedule), n = v.missions.filter(m => m.done).length, r = v.rules, pc = x => Math.round(100 * x) + '%';
    $('page').innerHTML = '<div class="wrap">' + (err && err !== v.closed_why ? '<p class="note bad" role="alert">' + esc(err) + '</p>' : '') +
      '<div class="card"><h2>' + esc(M.LOBBY.title) + '</h2><p>' + fmt(M.LOBBY.text) + '</p>' +
      (v.closed_why ? '<p class="note">' + esc(v.closed_why) + (st === 'scheduled' ? ' It opens ' + esc(T.when(at)) + '.' : '') + '</p>' : '<p class="muted">The room closes ' + esc(T.when(at)) + (st === 'late' ? ' (half XP now)' : '') + '.</p>') +
      '<div class="actions">' + (v.closed_why ? '' : '<button class="btn primary big" id="bEnter">⛶ ' + (n ? 'Go on' : 'Enter the room') + ' (full screen)</button>') +
      '<a class="btn" href="' + esc(M.LESSON[0]) + '">' + esc(M.LESSON[1]) + '</a><a class="btn" href="' + esc(FILE) + '">Practice version (no XP)</a><a class="btn" href="../../quiz-rooms.html">All quiz rooms</a></div></div>' +
      '<div class="card"><h2>Your missions · ' + n + ' of ' + v.missions.length + ' done</h2><ul class="mlist">' + v.missions.map(m => '<li><span class="num' + (m.done ? ' done' : '') + '">' + (m.done ? '✓' : m.n) + '</span><b>' + esc(m.title) + '</b><span class="muted">' + m.xp + ' XP</span></li>').join('') + '</ul></div>' +
      '<div class="card"><h2>Rules</h2><ul><li>Do the missions in any order. The numbers go from easy to hard.</li><li>Take paper and a pencil: you will need them from mission 5 on.</li><li>Your numbers are your own: your neighbour has others.</li><li>After a wrong answer you wait a few seconds.</li>' +
      '<li>Three hints for each mission: you keep ' + pc(r.hint_share[1]) + ', ' + pc(r.hint_share[2]) + ' or ' + pc(r.hint_share[3]) + ' of its XP. No hint: ' + pc(r.no_hint_bonus) + ' more.</li>' +
      '<li>Stay in full screen. If you leave it, the room locks for a while.</li></ul></div></div>';
    if ($('bEnter')) $('bEnter').onclick = enterRoom;
  }
  function goFull() {
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit', why: 'refused' }); });
  }
  function enterRoom() {
    goFull();   // inside the click, while the browser allows it
    const b = $('bEnter'); b.disabled = true;
    act('enter').then(v => {
      take(v); S.entered = true; S.stopRetry = false; S.q = [{ t: 'e', k: 'start', cts: Date.now() }];
      document.documentElement.classList.add('playing'); go(firstOpen()); connect();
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
  function sendEv(ev) { ev.t = 'e'; ev.cts = Date.now(); if (S.wsOpen) { try { S.ws.send(JSON.stringify(ev)); } catch (e) {} } else if (S.q.length < 100) S.q.push(ev); }
  function stat(t, bad) { const el = $('gStat'); el.textContent = t || ''; el.className = bad ? 'bad' : ''; }
  function connect() {
    if (!S.entered || S.wsOpen || S.connecting || S.stopRetry) return;
    S.connecting = true; stat('connecting…');
    act('ticket').then(t => {
      if (!S.entered) { S.connecting = false; return; }
      const w = S.ws = new WebSocket(GW || t.url);
      w.onopen = () => w.send(JSON.stringify({ t: 'auth', ticket: t.ticket, cols: 80, rows: 24 }));
      w.onmessage = m => {
        if (S.ws !== w || typeof m.data !== 'string') return;
        let msg; try { msg = JSON.parse(m.data); } catch (e) { return; }
        if (msg.t === 'hello') {
          S.wsOpen = true; S.connecting = false; S.retry = 0; stat('');
          while (S.q.length) w.send(JSON.stringify(S.q.shift()));
          clearInterval(S.ping); S.ping = setInterval(() => { if (S.wsOpen) try { w.send(JSON.stringify({ t: 'ping' })); } catch (e) {} }, 5000);
          if (!document.fullscreenElement) sendEv({ k: 'fs_exit', why: document.documentElement.requestFullscreen ? '' : 'refused' });
        } else if (msg.t === 'lock') showLock(msg);
        else if (msg.t === 'unlocked') hideLock();
        else if (msg.t === 'bye') {
          S.wsOpen = false; S.stopRetry = true;
          leaveRoom(msg.why === 'replaced' ? 'This room was opened in another tab or by another practice page: only one page is connected at a time.' : msg.why === 'exam' ? 'An exam has started: practice is closed.' : 'The room closed this connection (' + msg.why + '). Enter again.');
        }
      };
      w.onclose = () => { if (S.ws !== w) return; S.wsOpen = false; S.connecting = false;
        if (S.entered && !S.stopRetry) { S.retry = Math.min(S.retry + 1, 5); stat('offline: reconnecting. Your answers stay here; do not reload.', true); setTimeout(connect, [0, 1000, 2000, 4000, 8000, 10000][S.retry]); } };
    }).catch(err => { S.connecting = false; stat('error: ' + err.message, true); if (err.status === 409) { S.stopRetry = true; leaveRoom(err.message); } else setTimeout(connect, 4000); });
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
    if (err.status === 409 && /closed|not open|no session/.test(err.message)) { leaveRoom(err.message); return; }
    if (err.status === 423 && err.data && err.data.gate && err.data.gate.why === 'socket') connect();
    if (err.data && err.data.retry_s) G.waitEnd = Date.now() + 1000 * err.data.retry_s;
    G.msg = { id: G.cur, ok: false, text: err.message }; draw();
  }
  function classRoom() {
    const by = id => S.view.missions.find(m => m.id === id) || {}, paid = {};
    const waits = () => { const w = by(G.cur).wait; G.waitEnd = w ? Date.now() + 1000 * w : 0; };
    Object.assign(G, { live: true, box: $('gMission'), pills: $('gPills'), moved: waits, prog: id => ({ done: by(id).done, hints: by(id).hints || 0, xp: paid[id] }),
      hint: id => { if (G.busy) return; G.busy = true; draw(); act('hint', { mission: id }).then(v => { G.busy = false; take(v); draw(); }).catch(trouble); },
      check: (m, a) => {
        G.busy = true; G.msg = null; draw();
        act('check', { mission: m.id, answer: a }).then(d => {
          G.busy = false; take(d.view); G.msg = { id: m.id, ok: d.ok, text: d.msg, marks: d.marks };
          if (d.ok) { if (d.award && d.award.xp) paid[m.id] = d.award.xp; toast('Mission ' + m.n + ' is done!' + (d.award && d.award.xp ? ' +' + d.award.xp + ' XP' : '')); }
          waits(); draw();
        }).catch(trouble);
      },
      again: () => { if (G.busy) return; G.busy = true; draw(); act('again').then(v => { G.busy = false; take(v); G.inputs = {}; Object.keys(paid).forEach(k => { delete paid[k]; }); go(M.LIST[0].id); }).catch(trouble); } });
    $('gLeave').onclick = () => leaveRoom('');
    $('lkBack').onclick = () => { goFull(); if (S.wsOpen) try { S.ws.send(JSON.stringify({ t: 'unlock' })); } catch (e) {} };
    document.addEventListener('fullscreenchange', () => { if (S.entered && !document.fullscreenElement) sendEv({ k: 'fs_exit' }); });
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
