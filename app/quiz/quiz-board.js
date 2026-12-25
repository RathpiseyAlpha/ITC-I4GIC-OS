/* Quiz board for the instructor: each lecture quiz room's session (when it opens and closes, and an optional half-XP
   window after closing), who is in the room now, every student's stars and each puzzle's numbers. Every route checks the
   admin role on the server: GET /api/admin/practice/quests, POST /api/admin/practice/quests/schedule,
   GET /api/admin/practice/quests/results (the Results section). Each session is listed (Sessions); its times, its name
   and the review options are set on quiz-settings.html (like a Moodle quiz's settings), where an old session can be
   reopened: students then carry on the same attempt.
   Answers are reviewed on quiz-review.html (an attempt, like a Moodle quiz review, or every response to one puzzle). */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
    if (LINK.api) API = LINK.api;
    var PAGE = 'quiz-board.html';
    var T = window.QuizTime;
    var token = sessionStorage.getItem('authToken') || '';
    var data = null, editing = false, lastState = '', drawnKey = '';
    var results = {};    // per room: the Results section {session, json, rows, sessions, err}
    var LABEL = { open: 'OPEN', late: 'HALF XP', scheduled: 'SCHEDULED', closed: 'CLOSED', none: 'NO SESSION' };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function qs() { return LINK.api ? '?api=' + encodeURIComponent(API) : ''; }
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
            var suffix = qs().replace('?', '&');
            $('new-test').href = 'quiz-test.html?manage=new' + suffix;
            $('test-list').innerHTML = (d.tests || []).map(function (s) {
                var state = T.state(s);
                return '<article class="qr-card s-' + state + '"><div><span class="pill s-' + state + '">' +
                    (s.released ? 'Released' : LABEL[state]) + '</span></div><h3>' + esc(s.title) + '</h3><span>' +
                    esc(T.when(s.opens_at)) + ' – ' + esc(T.clock(s.closes_at, s.opens_at)) + '</span><span class="muted">' +
                    s.minutes + ' min · ' + s.total + ' marks</span><div class="acts"><a class="btn btn-tool" href="quiz-test.html?manage=' +
                    s.id + suffix + '">Monitor &amp; mark</a></div></article>';
            }).join('') || '<p class="muted">No tests scheduled.</p>';
            $('screen').classList.add('hidden');
            $('app').classList.remove('hidden');
            // the forms are drawn again only when a schedule changes (and nobody is typing in one: a focused field, not
            // a button just pressed); otherwise only the heads and the tables, so an open or closed section stays as it is
            var a = document.activeElement, inForm = a && a.matches && a.matches('form.quickopen input');
            if (!drawnKey || (key() !== drawnKey && !editing && !inForm)) draw(); else drawTables();
            loadResults();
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
    function settingsUrl(x, session) {
        return 'quiz-settings.html?room=' + encodeURIComponent(x.id) + (session !== '' && session != null ? '&session=' + encodeURIComponent(session) : '') + qs().replace('?', '&');
    }
    function sessLabel(s) { return 'session ' + (s.n || '?') + (s.name ? ' (' + s.name + ')' : ''); }
    function controlsHtml(x) {
        var st = T.state(x.schedule), ss = x.sessions || [];
        var last = ss.filter(function (s) { return s.n && s.current; })[0] || ss.filter(function (s) { return s.n; }).slice(-1)[0];   // the session that held the room
        var links = '<a class="btn btn-tool" href="' + esc(settingsUrl(x, '')) + '">Settings ⚙</a><a class="btn btn-tool" href="' + esc(settingsUrl(x, 'new')) + '">＋ New session…</a>';
        if (st === 'open' || st === 'late') return '<div class="acts"><button class="btn btn-tool" type="button" data-act="close">Close now</button>' + links + '</div>';
        if (st === 'scheduled') return '<div class="acts"><button class="btn btn-tool" type="button" data-act="close">Cancel this opening</button>' + links + '</div>';
        return '<form class="quickopen" novalidate>Open now for <input class="input small" type="number" name="minutes" min="1" max="1440" step="5" value="45" aria-label="Minutes"> minutes:' +
            '<button class="btn btn-go" type="button" data-act="open" data-session="new">as a new session ▶</button>' +
            (last ? '<button class="btn btn-go" type="button" data-act="open" data-session="' + esc(last.id) + '">continue ' + esc(sessLabel(last)) + ' ▶</button>' : '') + '</form>' +
            '<p class="err hidden" role="alert"></p><div class="acts">' + links + '</div>' +
            '<p class="hint">A new session is a new attempt for every student. Continuing a session (or reopening an older one from Sessions) keeps the same attempt.</p>';
    }
    // stars, attempts and reviews belong to quests; an escape room has its own board, a playground its table of missions
    function hasResults(x) { return x.kind !== 'escape' && x.kind !== 'playground'; }
    // ── Sessions: every opening of the room, newest first; each one is an attempt ──
    function sessionsHtml(x) {
        var ss = (x.sessions || []).slice().reverse();
        if (!ss.length) return '<p class="muted">No session yet. Open the room now, or plan one with <b>＋ New session…</b>.</p>';
        var STATE = { open: '<span class="st-ok">open</span>', reopens: '<span class="st-partial">reopens</span>', scheduled: '<span class="st-partial">scheduled</span>', closed: '<span class="muted">closed</span>' };
        return '<div class="tbl-wrap"><table class="tbl tbl-stack ses"><thead><tr><th>Session</th><th>Times</th><th>State</th><th class="num">Took part</th><th></th></tr></thead><tbody>' +
            ss.map(function (s) {
                var all = s.all_periods || s.periods || [];
                var times = '<ul class="ses-times">' + all.map(function (p, k) {
                    var later = p.opens_at > T.now();
                    return '<li' + (later ? ' class="muted"' : '') + '>' + (k ? (later ? 'reopens ' : 'reopened ') : later ? 'opens ' : '') + esc(T.when(p.opens_at)) + '–' + esc(T.clock(p.closes_at, p.opens_at)) +
                        (p.late_until ? ' <span class="muted">(half XP to ' + esc(T.clock(p.late_until, p.closes_at)) + ')</span>' : '') + '</li>';
                }).join('') + '</ul>';
                var reopen = s.state === 'closed' ? 'Reopen…' : 'Settings ⚙';
                return '<tr class="' + (s.current ? 'cur' : '') + '"><td class="wide"><b>' + (s.n ? 'Session ' + esc(s.n) : 'Next session') + '</b>' + (s.name ? ' · ' + esc(s.name) : '') +
                    (s.current ? ' <span class="muted">· holds the room</span>' : '') + '</td><td class="wide" data-label="Times">' + times + '</td>' +
                    '<td data-label="State">' + (STATE[s.state] || esc(s.state)) + '</td><td class="num" data-label="Took part">' + esc(s.students || 0) + '</td>' +
                    '<td class="wide acts-cell">' + (s.n && hasResults(x) ? '<button class="linkbtn" type="button" data-res-show="' + esc(s.id) + '">results ▸</button> ' : '') +
                    '<a class="btn btn-tool" href="' + esc(settingsUrl(x, s.id)) + '" title="' + (s.state === 'closed' ? 'Reopen this session: students carry on the same attempt' : 'Times, name and review options') + '">' + reopen + '</a></td></tr>';
            }).join('') + '</tbody></table></div>';
    }
    function reviewUrl(x, o) {
        return 'quiz-review.html?room=' + encodeURIComponent(x.id) + Object.keys(o).map(function (k) { return '&' + k + '=' + encodeURIComponent(o[k]); }).join('') + qs().replace('?', '&');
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
                return '<tr><td class="wide"><button class="linkbtn" type="button" data-view="' + esc(reviewUrl(x, { student: s.id })) + '" title="Review this student\'s latest attempt">' +
                    esc(s.id) + ' <span class="muted">review ▸</span></button><br><span class="muted">' + esc(s.name) + '</span></td><td data-label="Room">' +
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
        var play = (x.missions || []).filter(function (m) { return id === 'quest-' + x.id + '-' + m.id; })[0];
        if (play) return play.n + ' ' + play.title;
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
                    '<td class="wide acts-cell">' + (x.kind === 'playground' ? '' : '<button class="btn btn-tool" type="button" data-view="' + esc(viewUrl(x, s.id, s.at || (l && l.id) || '')) + '" title="Their puzzle and their last answer, read-only">their screen ↗</button> ' +
                    '<button class="linkbtn" type="button" data-view="' + esc(reviewUrl(x, { student: s.id })) + '">review ▸</button>') + '</td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">' + (x.kind === 'playground' ? '"Now on" is the mission the student checked or took a hint for last.' : '"Now on" is the puzzle the student has open.') + ' "End the wait" ends a full-screen wait at once (it is the same wait as in the practice room).</p>';
    }
    // ── Missions: a playground room's students against its missions; the last row counts the class ──
    function missionsHtml(x) {
        if (!x.students.length) return '<p class="muted">Nobody has played this room yet.</p>';
        var of = function (s, m) { return (s.missions || {})[m.id] || {}; };
        var notes = function (c) { return [c.hints ? c.hints + ' hint' + (c.hints > 1 ? 's' : '') : '', c.wrong ? c.wrong + ' wrong' : ''].filter(Boolean); };
        return '<div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Student</th>' + x.missions.map(function (m) { return '<th class="num" title="' + esc(m.title) + '">' + esc(m.n) + '</th>'; }).join('') +
            '<th class="num">Done</th></tr></thead><tbody>' + x.students.map(function (s) {
                return '<tr><td class="wide"><b>' + esc(s.id) + '</b><br><span class="muted">' + esc(s.name) + '</span></td>' + x.missions.map(function (m) {
                    var c = of(s, m), n = notes(c);
                    return '<td class="num" data-label="' + esc(m.n) + '" title="' + esc(m.title + ': ' + (c.done ? 'done' : 'not done') + (n.length ? ', ' + n.join(', ') : '')) + '">' + (c.done ? '<span class="st-ok">✓</span>' : n.length ? '<span class="st-partial">…</span>' : '<span class="muted">·</span>') +
                        n.map(function (t) { return '<br><small class="muted">' + t + '</small>'; }).join('') + '</td>';
                }).join('') + '<td class="num" data-label="Done">' + x.missions.filter(function (m) { return of(s, m).done; }).length + '<span class="muted">/' + x.missions.length + '</span></td></tr>';
            }).join('') + '<tr><td class="wide"><b>Class</b><br><span class="muted">students who finished it</span></td>' + x.missions.map(function (m) {
                return '<td class="num" data-label="' + esc(m.n) + '"><b>' + x.students.filter(function (s) { return of(s, m).done; }).length + '</b></td>'; }).join('') + '<td></td></tr></tbody></table></div>' +
            '<p class="hint">' + x.missions.map(function (m) { return esc(m.n + ' ' + m.title); }).join(', ') + '. A column with many hints is worth two minutes at the board.</p>';
    }
    function puzzlesHtml(x) {
        return '<div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Puzzle</th><th class="num">Started</th><th class="num">Solved</th><th class="num">Wrong checks (avg)</th><th class="num">Hints</th><th>Most common mistake</th></tr></thead><tbody>' +
            x.puzzles.map(function (p) {
                return '<tr><td class="wide"><button class="linkbtn" type="button" data-view="' + esc(reviewUrl(x, { puzzle: p.id })) + '" title="Every student\'s response to this puzzle">' +
                    esc(p.level) + ' · ' + esc(p.stage) + ' <span class="muted">responses ▸</span></button></td><td class="num" data-label="Started">' + esc(p.started) + '</td><td class="num" data-label="Solved">' + esc(p.solved) + '</td>' +
                    '<td class="num" data-label="Wrong">' + esc(p.wrong_avg == null ? '—' : p.wrong_avg) + '</td><td class="num" data-label="Hints">' + esc(p.hints) + '</td>' +
                    '<td class="wide" data-label="Most common mistake">' + (p.top_fail ? esc(p.top_fail) + ' <span class="muted">× ' + esc(p.top_fail_n) + '</span>' : '<span class="muted">—</span>') + '</td></tr>';
            }).join('') + '</tbody></table></div>';
    }

    // ── Results: like Moodle's grades report, one row per student who took part in an opening of the room ──
    var QSTATE = { correct: 'ok', carried: 'ok', incorrect: 'bad', none: 'none' };
    function resultsHtml(x) {
        var r = results[x.id];
        if (!r || (!r.rows && !r.err)) return '<p class="muted">Loading…</p>';
        if (r.err) return '<p class="err">' + esc(r.err) + '</p>';
        if (!r.sessions.length) return '<p class="muted">This room has not been opened yet: each session is one attempt.</p>';
        var pickS = '<label class="res-pick">Session <select class="input" data-res-session>' + r.sessions.map(function (s) {
            return '<option value="' + esc(s.id) + '"' + (s.id === r.session ? ' selected' : '') + '>' + esc(s.n + (s.name ? ' · ' + s.name : '') + ' · ' + T.when(s.opens_at) + ' · ' + s.state) + '</option>';
        }).join('') + '</select></label>';
        var names = [];
        x.levels.forEach(function (l, i) { names.push('L' + (i + 1) + ' Try', 'L' + (i + 1) + ' Solve'); });
        var rows = r.rows.map(function (s) {
            var dots = '<div class="res-dots">' + s.puzzles.map(function (p) {
                return '<span class="qbox ' + (QSTATE[p.state] || 'none') + '" title="' + esc(names[p.n - 1] + ': ' + p.state + (p.stars ? ', ' + p.stars + ' star(s)' : '')) + '">' + p.n + '</span>';
            }).join('') + '</div>';
            return '<tr><td class="wide"><button class="linkbtn" type="button" data-view="' + esc(reviewUrl(x, { student: s.student, session: r.session })) + '" title="Review this attempt">' +
                esc(s.student) + ' <span class="muted">review ▸</span></button><br><span class="muted">' + esc(s.name) + '</span></td>' +
                '<td data-label="Started">' + (s.started ? esc(T.clock(s.started, r.session)) : '—') + '</td>' +
                '<td data-label="Time taken">' + (s.started && s.last ? esc(Math.max(1, Math.round((s.last - s.started) / 60))) + ' min' : '—') + '</td>' +
                '<td class="num" data-label="Stars">' + esc(s.stars) + '<span class="muted">/' + esc(s.max_stars) + '</span></td>' +
                '<td class="num" data-label="Cleared">' + esc(s.cleared) + '<span class="muted">/' + esc(s.total) + '</span></td>' +
                '<td class="num" data-label="XP">' + esc(s.xp) + '</td><td class="wide" data-label="Puzzles">' + dots + '</td></tr>';
        }).join('');
        return '<div class="res-head">' + pickS + '<span class="muted">' + r.rows.length + ' of ' + esc(r.students) + ' students took part</span></div>' +
            (r.rows.length ? '<div class="tbl-wrap"><table class="tbl tbl-stack res"><thead><tr><th>Student</th><th>Started</th><th>Time taken</th><th class="num">Stars</th><th class="num">Cleared</th><th class="num">XP</th><th>Puzzles 1–' + names.length + '</th></tr></thead><tbody>' +
                rows + '</tbody></table></div>' : '<p class="muted">Nobody took part in this session yet.</p>') +
            '<p class="hint">One attempt is one session of the room (a session reopened stays one attempt). Puzzles: <span class="st-ok">green</span> correct, <span class="st-bad">red</span> incorrect, grey not answered; ' +
            'odd numbers are Try, even numbers Solve. Press a student to review the attempt, every check and answer.</p>';
    }
    function loadResults() {
        if (!data) return;
        data.quests.filter(hasResults).forEach(function (x) {
            var r = results[x.id] || (results[x.id] = { session: '', json: '' });
            api('/api/admin/practice/quests/results?topic=' + encodeURIComponent(x.id) + (r.session ? '&session=' + encodeURIComponent(r.session) : '')).then(function (d) {
                if (results[x.id] !== r) return;
                var j = JSON.stringify([d.rows, d.sessions, d.session]);
                if (j === r.json && !r.err) return;   // nothing new: the table stays as it is (no jump while reading)
                r.json = j; r.rows = d.rows; r.sessions = d.sessions; r.session = d.session; r.students = d.students; r.err = '';
                var el = document.querySelector('[data-room="' + x.id + '"] [data-results]');
                if (el) el.innerHTML = resultsHtml(x);
            }).catch(function (err) {
                r.err = err.message;
                var el = document.querySelector('[data-room="' + x.id + '"] [data-results]');
                if (el) el.innerHTML = resultsHtml(x);
            });
        });
    }
    document.addEventListener('change', function (e) {
        var sel = e.target.closest && e.target.closest('[data-res-session]');
        if (!sel) return;
        var id = sel.closest('[data-room]').getAttribute('data-room');
        results[id] = { session: Number(sel.value), json: '' };
        sel.closest('[data-results]').innerHTML = resultsHtml(data.quests.filter(function (x) { return x.id === id; })[0]);
        loadResults();
    });

    function key() {
        return data.quests.map(function (x) {
            var s = x.schedule, last = (x.sessions || []).filter(function (y) { return y.n; }).slice(-1)[0];
            return [x.id, s.opens_at, s.closes_at, s.late_until, T.state(s), last ? last.id + last.name : ''].join('|');
        }).join();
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
                // data-view, not a noopener link: the new tab must get this tab's sign-in (sessionStorage), or it asks for a login again
                '<button class="btn btn-tool" type="button" data-view="' + esc(x.page + '?room=' + x.id + qs().replace('?', '&')) + '">open the room page ↗</button>' +
                (x.kind === 'escape' ? ' <button class="btn btn-fill" type="button" data-view="' + esc('escape-board.html?room=' + x.id + qs().replace('?', '&')) + '">Escape board ↗</button>' : '') +
                (x.kind === 'playground' ? ' <button class="btn btn-fill" type="button" data-view="' + esc('mission-board.html?room=' + x.id + qs().replace('?', '&')) + '" title="For the projector: every student and the missions they have done">Mission board ↗</button>' : '') + '</div>' +
                '<div class="qr-top" data-head>' + headHtml(x) + '</div><div class="ctl" data-controls data-topic="' + esc(x.id) + '">' + controlsHtml(x) + '</div>' +
                '<details data-sec="n"' + (shown[x.id + 'n'] === false ? '' : ' open') + '><summary>Sessions</summary><div data-sessions style="margin-top:10px">' + sessionsHtml(x) + '</div></details>' +
                '<details data-sec="l"' + (shown[x.id + 'l'] === false ? '' : ' open') + '><summary>Live</summary><div data-live style="margin-top:10px">' + liveHtml(x) + '</div></details>' +
                (x.kind === 'escape' ? '<p class="hint">An escape room: teams, locks, hints and times are on its <b>Escape board</b> (the button above). Project it: it shows team names only.</p>' :
                x.kind === 'playground' ? '<details data-sec="m"' + (shown[x.id + 'm'] === false ? '' : ' open') + '><summary>Missions</summary><div data-missions style="margin-top:10px">' + missionsHtml(x) + '</div></details>' :
                '<details data-sec="r"' + (shown[x.id + 'r'] === false ? '' : ' open') + '><summary>Results (attempts)</summary><div data-results style="margin-top:10px">' + resultsHtml(x) + '</div></details>' +
                '<details data-sec="s"' + (shown[x.id + 's'] === false ? '' : ' open') + '><summary>Students</summary><div data-students style="margin-top:10px">' + studentsHtml(x) + '</div></details>' +
                '<details data-sec="p"' + (shown[x.id + 'p'] ? ' open' : '') + '><summary>Puzzles</summary><div data-puzzles style="margin-top:10px">' + puzzlesHtml(x) + '</div></details>') +
                '</section>';
        }).join('');
        lastState = data.quests.map(function (x) { return T.state(x.schedule); }).join();
        wire();
    }
    // only what changed is drawn again: a link or a button stays put under the pointer between refreshes
    function put(el, html) { if (el && el._html !== html) { el._html = html; el.innerHTML = html; } }
    // while a form is being changed, only the tables and the heads are drawn again
    function drawTables() {
        data.quests.forEach(function (x) {
            var sec = document.querySelector('[data-room="' + x.id + '"]');
            if (!sec) return;
            put(sec.querySelector('[data-head]'), headHtml(x));
            put(sec.querySelector('[data-sessions]'), sessionsHtml(x));
            put(sec.querySelector('[data-live]'), liveHtml(x));
            if (x.kind === 'playground') { put(sec.querySelector('[data-missions]'), missionsHtml(x)); return; }
            put(sec.querySelector('[data-students]'), studentsHtml(x));
            put(sec.querySelector('[data-puzzles]'), puzzlesHtml(x));
        });
    }

    document.addEventListener('click', function (e) {
        var v = e.target.closest && e.target.closest('[data-view]');
        if (v) {   // not noopener: the new tab gets this tab's sign-in; a blocked pop-up opens it here instead
            if (!window.open(v.getAttribute('data-view'), '_blank')) location.href = v.getAttribute('data-view');
            return;
        }
        var rsb = e.target.closest && e.target.closest('[data-res-show]');
        if (rsb) {
            var rid = rsb.closest('[data-room]').getAttribute('data-room'), box = rsb.closest('[data-room]').querySelector('[data-results]');
            results[rid] = { session: Number(rsb.getAttribute('data-res-show')), json: '' };
            box.closest('details').open = true;
            box.innerHTML = resultsHtml(data.quests.filter(function (x) { return x.id === rid; })[0]);
            box.scrollIntoView({ behavior: 'smooth', block: 'start' });
            loadResults();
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
    });

    function fail(f, msg) { var e = f.querySelector('.err'); if (!e) return; e.textContent = msg; e.classList.toggle('hidden', !msg); }
    function send(box, body, ok) {
        body.topic = box.getAttribute('data-topic');
        job('busy', 'saving…');
        return api('/api/admin/practice/quests/schedule', body).then(function () {
            editing = false; drawnKey = ''; job('ok', ok); return load();   // drawnKey '': the controls are drawn again
        }).catch(function (err) { fail(box, err.message); job('error', 'error: ' + err.message); });
    }
    function wire() {
        document.querySelectorAll('[data-controls]').forEach(function (box) {
            var topic = box.getAttribute('data-topic');
            // the room as the last refresh has it (not as it was when the controls were drawn): its state and who is in it
            var room = function () { return data.quests.filter(function (y) { return y.id === topic; })[0]; };
            box.addEventListener('input', function () { editing = true; fail(box, ''); });
            box.querySelectorAll('[data-act]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var x = room(), act = b.getAttribute('data-act'), live = x ? x.students.filter(function (s) { return s.connected; }).length : 0;
                    if (!x) return;
                    if (act === 'open') {
                        var m = Number(box.querySelector('[name="minutes"]').value) || 0, sid = b.getAttribute('data-session');
                        if (m < 1 || m > 1440) { fail(box, 'Open it for 1 minute to 24 hours.'); return; }
                        send(box, { now: 'open', minutes: m, session: sid === 'new' ? 'new' : Number(sid) },
                            (sid === 'new' ? 'A new session is open' : 'The session is open again') + ', for ' + m + ' minutes.');
                        return;
                    }
                    if (act === 'close') {
                        var st = T.state(x.schedule);
                        if (st !== 'scheduled' && live && !window.confirm('Close the room now? ' + live + ' student(s) are in it: they can finish nothing more for XP.')) return;
                        send(box, { now: 'close' }, st === 'scheduled' ? 'Opening cancelled.' : 'Room closed.');
                    }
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
