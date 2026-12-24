/* Quiz rooms for students: every lecture quiz room, when it opens and closes, and your progress in it. A room itself is
   the topic's game page opened with ?room=<topic> (e.g. lectures/visualizations/semaphore-quest.html?room=semaphores).
   The instructor sets the times on quiz-board.html; the API is GET /api/practice/quests (server/practice/quests.py). */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
    if (LINK.api) API = LINK.api;
    var PAGE = 'quiz-rooms.html';
    var T = window.QuizTime;
    var token = sessionStorage.getItem('authToken') || '';
    var data = null, lastState = '';
    var ORDER = { open: 0, late: 1, scheduled: 2, none: 3, closed: 4 };
    var LABEL = { open: 'OPEN', late: 'HALF XP', scheduled: 'OPENS SOON', closed: 'CLOSED', none: 'NOT SCHEDULED' };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function api(path) {
        var h = { 'Content-Type': 'application/json' };
        if (token) h.Authorization = 'Bearer ' + token;
        return fetch(API + path, { headers: h, mode: 'cors' }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (!r.ok) { var e = new Error(d.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
                return d;
            });
        });
    }
    // One login for the whole site: the portal's, which comes back here afterwards (index.html?next=...).
    function toPortal() { location.replace('index.html?next=' + encodeURIComponent(PAGE + location.search)); }
    function screen(html) {
        $('home').classList.add('hidden');
        $('screen').classList.remove('hidden');
        $('screen-body').innerHTML = html;
    }

    function load() {
        if (!token) { toPortal(); return; }
        api('/api/practice/quests').then(function (d) {
            T.sync(d.now);
            data = d;
            draw();
        }).catch(function (err) {
            if (err.status === 401) { sessionStorage.removeItem('authToken'); toPortal(); return; }
            if (err.status === 403 && /roster/.test(err.message)) {
                screen('<p class="prompt">quiz rooms</p><p class="err">' + esc(err.message) + '</p>' +
                    '<p class="hint">The instructor sets the rooms on the quiz board.</p>' +
                    '<p class="acts"><a class="btn btn-fill" href="quiz-board.html">quiz board ▶</a><a class="btn btn-tool" href="index.html#browse">← menu</a></p>');
                return;
            }
            if (err.status === 403) { sessionStorage.removeItem('authToken'); toPortal(); return; }
            if (err.status === 404 && !data) {   // the course server has not been updated with the quiz rooms yet
                screen('<p class="prompt">quiz rooms</p><p>The quiz rooms are not open on the course server yet. Your instructor opens them in class.</p>' +
                    '<p class="muted"># this page looks again every 30 seconds.</p><p class="acts"><a class="btn btn-tool" href="practice.html">practice ▶</a><a class="btn btn-tool" href="index.html#browse">← menu</a></p>');
                return;
            }
            if (!data) screen('<p class="err">error: ' + esc(err.message) + '</p><p class="muted"># this page tries again in 30 seconds.</p>');
        });
    }

    function testCard(x) {
        var s = x.schedule, st = T.state(s), finished = ['submitted', 'expired'].includes(s.state);
        var label = s.score != null ? 'Review result' : finished ? 'View submission' : s.state === 'running' ? 'Resume test' : 'View test';
        var url = 'quiz-test.html?id=' + s.id + (LINK.api ? '&amp;api=' + encodeURIComponent(API) : '');
        var note = s.score != null ? 'Score ' + s.score + ' / ' + s.total : finished ? 'Submitted · awaiting results' :
            s.state === 'running' ? 'In progress · due ' + T.clock(s.deadline, s.opens_at) : 'One attempt · no hints';
        return '<article class="qr-card s-' + st + '"><div class="qr-top"><span class="pill s-' + st + '">Test · ' +
            LABEL[st] + '</span></div><h3>' + esc(s.title) + '</h3><span>' + s.marks.length + ' questions · ' + s.minutes +
            ' min · ' + s.total + ' marks</span><span class="muted">' + esc(T.when(s.opens_at)) + ' – ' +
            esc(T.clock(s.closes_at, s.opens_at)) + '</span><b>' + esc(note) + '</b><div class="acts"><a class="btn ' +
            (st === 'open' && !finished ? 'btn-fill' : 'btn-tool') + '" href="' + url + '">' + label + '</a></div></article>';
    }

    function card(x) {
        if (x.kind === 'test') return testCard(x);
        var sch = x.schedule, st = T.state(sch), t = T.now();
        var kind = KIND[x.kind === 'playground' && x.terminal === false ? 'onpage' : x.kind] || {};   // an older server sends no "terminal": then there is one
        var room = esc(x.page) + '?room=' + encodeURIComponent(x.id) + (LINK.api ? '&amp;api=' + encodeURIComponent(API) : '');
        var times = [];
        if (st !== 'none') {
            times.push('<li><span class="k">opens</span>' + esc(T.when(sch.opens_at)) + '</li>');
            times.push('<li><span class="k">closes</span>' + esc(T.clock(sch.closes_at, sch.opens_at)) + '</li>');
            if (sch.late_until) times.push('<li><span class="k">half XP to</span>' + esc(T.clock(sch.late_until, sch.closes_at)) + '</li>');
        }
        var count = st === 'scheduled' ? 'opens in <span class="left" data-left>' + esc(T.left(sch.opens_at - t)) + '</span>'
            : st === 'open' ? 'closes in <span class="left" data-left>' + esc(T.left(sch.closes_at - t)) + '</span>'
            : st === 'late' ? 'half XP for <span class="left" data-left>' + esc(T.left(sch.late_until - t)) + '</span>' : '';
        var blocked = x.closed_why && (st === 'open' || st === 'late') ? x.closed_why : '';   // practice is off, or an exam is running
        var go = (st === 'open' || st === 'late') && !blocked
            ? '<a class="btn btn-fill" href="' + room + '">Enter the room ▶</a>'
            : st === 'scheduled' ? '<button class="btn btn-go" type="button" disabled>Opens ' + esc(T.clock(sch.opens_at, t)) + '</button>' : '';
        var pct = x.total ? Math.round(100 * x.cleared / x.total) : 0;
        // your attempts (one per opening of the room), each with a review, like Moodle's "summary of your previous attempts"
        var atts = (x.attempts || []).slice().reverse();
        var review = function (a) {
            return 'quiz-review.html?room=' + encodeURIComponent(x.id) + '&amp;session=' + encodeURIComponent(a.session) + (LINK.api ? '&amp;api=' + encodeURIComponent(API) : '');
        };
        var attHtml = atts.length ? '<div class="qr-att"><p class="label">Your attempts</p><ul>' + atts.map(function (a) {
            return '<li><span><b>Attempt ' + esc(a.n) + '</b> · opened ' + esc(T.when(a.opens_at)) + ' · ' + (a.state === 'finished' ? 'finished' : 'in progress') +
                (a.stars != null ? ' · <span class="stars">★ ' + esc(a.stars) + ' / ' + esc(a.max_stars) + '</span>' : '') + '</span>' +
                '<a class="btn btn-tool" href="' + review(a) + '">Review ▸</a></li>';
        }).join('') + '</ul></div>' : '';
        return '<article class="qr-card s-' + st + '" aria-label="' + esc(x.title) + ', ' + esc(LABEL[st]) + '">' +
            '<div class="qr-top"><span class="pill s-' + st + '"><span class="dotlive" aria-hidden="true"></span>' + esc(LABEL[st]) + '</span>' +
            (count ? '<span class="muted">' + count + '</span>' : '') + '</div>' +
            '<div><h3>' + esc(x.title) + '</h3><span class="lect">Game · ' + esc(x.lecture) + ' · ' + esc(x.levels) + (kind.of || ' levels') + '</span></div>' +
            (times.length ? '<ul class="times">' + times.join('') + '</ul>' : '<p class="hint">No session yet: your instructor sets when it opens.</p>') +
            (blocked ? '<p class="note-off">' + esc(x.closed_why) + '</p>' : '') +
            '<div class="prog"><span>' + esc(x.cleared) + ' / ' + esc(x.total) + (kind.done || ' cleared') + '</span><span class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>' +
            (kind.of ? '' : '<span class="stars" title="stars">★ ' + esc(x.stars) + ' / ' + esc(x.max_stars) + '</span>') + '</div>' +
            attHtml +
            '<div class="acts">' + go + '<a class="btn btn-tool" href="' + esc(x.page) + '">' + (kind.page ? kind.page : st === 'open' || st === 'late' ? 'Watch the examples' : 'Watch and practise (no XP)') + '</a></div>' +
            '</article>';
    }

    // what a room of each kind is made of: a quest has levels and stars, an escape room locks, a playground missions
    var KIND = {
        escape: { of: ' locks · in pairs or alone', done: ' locks opened', page: 'How it works' },
        playground: { of: ' missions · your own terminal, no sudo', done: ' missions done', page: 'Practise in the browser (no XP)' },
        onpage: { of: ' missions · on the page, no terminal', done: ' missions done', page: 'Practise (no XP)' }
    };

    // open rooms first, then the half-XP ones, then the next to open; closed ones last
    function sorted() {
        return (data.tests || []).map(function (s) {
            return {id: 'test-' + s.id, kind: 'test', schedule: s};
        }).concat(data.quests).sort(function (a, b) {
            var sa = T.state(a.schedule), sb = T.state(b.schedule);
            if (sa !== sb) return ORDER[sa] - ORDER[sb];
            return (T.nextChange(a.schedule) || 9e12) - (T.nextChange(b.schedule) || 9e12);
        });
    }
    function states(rows) { return rows.map(function (x) { return x.id + ':' + T.state(x.schedule); }).join(); }

    function draw() {
        $('screen').classList.add('hidden');
        $('home').classList.remove('hidden');
        $('h-user').textContent = data.me.user || data.me.id || 'student';
        var rows = sorted();
        $('rooms').innerHTML = rows.length ? rows.map(card).join('') : '<p class="muted"># no quiz rooms on this server yet.</p>';
        lastState = states(rows);
    }

    // every second: the countdowns; when a room opens or closes, draw again (and ask the server)
    function onTick() {
        if (!data) return;
        var rows = sorted();
        if (states(rows) !== lastState) { draw(); load(); return; }
        var t = T.now(), cards = $('rooms').querySelectorAll('.qr-card');
        rows.forEach(function (x, i) {
            var el = cards[i] && cards[i].querySelector('[data-left]'), at = T.nextChange(x.schedule);
            if (el && at) el.textContent = T.left(at - t);
        });
    }

    load();
    setInterval(onTick, 1000);
    setInterval(function () { if (!document.hidden) load(); }, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
})();
