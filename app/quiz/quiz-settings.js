/* Quiz room settings (quiz-settings.html?room=<topic>&session=<id>|new), laid out like a Moodle quiz's settings page:
   General (the session's name), Timing (open, close, half-XP window: on an old session this reopens it, and students
   carry on the same attempt), Review options (what students see) and Question behaviour (the rules, read only).
   GET and POST /api/admin/practice/quests/settings; the server checks the admin role and refuses times that cannot work. */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var q = new URLSearchParams(location.search);
    var LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
    if (LINK.api) API = LINK.api;
    var T = window.QuizTime;
    var ROOM = q.get('room') || '';
    var token = sessionStorage.getItem('authToken') || '';
    var data = null, which = q.get('session') || '';
    var REVIEW = [['attempt', 'Their answers', 'each answer they sent, drawn as the puzzle'],
        ['correct', 'Whether correct', 'right or wrong, and which values or cards were wrong'],
        ['marks', 'Stars and XP', 'the marks of each puzzle and of the attempt'],
        ['specific', 'The checker\'s reason', 'specific feedback: why a check was wrong'],
        ['general', 'The explanation', 'general feedback: the puzzle\'s hint text'],
        ['right', 'A right answer', 'one right answer, with the student\'s own values']];

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function apiq(first) { return LINK.api ? (first ? '?' : '&') + 'api=' + encodeURIComponent(API) : ''; }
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
    function toPortal() { location.replace('index.html?next=' + encodeURIComponent('quiz-settings.html' + location.search)); }
    function job(kind, text) {
        $('job').className = 'job ' + kind;
        $('job').textContent = text;
        if (kind === 'ok') setTimeout(function () { if ($('job').textContent === text) $('job').className = 'job hidden'; }, 6000);
    }
    function sessName(s) {
        return (s.n ? 'Session ' + s.n : 'Session (not opened yet)') + (s.name ? ' · ' + s.name : '') + ' · ' + T.when(s.opens_at) + ' · ' + s.state;
    }
    function periodText(p, k) {
        return (k ? 'Reopened ' : 'Opened ') + T.when(p.opens_at) + (p.closes_at > T.now() ? ' → closes ' : ' → closed ') + T.clock(p.closes_at, p.opens_at) +
            (p.late_until ? ' (half XP to ' + T.clock(p.late_until, p.closes_at) + ')' : '');
    }
    function chosen() { return which === 'new' ? null : data.sessions.filter(function (s) { return String(s.id) === String(which); })[0] || null; }

    // ── the form: one fieldset per part, as Moodle's settings page ──
    function field(label, inner, help) {
        return '<div class="qs-row"><label class="qs-label">' + label + '</label><div class="qs-field">' + inner + (help ? '<p class="hint">' + help + '</p>' : '') + '</div></div>';
    }
    function dateInput(name, ts, on, can) {
        return '<span class="qs-date"><input class="input" type="datetime-local" name="' + name + '" value="' + esc(T.toInput(ts)) + '" data-ts="' + esc(ts || '') + '"' + (on ? '' : ' disabled') + '>' +
            (can ? '<label class="qs-enable"><input type="checkbox" name="' + name + '-on"' + (on ? ' checked' : '') + '> Enable</label>' : '') + '</span>';
    }
    function draw() {
        var s = chosen(), isNew = which === 'new', st = data.schedule, t = T.now();
        var open = data.sessions.filter(function (x) { return x.current && (x.state === 'open' || x.state === 'scheduled' || x.state === 'reopens'); })[0];
        var running = s && s.current && (s.state === 'open' || s.state === 'scheduled' || s.state === 'reopens');
        // the times on show: the window this session has now or will have, else a suggestion (the next quarter hour, 45 minutes)
        var o, c, lu, on;
        if (running) { var w = s.state === 'open' ? s.periods[s.periods.length - 1] : s.next; o = w.opens_at; c = w.closes_at; lu = w.late_until; on = true; }
        else { o = Math.ceil(t / 900) * 900; c = o + 45 * 60; lu = null; on = isNew; }
        $('title').textContent = data.room.title + ' · ' + data.room.lecture + ' — settings';
        var pick = '<option value="new"' + (isNew ? ' selected' : '') + '>＋ A new session (a new attempt for everyone)</option>' +
            data.sessions.slice().reverse().map(function (x) { return '<option value="' + esc(x.id) + '"' + (s && x.id === s.id ? ' selected' : '') + '>' + esc(sessName(x)) + '</option>'; }).join('');
        var timingHelp = isNew ? 'A new session is a new attempt for every student: their earlier answers stay in the earlier attempt; their stars carry over.'
            : running ? (s.state === 'open' ? 'This session is open now. Change the closing time to make it longer or shorter.' : 'This session opens at this time.')
            : 'Tick <b>Enable</b> to reopen this session: students carry on the <b>same attempt</b>, with their answers so far, their stars and their history. Leave it off to change only the name.';
        var warn = open && !(s && open.id === s.id) ? '<p class="note-off">' + esc((open.n ? 'Session ' + open.n : 'The next session') + (open.name ? ' (' + open.name + ')' : '')) +
            (open.state === 'open' ? ' is open now: saving times here closes it now.' : ' is set to open later: saving times here cancels that opening.') + '</p>' : '';
        var hist = s ? '<ul class="qs-hist">' + (s.all_periods || s.periods).map(function (p, k) { return '<li>' + esc(periodText(p, k)) + (p.opens_at > t ? ' <span class="muted">(to come)</span>' : '') + '</li>'; }).join('') + '</ul>' : '';
        var rv = data.review || {};
        var box = function (w, k, label) {
            return '<td class="num" data-label="' + (w === 'open' ? 'While open' : 'After it closes') + '"><input type="checkbox" name="rv-' + w + '-' + k + '" aria-label="' + esc(label + ', ' + (w === 'open' ? 'while the room is open' : 'after it closes')) + '"' + (rv[w] && rv[w][k] ? ' checked' : '') + '></td>';
        };
        var R = data.rules || {}, waits = (R.waits || []).map(function (x) { return x + ' s'; }).join(', ');
        $('form').innerHTML =
            '<div class="qs-top"><label class="qs-pick">Session <select class="input" name="session">' + pick + '</select></label>' +
            '<button class="linkbtn" type="button" id="expand">Expand all</button></div>' +
            '<fieldset class="qs-set" open><legend><button type="button" class="qs-leg" aria-expanded="true">General</button></legend><div class="qs-body">' +
            field('Room', esc(data.room.title) + ' <span class="muted">· ' + esc(data.room.lecture) + ' · ' + data.room.levels.length + ' levels, ' + (2 * data.room.levels.length) + ' puzzles</span>') +
            field('Session name', '<input class="input" type="text" name="name" maxlength="80" value="' + esc(s ? s.name : '') + '" placeholder="e.g. Group A, week 9">',
                'Shown in the list of sessions, in Results and in the reviews.') +
            '</div></fieldset>' +
            '<fieldset class="qs-set" open><legend><button type="button" class="qs-leg" aria-expanded="true">Timing</button></legend><div class="qs-body">' +
            (s ? field('So far', hist || '<span class="muted">—</span>') : '') + warn +
            field('Open the room', dateInput('opens', o, on, !isNew && !running)) +
            field('Close the room', dateInput('closes', c, on, false)) +
            field('Half XP until', dateInput('late', lu, on && !!lu, true), 'Optional: after closing, a solve still earns half its XP until this time.') +
            '<p class="hint">' + timingHelp + ' Times are Phnom Penh time.</p></div></fieldset>' +
            '<fieldset class="qs-set" open><legend><button type="button" class="qs-leg" aria-expanded="true">Review options</button></legend><div class="qs-body">' +
            '<p class="hint">What a student may see when reviewing an attempt, for every session of this room. You always see everything. A student keeps the same values ' +
            'when a session is reopened or a new one starts, so which parts were wrong, the explanation and a right answer show only for values the student has already solved.</p>' +
            '<div class="tbl-wrap"><table class="tbl tbl-stack revgrid"><thead><tr><th>Students may see</th><th class="num">While the room is open</th><th class="num">After it closes</th></tr></thead><tbody>' +
            REVIEW.map(function (it) { return '<tr><td class="wide"><b>' + esc(it[1]) + '</b><br><span class="muted">' + esc(it[2]) + '</span></td>' + box('open', it[0], it[1]) + box('closed', it[0], it[1]) + '</tr>'; }).join('') +
            '</tbody></table></div></div></fieldset>' +
            '<fieldset class="qs-set"><legend><button type="button" class="qs-leg" aria-expanded="false">Question behaviour</button></legend><div class="qs-body">' +
            '<ul class="rules">' +
            '<li><b>Interactive with multiple tries:</b> a student checks as often as they like; a wrong check shows the checker\'s reason and a short wait' + (waits ? ' (' + esc(waits) + ')' : '') + '.</li>' +
            '<li><b>Each attempt builds on the last:</b> a puzzle solved in an earlier session counts in the next one, with its stars.</li>' +
            '<li><b>XP:</b> ' + (R.xp ? 'Try ' + esc(R.xp[1] || R.xp['1']) + ', Solve ' + esc(R.xp[2] || R.xp['2']) + ' XP, the first time' : 'the first solve of each puzzle') +
            (R.hint_share ? '; with the hint × ' + esc(R.hint_share) : '') + (R.late_share ? '; in the half-XP window × ' + esc(R.late_share) : '') + '.</li>' +
            '<li>Full screen: leaving it starts a wait; you can end a wait on the quiz board (Live).</li></ul>' +
            '<p class="hint">These are the room\'s rules; they are the same for every session.</p></div></fieldset>' +
            '<p class="err hidden" role="alert" id="err"></p>' +
            '<div class="acts qs-acts"><button class="btn btn-fill" type="submit" data-then="board">Save and return to the board</button>' +
            '<button class="btn btn-go" type="submit" data-then="stay">Save and display</button>' +
            '<a class="btn btn-tool" href="quiz-board.html' + apiq(true) + '">Cancel</a></div>';
        wire();
    }

    function seconds(inp) {   // the exact time the field was drawn with while it is unchanged (the field shows minutes only)
        var ts = Number(inp.getAttribute('data-ts')) || 0;
        return ts && inp.value === T.toInput(ts) ? ts : T.fromInput(inp.value);
    }
    function fail(msg) { $('err').textContent = msg; $('err').classList.toggle('hidden', !msg); if (msg) $('err').scrollIntoView({ block: 'center' }); }
    function wire() {
        var f = $('form');
        f.session.onchange = function () { which = f.session.value; history.replaceState(null, '', 'quiz-settings.html?room=' + encodeURIComponent(ROOM) + '&session=' + encodeURIComponent(which) + apiq()); draw(); };
        $('expand').onclick = function () { f.querySelectorAll('fieldset.qs-set').forEach(function (fs) { fs.setAttribute('open', ''); fs.querySelector('.qs-leg').setAttribute('aria-expanded', 'true'); }); };
        f.querySelectorAll('.qs-leg').forEach(function (b) {
            b.onclick = function () { var fs = b.closest('fieldset'), on = !fs.hasAttribute('open'); fs.toggleAttribute('open', on); b.setAttribute('aria-expanded', String(on)); };
        });
        var link = function (box, names) {   // "Enable": the date fields it governs
            if (!box) return;
            box.onchange = function () { names.forEach(function (n) { f.elements[n].disabled = !box.checked; }); if (box.name === 'opens-on' && f.elements['late-on']) f.elements['late-on'].disabled = !box.checked; };
        };
        link(f.elements['opens-on'], ['opens', 'closes']);
        link(f.elements['late-on'], ['late']);
        if (f.elements['opens-on'] && !f.elements['opens-on'].checked && f.elements['late-on']) f.elements['late-on'].disabled = true;
        f.addEventListener('input', function () { fail(''); });
        f.onsubmit = function (e) {
            e.preventDefault();
            var then = (e.submitter && e.submitter.getAttribute('data-then')) || 'stay';
            var body = { topic: ROOM, session: which === 'new' ? 'new' : Number(which), name: f.elements.name.value, review: { open: {}, closed: {} }, timing: null };
            REVIEW.forEach(function (it) { ['open', 'closed'].forEach(function (w) { body.review[w][it[0]] = !!f.elements['rv-' + w + '-' + it[0]].checked; }); });
            if (!f.elements.opens.disabled) {
                var o = seconds(f.elements.opens), c = seconds(f.elements.closes), lu = f.elements.late.disabled ? null : seconds(f.elements.late);
                if (o == null || c == null) { fail('Set both the opening and the closing time.'); return; }
                if (c <= o) { fail('The room must close after it opens.'); return; }
                if (lu != null && lu <= c) { fail('The half-XP window must end after the room closes.'); return; }
                body.timing = { opens_at: o, closes_at: c, late_until: lu };
                var s = chosen(), open = data.sessions.filter(function (x) { return x.current && x.state === 'open'; })[0];
                if (open && !(s && s.id === open.id) && !window.confirm('Session ' + open.n + (open.name ? ' (' + open.name + ')' : '') + ' is open now. Saving these times closes it for everyone. Save?')) return;
            }
            job('busy', 'saving…');
            api('/api/admin/practice/quests/settings', body).then(function (d) {
                if (then === 'board') { location.href = 'quiz-board.html' + apiq(true); return; }
                T.sync(d.now); data = d; which = String(d.saved != null ? d.saved : which);
                history.replaceState(null, '', 'quiz-settings.html?room=' + encodeURIComponent(ROOM) + '&session=' + encodeURIComponent(which) + apiq());
                draw(); job('ok', 'Saved.');
            }).catch(function (err) { $('job').className = 'job hidden'; fail(err.message); });
        };
    }

    function load() {
        if (!ROOM) { $('screen-body').innerHTML = '<p class="err">No quiz room given.</p>'; return; }
        if (!token) { toPortal(); return; }
        $('back').href = 'quiz-board.html' + apiq(true);
        api('/api/admin/practice/quests/settings?topic=' + encodeURIComponent(ROOM)).then(function (d) {
            T.sync(d.now);
            data = d;
            if (!which) {   // the session the room's window belongs to, else the latest
                var cur = d.sessions.filter(function (x) { return x.current; })[0] || d.sessions[d.sessions.length - 1];
                which = cur ? String(cur.id) : 'new';
            }
            if (which !== 'new' && !chosen()) which = 'new';
            $('screen').classList.add('hidden'); $('app').classList.remove('hidden');
            draw();
        }).catch(function (err) {
            if (err.status === 401) { sessionStorage.removeItem('authToken'); toPortal(); return; }
            $('screen-body').innerHTML = '<p class="prompt">quiz settings</p><p class="err">' + esc(err.status === 403 ? 'Only the instructor can change a quiz room\'s settings.' : err.message) + '</p>' +
                '<p class="acts"><a class="btn btn-tool" href="quiz-board.html">quiz board ▶</a></p>';
        });
    }
    load();
})();
