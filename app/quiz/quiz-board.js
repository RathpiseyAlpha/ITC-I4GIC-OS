/* Quiz board for the instructor: each lecture quiz room's session (when it opens and closes, and an optional half-XP
   window after closing), who is in the room now, every student's stars and each puzzle's numbers. Every route checks the
   admin role on the server: GET /api/admin/practice/quests, POST /api/admin/practice/quests/schedule,
   GET /api/admin/practice/quests/results (the Results section) and POST /api/admin/practice/quests/review-options.
   Answers are reviewed on quiz-review.html (an attempt, like a Moodle quiz review, or every response to one puzzle). */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var q = new URLSearchParams(location.search);
    if (q.get('api')) API = q.get('api').replace(/\/+$/, '');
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
            var a = document.activeElement, inForm = a && a.matches && a.matches('form.sched input, form.revopts input');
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
                    '<button class="linkbtn" type="button" data-view="' + esc(reviewUrl(x, { student: s.id })) + '">review ▸</button></td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">"Now on" is the puzzle the student has open. "End the wait" ends a full-screen wait at once (it is the same wait as in the practice room).</p>';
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
        if (!r.sessions.length) return '<p class="muted">This room has not been opened yet: each opening is one attempt.</p>';
        var pickS = '<label class="res-pick">Opening <select class="input" data-res-session>' + r.sessions.map(function (s) {
            return '<option value="' + esc(s.id) + '"' + (s.id === r.session ? ' selected' : '') + '>' + esc(s.n + ' · ' + T.when(s.opens_at) + ' · ' + s.state) + '</option>';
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
                rows + '</tbody></table></div>' : '<p class="muted">Nobody took part in this opening.</p>') +
            '<p class="hint">One attempt is one opening of the room. Puzzles: <span class="st-ok">green</span> correct, <span class="st-bad">red</span> incorrect, grey not answered; ' +
            'odd numbers are Try, even numbers Solve. Press a student to review the attempt, every check and answer.</p>';
    }
    function loadResults() {
        if (!data) return;
        data.quests.forEach(function (x) {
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

    // ── Review options: what a student may see when reviewing an attempt (Moodle's review options) ──
    var REVIEW = [['attempt', 'Their answers', 'each answer they sent, drawn as the puzzle'],
        ['correct', 'Whether correct', 'right or wrong, and which values or cards were wrong'],
        ['marks', 'Stars and XP', 'the marks of each puzzle and of the attempt'],
        ['specific', 'The checker\'s reason', 'specific feedback: why a check was wrong'],
        ['general', 'The explanation', 'general feedback: the puzzle\'s hint text'],
        ['right', 'A right answer', 'one right answer, with the student\'s own values']];
    function reviewHtml(x) {
        var o = x.review || {};
        var box = function (w, k, label) {
            return '<td class="num" data-label="' + (w === 'open' ? 'While open' : 'After it closes') + '"><input type="checkbox" name="' + w + '-' + k + '" aria-label="' + esc(label + ', ' + (w === 'open' ? 'while the room is open' : 'after it closes')) + '"' + (o[w] && o[w][k] ? ' checked' : '') + '></td>';
        };
        return '<form class="revopts" data-topic="' + esc(x.id) + '"><div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Students may see</th><th class="num">While the room is open</th><th class="num">After it closes</th></tr></thead><tbody>' +
            REVIEW.map(function (it) { return '<tr><td class="wide"><b>' + esc(it[1]) + '</b><br><span class="muted">' + esc(it[2]) + '</span></td>' + box('open', it[0], it[1]) + box('closed', it[0], it[1]) + '</tr>'; }).join('') +
            '</tbody></table></div><p class="err hidden" role="alert"></p><div class="acts"><button class="btn btn-fill" type="submit">Save the review options</button>' +
            '<button class="btn btn-tool" type="button" data-act="undo-review">Undo changes</button></div>' +
            '<p class="hint">Students review their attempts from the Quiz rooms page; you always see everything. A student keeps their values when the room opens again, ' +
            'so a right answer shown after it closes would still be right in the next opening. The half-XP window counts as open.</p></form>';
    }

    function key() {
        return data.quests.map(function (x) { var s = x.schedule; return [x.id, s.opens_at, s.closes_at, s.late_until, T.state(s), JSON.stringify(x.review)].join('|'); }).join();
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
                '<details data-sec="r"' + (shown[x.id + 'r'] === false ? '' : ' open') + '><summary>Results (attempts)</summary><div data-results style="margin-top:10px">' + resultsHtml(x) + '</div></details>' +
                '<details data-sec="s"' + (shown[x.id + 's'] === false ? '' : ' open') + '><summary>Students</summary><div data-students style="margin-top:10px">' + studentsHtml(x) + '</div></details>' +
                '<details data-sec="p"' + (shown[x.id + 'p'] ? ' open' : '') + '><summary>Puzzles</summary><div data-puzzles style="margin-top:10px">' + puzzlesHtml(x) + '</div></details>' +
                '<details data-sec="o"' + (shown[x.id + 'o'] ? ' open' : '') + '><summary>Review options (what students see)</summary><div style="margin-top:10px">' + reviewHtml(x) + '</div></details>' +
                '</section>';
        }).join('');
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
        document.querySelectorAll('form.revopts').forEach(function (f) {
            f.addEventListener('input', function () { editing = true; fail(f, ''); });
            f.querySelector('[data-act="undo-review"]').addEventListener('click', function () { editing = false; draw(); });
            f.addEventListener('submit', function (e) {
                e.preventDefault();
                var body = { topic: f.getAttribute('data-topic'), open: {}, closed: {} };
                REVIEW.forEach(function (it) { ['open', 'closed'].forEach(function (w) { body[w][it[0]] = !!f.elements[w + '-' + it[0]].checked; }); });
                job('busy', 'saving…');
                api('/api/admin/practice/quests/review-options', body).then(function () {
                    editing = false; drawnKey = ''; job('ok', 'Review options saved.'); return load();
                }).catch(function (err) { fail(f, err.message); job('error', 'error: ' + err.message); });
            });
        });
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
