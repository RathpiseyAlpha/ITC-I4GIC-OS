/* Quiz board for the instructor: each lecture quiz room's session (when it opens and closes, and an optional half-XP
   window after closing), who is in the room now, every student's stars and each puzzle's numbers. Every route checks the
   admin role on the server: GET /api/admin/practice/quests, POST /api/admin/practice/quests/schedule. */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var q = new URLSearchParams(location.search);
    if (q.get('api')) API = q.get('api').replace(/\/+$/, '');
    var PAGE = 'quiz-board.html';
    var T = window.QuizTime;
    var token = sessionStorage.getItem('authToken') || '';
    var data = null, editing = false, lastState = '', drawnKey = '';
    var shownAns = {};   // per room: the answers on show {by: 'student' | 'puzzle', key, label, json}
    var LABEL = { open: 'OPEN', late: 'HALF XP', scheduled: 'SCHEDULED', closed: 'CLOSED', none: 'NO SESSION' };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function qs() { return q.get('api') ? '?api=' + encodeURIComponent(API) : ''; }
    function api(path, body) {
        var h = { 'Content-Type': 'application/json' };
        if (token) h.Authorization = 'Bearer ' + token;
        return fetch(API + path, { method: body ? 'POST' : 'GET', headers: h, mode: 'cors', body: body ? JSON.stringify(body) : undefined })
            .then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (!r.ok) { var e = new Error(d.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
                    return d;
                });
            });
    }
    function toPortal() { location.replace('index.html?next=' + encodeURIComponent(PAGE + location.search)); }
    function notInstructor(msg) {
        $('app').classList.add('hidden');
        $('screen').classList.remove('hidden');
        $('screen-body').innerHTML = '<p class="prompt">quiz board</p><p class="err">' + esc(msg) + '</p>' +
            '<p>Log in on the portal with the instructor account, then open this page again.</p>' +
            '<p class="acts"><a class="btn btn-tool" href="quiz-rooms.html">quiz rooms ▶</a><a class="btn btn-tool" href="index.html#browse">← menu</a></p>';
    }
    function job(kind, text) {
        $('job').className = 'job ' + kind;
        $('job').textContent = text;
        if (kind !== 'busy') setTimeout(function () { if ($('job').textContent === text) $('job').className = 'job hidden'; }, 6000);
    }

    function load() {
        if (!token) { toPortal(); return; }
        return api('/api/admin/practice/quests').then(function (d) {
            T.sync(d.now);
            data = d;
            $('screen').classList.add('hidden');
            $('app').classList.remove('hidden');
            // the forms are drawn again only when a schedule changes (and nobody is typing in one: a focused field, not
            // a button just pressed); otherwise only the heads and the tables, so an open or closed section stays as it is
            var a = document.activeElement, inForm = a && a.matches && a.matches('form.sched input');
            if (!drawnKey || (key() !== drawnKey && !editing && !inForm)) draw(); else drawTables();
            Object.keys(shownAns).forEach(function (id) { loadAnswers(id, shownAns[id]); });
        }).catch(function (err) {
            if (err.status === 401) { sessionStorage.removeItem('authToken'); toPortal(); }
            else if (err.status === 403) notInstructor('Only the instructor can open the quiz board.');
            else if (err.status === 404 && !data) { $('screen').classList.add('hidden'); $('app').classList.remove('hidden'); $('rooms').innerHTML = '<p class="note-off">The API on the course server does not have the quiz rooms yet. On the server: pull the repository, ' +
                'copy server/practice/private/quests/ there, run examctl install again and restart the API (itc-os-presence).</p>'; }
            else job('error', 'error: ' + err.message);
        });
    }

    // ── one room: its session form, the students and the puzzles ──
    function headHtml(x) {
        var sch = x.schedule, st = T.state(sch), at = T.nextChange(sch), live = x.students.filter(function (s) { return s.connected; }).length;
        var what = st === 'scheduled' ? 'opens in' : st === 'open' ? 'closes in' : st === 'late' ? 'half XP ends in' : '';
        return '<span class="pill s-' + st + '"><span class="dotlive" aria-hidden="true"></span>' + LABEL[st] + '</span>' +
            (what ? '<span class="muted">' + what + ' <span class="left" data-left>' + esc(T.left(at - T.now())) + '</span></span>' : '') +
            '<span class="muted">· ' + live + ' in the room now</span>';
    }
    function formHtml(x) {
        var sch = x.schedule, st = T.state(sch), t = T.now();
        // no session yet, or an old one: suggest the next quarter hour, for 45 minutes
        var o = sch.opens_at, c = sch.closes_at;
        if (st === 'none' || st === 'closed') { o = Math.ceil(t / 900) * 900; c = o + 45 * 60; }
        var lu = st === 'none' || st === 'closed' ? null : sch.late_until;
        var stop = st === 'open' || st === 'late' ? '<button class="btn btn-tool" type="button" data-act="close">Close now</button>'
            : st === 'scheduled' ? '<button class="btn btn-tool" type="button" data-act="close">Cancel the session</button>'
            : st === 'closed' ? '<button class="btn btn-tool" type="button" data-act="clear">Clear the old session</button>' : '';
        return '<form class="sched" data-topic="' + esc(x.id) + '" novalidate>' +
            '<div class="sched-row">' +
            '<label>Opens<input class="input" type="datetime-local" name="opens" value="' + esc(T.toInput(o)) + '" data-ts="' + esc(o || '') + '" required></label>' +
            '<label>Closes<input class="input" type="datetime-local" name="closes" value="' + esc(T.toInput(c)) + '" data-ts="' + esc(c || '') + '" required></label>' +
            '<label><span>Half XP until <span class="muted">(optional)</span></span><input class="input" type="datetime-local" name="late" value="' + esc(T.toInput(lu)) + '" data-ts="' + esc(lu || '') + '"></label>' +
            '</div>' +
            '<p class="err hidden" role="alert"></p>' +
            '<div class="acts"><button class="btn btn-fill" type="submit">' + (st === 'none' || st === 'closed' ? 'Schedule the session' : 'Save the times') + '</button>' +
            '<button class="btn btn-tool" type="button" data-act="undo">Undo changes</button>' + stop + '</div>' +
            '<div class="quick">Or open it now for <input class="input small" type="number" name="minutes" min="1" max="1440" step="5" value="45" aria-label="Minutes"> minutes' +
            '<button class="btn btn-go" type="button" data-act="open">Open now</button></div>' +
            (sch.set_by ? '<p class="hint">Last set by ' + esc(sch.set_by) + ', ' + esc(T.when(sch.set_at)) + '.</p>' : '') +
            '</form>';
    }
    function studentsHtml(x) {
        if (!x.students.length) return '<p class="muted">Nobody has played this room yet.</p>';
        var cell = function (s, l) {
            var a = s.stars['quest-' + x.id + '-' + l.id + '-try'] || 0, b = s.stars['quest-' + x.id + '-' + l.id + '-solve'] || 0;
            return '<td class="num" data-label="' + esc(l.label) + '" title="' + esc(l.title) + ': try ' + a + ' star(s), solve ' + b + ' star(s)">' +
                (a || b ? '<span style="color:var(--yellow)">' + a + '</span> / <span style="color:var(--yellow)">' + b + '</span>' : '<span class="muted">·</span>') + '</td>';
        };
        var total = function (s) { return Object.keys(s.stars).reduce(function (n, k) { return n + s.stars[k]; }, 0); };
        x.levels.forEach(function (l, i) { l.label = 'L' + (i + 1); });
        return '<div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Student</th><th>Room</th>' +
            x.levels.map(function (l, i) { return '<th class="num" title="' + esc(l.title) + '">L' + (i + 1) + '</th>'; }).join('') + '<th class="num">★</th></tr></thead><tbody>' +
            x.students.map(function (s) {
                return '<tr><td class="wide"><button class="linkbtn" type="button" data-ans="student" data-key="' + esc(s.id) + '" data-label="' + esc(s.id + ' ' + s.name) + '" title="Show this student\'s answers">' +
                    esc(s.id) + ' <span class="muted">answers ▸</span></button><br><span class="muted">' + esc(s.name) + '</span></td><td data-label="Room">' +
                    (s.connected ? (s.locked ? '<span class="st-bad">locked</span>' : '<span class="st-ok">in</span>') : '<span class="muted">away</span>') + '</td>' +
                    x.levels.map(function (l) { return cell(s, l); }).join('') + '<td class="num" data-label="★">' + total(s) + '</td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">Each level shows try / solve stars (0 to 3). ' +
            x.levels.map(function (l, i) { return 'L' + (i + 1) + ' ' + esc(l.title); }).join(', ') + '.</p>';
    }
    // ── Live: like the practice board's, one row per student seen in this room in the last hour ──
    function ago(ts) {
        if (!ts) return '';
        var s = Math.max(0, Math.round(T.now() - ts));
        return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : T.when(ts);
    }
    function puzzleName(x, id) {
        if (!id) return '';
        var m = id.replace('quest-' + x.id + '-', '').match(/^(.*)-(try|solve)$/);
        if (!m) return id;
        var li = x.levels.map(function (l) { return l.id; }).indexOf(m[1]);
        return li < 0 ? id : 'L' + (li + 1) + ' ' + x.levels[li].title + ' · ' + m[2];
    }
    function viewUrl(x, sid, puzzle, at) {
        return x.page + '?room=' + encodeURIComponent(x.id) + '&view=' + encodeURIComponent(sid) + (puzzle ? '&puzzle=' + encodeURIComponent(puzzle) : '') +
            (at ? '&at=' + encodeURIComponent(at) : '') + qs().replace('?', '&');
    }
    function liveHtml(x) {
        var rows = x.students.filter(function (s) { return s.recent || s.connected; }).sort(function (a, b) {
            return (b.locked - a.locked) || (b.connected - a.connected) || (a.id < b.id ? -1 : 1); });
        if (!rows.length) return '<p class="muted">Nobody has been in this room in the last hour.</p>';
        return '<div class="tbl-wrap"><table class="tbl tbl-stack live"><thead><tr><th>Student</th><th>Room</th><th>Now on</th><th>Last check</th><th>Wait</th><th></th></tr></thead><tbody>' +
            rows.map(function (s) {
                var room = s.connected ? (s.locked ? '<span class="st-bad">locked</span>' : '<span class="st-ok">in</span>')
                    : '<span class="muted">' + (s.last_seen ? 'left ' + esc(ago(s.last_seen)) : 'away') + '</span>';
                var on = s.at ? esc(puzzleName(x, s.at)) + (s.at_ts ? ' <span class="muted">' + esc(ago(s.at_ts)) + '</span>' : '') : '<span class="muted">·</span>';
                var l = s.last, last = l ? (l.ok ? '<span class="st-ok">✓ right</span> <span style="color:var(--yellow)">' + '★'.repeat(l.stars || 0) + '</span>'
                    : '<span class="st-bad">✗</span> ' + esc(l.msg)) + ' <span class="muted">' + esc(puzzleName(x, l.id)) + ', ' + esc(ago(l.ts)) + '</span>' : '<span class="muted">no check yet</span>';
                var wait = s.locked ? (s.lock_wait && s.lock_left > 0 ? '<span class="st-partial">waiting ' + esc(T.left(s.lock_left)) + '</span>' : '<span class="st-partial">locked</span>') +
                    ' <button class="btn btn-tool" type="button" data-unlock="' + esc(s.user) + '" data-who="' + esc(s.id) + '">end the wait</button>' : '<span class="muted">·</span>';
                return '<tr><td class="wide nw"><b>' + esc(s.id) + '</b><br><span class="muted">' + esc(s.name) + '</span></td><td class="nw" data-label="Room">' + room + '</td>' +
                    '<td data-label="Now on">' + on + '</td><td class="wide msg" data-label="Last check">' + last + '</td><td class="nw" data-label="Wait">' + wait + '</td>' +
                    '<td class="wide acts-cell"><button class="btn btn-tool" type="button" data-view="' + esc(viewUrl(x, s.id, s.at || (l && l.id) || '')) + '" title="Their puzzle and their last answer, read-only">their screen ↗</button> ' +
                    '<button class="linkbtn" type="button" data-ans="student" data-key="' + esc(s.id) + '" data-label="' + esc(s.id + ' ' + s.name) + '">answers ▸</button></td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">"Now on" is the puzzle the student has open. "End the wait" ends a full-screen wait at once (it is the same wait as in the practice room).</p>';
    }
    function puzzlesHtml(x) {
        return '<div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Puzzle</th><th class="num">Started</th><th class="num">Solved</th><th class="num">Wrong checks (avg)</th><th class="num">Hints</th><th>Most common mistake</th></tr></thead><tbody>' +
            x.puzzles.map(function (p) {
                return '<tr><td class="wide"><button class="linkbtn" type="button" data-ans="puzzle" data-key="' + esc(p.id) + '" data-label="' + esc(p.level + ' · ' + p.stage) + '" title="Show every student\'s answer to this puzzle">' +
                    esc(p.level) + ' · ' + esc(p.stage) + ' <span class="muted">answers ▸</span></button></td><td class="num" data-label="Started">' + esc(p.started) + '</td><td class="num" data-label="Solved">' + esc(p.solved) + '</td>' +
                    '<td class="num" data-label="Wrong">' + esc(p.wrong_avg == null ? '—' : p.wrong_avg) + '</td><td class="num" data-label="Hints">' + esc(p.hints) + '</td>' +
                    '<td class="wide" data-label="Most common mistake">' + (p.top_fail ? esc(p.top_fail) + ' <span class="muted">× ' + esc(p.top_fail_n) + '</span>' : '<span class="muted">—</span>') + '</td></tr>';
            }).join('') + '</tbody></table></div>';
    }

    function key() {
        return data.quests.map(function (x) { var s = x.schedule; return [x.id, s.opens_at, s.closes_at, s.late_until, T.state(s)].join('|'); }).join();
    }
    function draw() {
        var shown = {};   // which sections are open now, kept across the redraw
        document.querySelectorAll('[data-room] details').forEach(function (d) { shown[d.closest('[data-room]').getAttribute('data-room') + d.getAttribute('data-sec')] = d.open; });
        drawnKey = key();
        $('errors').classList.toggle('hidden', !data.errors.length);
        $('errors').textContent = data.errors.length ? 'Quiz files that did not load: ' + data.errors.join('; ') : '';
        if (!data.quests.length) {
            $('rooms').innerHTML = '<p class="muted">No quiz rooms on this server: copy server/practice/private/quests/*.py and run examctl install.</p>';
            return;
        }
        $('rooms').innerHTML = data.quests.map(function (x) {
            return '<section class="panel" data-room="' + esc(x.id) + '">' +
                '<div class="room-head"><h3>' + esc(x.title) + ' <span class="muted">· ' + esc(x.lecture) + '</span></h3>' +
                '<a class="btn btn-tool" href="' + esc(x.page) + '?room=' + esc(x.id) + qs().replace('?', '&') + '" target="_blank" rel="noopener">open the room page ↗</a></div>' +
                '<div class="qr-top" data-head>' + headHtml(x) + '</div>' + formHtml(x) +
                '<details data-sec="l"' + (shown[x.id + 'l'] === false ? '' : ' open') + '><summary>Live</summary><div data-live style="margin-top:10px">' + liveHtml(x) + '</div></details>' +
                '<details data-sec="s"' + (shown[x.id + 's'] === false ? '' : ' open') + '><summary>Students</summary><div data-students style="margin-top:10px">' + studentsHtml(x) + '</div></details>' +
                '<details data-sec="p"' + (shown[x.id + 'p'] ? ' open' : '') + '><summary>Puzzles</summary><div data-puzzles style="margin-top:10px">' + puzzlesHtml(x) + '</div></details>' +
                '<div class="answers hidden" data-answers aria-live="polite"></div></section>';
        }).join('');
        Object.keys(shownAns).forEach(drawAnswers);   // the panels on show, drawn again from what they hold
        lastState = data.quests.map(function (x) { return T.state(x.schedule); }).join();
        wire();
    }
    // while a form is being changed, only the tables and the heads are drawn again
    function drawTables() {
        data.quests.forEach(function (x) {
            var sec = document.querySelector('[data-room="' + x.id + '"]');
            if (!sec) return;
            sec.querySelector('[data-head]').innerHTML = headHtml(x);
            sec.querySelector('[data-live]').innerHTML = liveHtml(x);
            sec.querySelector('[data-students]').innerHTML = studentsHtml(x);
            sec.querySelector('[data-puzzles]').innerHTML = puzzlesHtml(x);
        });
    }

    // ── the answers students sent: one student's every check, or every student's latest check of one puzzle ──
    function ansBody(v) {
        if (!v) return '<p class="muted">This answer could not be read.</p>';
        var mark = function (r) { return r.right ? '<span class="st-ok">✓</span>' : '<span class="st-bad">✗</span>'; };
        if (v.kind === 'predict') return '<p class="muted">The counter starts at ' + esc(v.start) + '; ' + Object.keys(v.adds).map(function (k) { return esc(k) + ' adds ' + esc(v.adds[k]); }).join(', ') + '.</p>' +
            '<ul class="ans-list">' + v.rows.map(function (r) { return '<li>' + mark(r) + ' order <code>' + esc(r.order) + '</code> → <b>' + esc(r.value) + '</b></li>'; }).join('') + '</ul>';
        if (v.kind === 'classify') return '<ul class="ans-list">' + v.rows.map(function (r) {
            return '<li>' + mark(r) + ' System ' + esc(r.card) + ': ' + (r.bin === 'yes' ? 'can deadlock' : 'cannot deadlock') + '</li>'; }).join('') + '</ul>';
        var init = Object.keys(v.init || {}).map(function (k) { return '<code>' + esc(k) + ' = ' + (v.init[k] == null ? '?' : esc(v.init[k])) + '</code>'; }).join(' ');
        return (init ? '<p class="ans-init">Starting values: ' + init + '</p>' : '') + '<div class="ans-procs">' + v.procs.map(function (p) {
            return '<div class="ans-proc"><b>' + esc(p.name) + '</b>' + (p.loop ? ' <span class="muted">(loops)</span>' : '') + (p.repeat > 1 ? ' <span class="muted">× ' + esc(p.repeat) + '</span>' : '') +
                '<ol>' + p.rows.map(function (r) { return '<li class="' + (r.tile ? 'add' : '') + (r.moved ? ' moved' : '') + '">' + esc(r.txt) + '</li>'; }).join('') + '</ol></div>';
        }).join('') + '</div>';
    }
    function ansItem(a, by, n) {
        var who = by === 'puzzle' ? '<b>' + esc(a.student) + '</b> <span class="muted">' + esc(a.name) + '</span>' : '<b>L' + esc(a.level) + ' ' + esc(a.title) + ' · ' + esc(a.stage) + '</b>';
        var verdict = a.ok ? '<span class="st-ok">✓ right</span> <span style="color:var(--yellow)">' + '★'.repeat(a.stars || 0) + '</span>'
            : '<span class="st-bad">✗ wrong</span> <span class="muted">' + esc(a.msg) + '</span>';
        var tags = (a.attempt > 1 ? ' · new values #' + esc(a.attempt) : '') + (a.hint ? ' · 💡 hint used' : '') + (a.late ? ' · half XP' : '') + (n > 1 ? ' · ' + esc(n) + ' checks' : '');
        var x = data.quests.filter(function (q) { return a.id.indexOf('quest-' + q.id + '-') === 0; })[0];
        var link = x ? ' <button class="linkbtn" type="button" data-view="' + esc(viewUrl(x, a.student, a.id, a.ts)) + '">their screen ↗</button>' : '';
        return '<article class="ans-item' + (a.ok ? ' ok' : ' bad') + '"><div class="ans-head">' + who + ' <span class="muted">' + esc(T.when(a.ts)) + tags + '</span>' + link + '</div>' +
            '<div class="ans-verdict">' + verdict + '</div>' + ansBody(a.answer) + '</article>';
    }
    function earlierHtml(list, open) {   // runs.json's counts and reasons: every check, also those made before answers were stored
        if (!list || !list.length) return '';
        return '<details class="ans-earlier"' + (open ? ' open' : '') + '><summary>Wrong-answer reasons and counts, every check (' + list.length + ' puzzles)</summary>' +
            '<p class="muted">This counts every check on each puzzle, also the ones made before answers were stored, when only these reasons were kept.</p>' +
            list.map(function (e) {
                return '<div class="ans-item' + (e.best ? ' ok' : ' bad') + '"><div class="ans-head"><b>L' + esc(e.level) + ' ' + esc(e.title) + ' · ' + esc(e.stage) + '</b> <span class="muted">' +
                    e.fails.reduce(function (n, f) { return n + f[1]; }, 0) + ' wrong check(s)' + (e.hint ? ' · 💡 hint used' : '') + '</span> ' +
                    (e.best ? '<span class="st-ok">✓ solved</span> <span style="color:var(--yellow)">' + '★'.repeat(e.best) + '</span>' : '<span class="st-bad">not solved</span>') + '</div>' +
                    (e.fails.length ? '<ul class="ans-list">' + e.fails.map(function (f) { return '<li><span class="st-bad">✗ ×' + esc(f[1]) + '</span> ' + esc(f[0]) + '</li>'; }).join('') + '</ul>' : '') + '</div>';
            }).join('') + '</details>';
    }
    function drawAnswers(id) {
        var a = shownAns[id], box = document.querySelector('[data-room="' + id + '"] [data-answers]');
        if (!box) return;
        if (!a) { box.classList.add('hidden'); box.innerHTML = ''; return; }
        var list = a.list || [], count = {};
        if (a.by === 'puzzle') {   // each student's latest check, with how many they made
            list = list.filter(function (x) { count[x.student] = (count[x.student] || 0) + 1; return count[x.student] === 1; });
        }
        box.classList.remove('hidden');
        box.innerHTML = '<div class="ans-top"><h4>Answers: ' + esc(a.label) + '</h4><span class="muted">' +
            (a.by === 'puzzle' ? 'each student\'s latest check' : 'every check, newest first') + ' · updates by itself</span>' +
            '<button class="btn btn-tool" type="button" data-ans-close>Close ✕</button></div>' +
            '<p class="ans-key muted">In a program: <span class="k-add">green</span> = a tile the student placed, <span class="k-moved">blue</span> = a line they moved, white = the puzzle\'s own lines.</p>' +
            (a.err ? '<p class="err">' + esc(a.err) + '</p>' : a.list == null ? '<p class="muted">Loading…</p>' :
                list.length ? list.map(function (x) { return ansItem(x, a.by, count[x.student]); }).join('') :
                '<p class="muted">No answers stored yet. Answers are stored from the moment this board was updated; checks sent before that were not.</p>') +
            (a.by === 'student' && a.list ? earlierHtml(a.earlier, a.earlierOpen) : '');
    }
    function loadAnswers(id, a) {
        var q2 = '?topic=' + encodeURIComponent(id) + '&' + a.by + '=' + encodeURIComponent(a.key);
        return api('/api/admin/practice/quests/answers' + q2).then(function (d) {
            if (shownAns[id] !== a) return;
            var j = JSON.stringify([d.answers, d.earlier]);
            if (j === a.json) return;   // nothing new: leave the panel as it is (no jump while reading)
            a.json = j; a.list = d.answers; a.earlier = d.earlier || []; a.err = '';
            drawAnswers(id);
        }).catch(function (err) { if (shownAns[id] === a) { a.err = err.message; drawAnswers(id); } });
    }
    document.addEventListener('toggle', function (e) {   // keep "before answers were stored" open across redraws
        var d = e.target, sec = d.classList && d.classList.contains('ans-earlier') && d.closest('[data-room]');
        if (sec && shownAns[sec.getAttribute('data-room')]) shownAns[sec.getAttribute('data-room')].earlierOpen = d.open;
    }, true);
    document.addEventListener('click', function (e) {
        var v = e.target.closest && e.target.closest('[data-view]');
        if (v) {   // not noopener: the new tab gets this tab's sign-in; a blocked pop-up opens it here instead
            if (!window.open(v.getAttribute('data-view'), '_blank')) location.href = v.getAttribute('data-view');
            return;
        }
        var u = e.target.closest && e.target.closest('[data-unlock]');
        if (u) {
            u.disabled = true;
            api('/api/admin/practice/unlock', { user: u.getAttribute('data-unlock') })
                .then(function () { job('ok', 'The wait of ' + u.getAttribute('data-who') + ' ends within a few seconds.'); load(); })
                .catch(function (err) { u.disabled = false; job('error', 'error: ' + err.message); });
            return;
        }
        var b = e.target.closest && e.target.closest('[data-ans], [data-ans-close]');
        if (!b) return;
        var sec = b.closest('[data-room]'), id = sec && sec.getAttribute('data-room');
        if (!id) return;
        if (b.hasAttribute('data-ans-close')) { delete shownAns[id]; drawAnswers(id); return; }
        var a = { by: b.getAttribute('data-ans'), key: b.getAttribute('data-key'), label: b.getAttribute('data-label'), list: null, json: '' };
        shownAns[id] = a;
        drawAnswers(id);
        loadAnswers(id, a);
        var box = sec.querySelector('[data-answers]');
        if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    function fail(f, msg) { var e = f.querySelector('.err'); e.textContent = msg; e.classList.toggle('hidden', !msg); }
    function send(f, body, ok) {
        body.topic = f.getAttribute('data-topic');
        job('busy', 'saving…');
        return api('/api/admin/practice/quests/schedule', body).then(function () {
            editing = false; drawnKey = ''; job('ok', ok); return load();   // drawnKey '': the form is drawn again
        }).catch(function (err) { fail(f, err.message); job('error', 'error: ' + err.message); });
    }
    // a field's time in seconds: the exact time it was drawn with while it is unchanged (the field shows minutes only)
    function seconds(inp) {
        var ts = Number(inp.getAttribute('data-ts')) || 0;
        return ts && inp.value === T.toInput(ts) ? ts : T.fromInput(inp.value);
    }
    function wire() {
        document.querySelectorAll('form.sched').forEach(function (f) {
            var topic = f.getAttribute('data-topic');
            // the room as the last refresh has it (not as it was when the form was drawn): its state and who is in it
            var room = function () { return data.quests.filter(function (y) { return y.id === topic; })[0]; };
            f.addEventListener('input', function () { editing = true; fail(f, ''); });
            f.addEventListener('submit', function (e) {
                e.preventDefault();
                var o = seconds(f.opens), c = seconds(f.closes), lu = seconds(f.late);
                if (o == null || c == null) { fail(f, 'Set both the opening and the closing time.'); return; }
                if (c <= o) { fail(f, 'The room must close after it opens.'); return; }
                if (lu != null && lu <= c) { fail(f, 'The half-XP window must end after the room closes.'); return; }
                send(f, { opens_at: o, closes_at: c, late_until: lu }, 'Saved: opens ' + T.when(o) + ', closes ' + T.clock(c, o) + '.');
            });
            f.querySelectorAll('[data-act]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var x = room(), act = b.getAttribute('data-act'), live = x ? x.students.filter(function (s) { return s.connected; }).length : 0;
                    if (!x) return;
                    if (act === 'undo') { editing = false; draw(); return; }
                    if (act === 'open') {
                        var m = Number(f.minutes.value) || 0;
                        if (m < 1 || m > 1440) { fail(f, 'Open it for 1 minute to 24 hours.'); return; }
                        send(f, { now: 'open', minutes: m }, 'Open now, for ' + m + ' minutes.');
                        return;
                    }
                    if (act === 'close') {
                        var st = T.state(x.schedule);
                        if (st !== 'scheduled' && live && !window.confirm('Close the room now? ' + live + ' student(s) are in it: they can finish nothing more for XP.')) return;
                        send(f, { now: 'close' }, st === 'scheduled' ? 'Session cancelled.' : 'Room closed.');
                        return;
                    }
                    if (act === 'clear') send(f, { now: 'clear' }, 'Old session cleared.');
                });
            });
        });
    }

    // every second: the countdowns; when a room opens or closes, ask the server again
    function onTick() {
        if (!data) return;
        var s = data.quests.map(function (x) { return T.state(x.schedule); }).join();
        if (s !== lastState) { lastState = s; load(); return; }
        data.quests.forEach(function (x) {
            var el = document.querySelector('[data-room="' + x.id + '"] [data-left]'), at = T.nextChange(x.schedule);
            if (el && at) el.textContent = T.left(at - T.now());
        });
    }

    $('to-practice').href = 'practice-board.html' + qs();
    load();
    setInterval(onTick, 1000);
    setInterval(function () { if (!document.hidden) load(); }, 5000);
})();
