/* Quiz review (quiz-review.html), like a Moodle quiz review. One attempt = one opening of a quiz room. Each puzzle is a
   question; each check the student sent is a step of its response history, and any step can be shown.
     ?room=<topic>[&session=<opening>]                      a student's own attempt (what the room's review options allow)
     ?room=<topic>&student=<id>[&session=]                  the instructor: one student's attempt, everything
     ?room=<topic>&puzzle=<exercise id>[&session=]          the instructor: every student's response to one puzzle
   The server decides what a student may see; this page only draws what it gets. */
(function () {
    'use strict';
    var API = ((typeof CONFIG !== 'undefined' && CONFIG.server && CONFIG.server.url) || '').replace(/\/+$/, '');
    var q = new URLSearchParams(location.search);
    var LINK = window.LinkOverride || { api: '', gw: '' };   // ?api= and ?gw= count only between local addresses
    if (LINK.api) API = LINK.api;
    var T = window.QuizTime, E = window.QuestEngine, QL = window.QuestLevels;
    var ROOM = q.get('room') || '', STUDENT = q.get('student') || '', PUZZLE = q.get('puzzle') || '', SESSION = q.get('session') || '';
    var TEACHER = !!(STUDENT || PUZZLE);
    var token = sessionStorage.getItem('authToken') || '';
    var data = null, pick = {}, REF = 0;   // REF: when the opening began (a time on that day is shown without the date)   // pick: question n -> the step on show (0 = the last)
    var STATE = { correct: 'Correct', incorrect: 'Incorrect', none: 'Not answered', carried: 'Solved in an earlier attempt',
        answered: 'Answered', 'answered earlier': 'Answered in an earlier attempt' };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function apiq() { return LINK.api ? '&api=' + encodeURIComponent(API) : ''; }
    function api(path) {
        var h = {};
        if (token) h.Authorization = 'Bearer ' + token;
        return fetch(API + path, { headers: h, mode: 'cors' }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (!r.ok) { var e = new Error(d.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
                return d;
            });
        });
    }
    function toPortal() { location.replace('index.html?next=' + encodeURIComponent('quiz-review.html' + location.search)); }
    function screen(html) { $('app').classList.add('hidden'); $('screen').classList.remove('hidden'); $('screen-body').innerHTML = html; }
    function selfUrl(o) {
        var p = new URLSearchParams();
        p.set('room', ROOM);
        Object.keys(o).forEach(function (k) { if (o[k] !== '' && o[k] != null) p.set(k, o[k]); });
        if (LINK.api) p.set('api', API);
        return 'quiz-review.html?' + p.toString();
    }
    function stars(n, max) { return '<span class="rv-stars">' + '★'.repeat(n || 0) + '<span class="off">' + '★'.repeat(Math.max(0, (max || 3) - (n || 0))) + '</span></span>'; }
    function dur(s) {
        if (s == null) return '—';
        s = Math.round(s);
        var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
        return h ? h + ' h ' + m + ' min' : m ? m + ' min ' + (s % 60) + ' s' : s + ' s';
    }
    function stageName(sg) { return sg === 1 ? 'Try' : 'Solve'; }

    // ── a puzzle's words, with the student's own values (quest-levels.js writes them from the stage) ──
    function prompt(qn, values) {
        var local = QL.make(qn.level, 1)[qn.stage] || {}, pub = values || {};
        var st = Object.assign({}, local, pub);
        var text = QL.text ? QL.text(qn.level, qn.stage, st) : local.text;
        return '<p class="que-title">' + esc(pub.title || local.title || '') + '</p>' + (text ? '<p class="que-story">' + text + '</p>' : '') +
            (local.more ? '<p class="que-more muted">' + local.more + '</p>' : '');
    }

    // ── an answer as the student sent it (the server's written-out view), drawn like the puzzle ──
    function mark(r) { return r.right === true ? '<span class="st-ok" title="right">✓</span>' : r.right === false ? '<span class="st-bad" title="wrong">✗</span>' : ''; }
    function drawView(v, pub) {
        if (!v) return '<p class="muted">This answer could not be read.</p>';
        if (v.kind === 'predict') {
            return '<p class="pz-given">counter starts at <b>' + esc(v.start) + '</b> · ' + Object.keys(v.adds || {}).map(function (k) { return esc(k) + ' adds <b>' + esc(v.adds[k]) + '</b>'; }).join(' · ') + '</p>' +
                '<div class="pz-orders">' + v.rows.map(function (r, i) {
                    return '<div class="pz-order' + (r.right === false ? ' bad' : r.right === true ? ' ok' : '') + '"><span class="muted">Order ' + (i + 1) + '</span> ' +
                        r.order.split(' ').map(function (x) { return '<span class="ochip">' + esc(x) + '</span>'; }).join('<span class="muted">→</span>') +
                        ' <span class="muted">counter =</span> <b class="val">' + (r.value == null ? '?' : esc(r.value)) + '</b> ' + mark(r) + '</div>';
                }).join('') + '</div>';
        }
        if (v.kind === 'classify') {
            var cards = (pub && pub.cards) || [];
            var card = function (r) {
                var c = cards[r.card - 1], s = c && c.stage;
                var code = s ? '<div class="pz-iv">' + s.sems.map(function (x) { return esc(x.n) + ' = ' + esc(x.init); }).join(', ') + '</div><div class="pz-cardprocs">' +
                    s.procs.map(function (p) { return '<pre>' + esc(p.name) + ':\n' + p.lines.map(function (l) { return esc(E.lineText(l)) + ';'; }).join('\n') + '</pre>'; }).join('') + '</div>' : '';
                return '<div class="pz-card' + (r.right === false ? ' bad' : r.right === true ? ' ok' : '') + '"><h6>System ' + esc(r.card) + ' ' + mark(r) + '</h6>' + code + '</div>';
            };
            var bin = function (b, label) {
                var rows = v.rows.filter(function (r) { return r.bin === b; });
                return '<div class="pz-bin"><h5>' + label + '</h5>' + (rows.length ? rows.map(card).join('') : '<p class="muted">no card</p>') + '</div>';
            };
            var left = v.rows.filter(function (r) { return r.bin !== 'yes' && r.bin !== 'no'; });
            return '<div class="pz-bins">' + bin('yes', 'can deadlock') + bin('no', 'never deadlocks') + '</div>' +
                (left.length ? '<p class="muted">Not placed: ' + left.map(function (r) { return 'system ' + esc(r.card); }).join(', ') + '</p>' : '');
        }
        var init = Object.keys(v.init || {}).map(function (k) { return '<span class="pz-sem">' + esc(k) + ' = <b>' + (v.init[k] == null ? '?' : esc(v.init[k])) + '</b></span>'; }).join('');
        return (init ? '<div class="pz-inits">' + init + '</div>' : '') + '<div class="pz-procs">' + (v.procs || []).map(function (p, k) {
            return '<div class="pz-proc c' + (k % 4) + '"><div class="pz-name">' + esc(p.name) + (p.loop ? ' <span class="muted">loops</span>' : '') +
                (p.repeat > 1 ? ' <span class="muted">× ' + esc(p.repeat) + '</span>' : '') + '</div><ol>' + p.rows.map(function (r) {
                    if ('tile' in r) return '<li class="tl' + (r.tile ? ' placed' : ' given') + '"><span>' + esc(r.txt) + '</span></li>';
                    return '<li class="ln' + (r.moved ? ' moved' : '') + '">' + esc(r.txt) + (r.moved ? ' <span class="mv" title="moved">↕</span>' : '') + '</li>';
                }).join('') + '</ol></div>';
        }).join('') + '</div>';
    }
    var KEY = '<p class="rv-key muted"><span class="k-placed">tile</span> = placed by the student · <span class="k-given">tile</span> = given in the puzzle · ' +
        '<span class="k-moved">line ↕</span> = a line they moved</p>';

    // ── one question: info box, the puzzle and the answer of the step on show, feedback, response history ──
    function stepState(s, opts) {
        if (s.ok === undefined) return '<span class="muted">sent</span>' + (s.msg ? '<span class="muted">: the checker said</span> ' + esc(s.msg) : '');
        return s.ok ? '<span class="st-ok">Right</span>' : '<span class="st-bad">Wrong</span>' + (s.msg ? ': ' + esc(s.msg) : '');
    }
    function question(qn, opts) {
        var steps = qn.steps || [], k = pick[qn.n] || steps.length, s = steps[k - 1];
        var pub = s ? qn.values[String(s.attempt)] : qn.values[String(qn.now_values)];
        var st = qn.state || 'none';
        var cls = st === 'correct' || st === 'carried' ? 'ok' : st === 'incorrect' ? 'bad' : st.indexOf('answered') === 0 ? 'ans' : 'none';
        var tags = [];
        if (qn.hint) tags.push('💡 hint used');
        if (qn.late) tags.push('half XP');
        if (s && s.attempt > 1) tags.push('new values #' + s.attempt);
        var info = '<div class="que-info">' + (qn._head != null ? qn._head : '<h4>Question <b>' + qn.n + '</b></h4>') + '<div class="que-lv">L' + (qn.level + 1) + ' ' + esc(qn.level_title) + ' · ' + stageName(qn.stage) + '</div>' +
            '<div class="que-state">' + esc(STATE[st] || st) + (qn.carried_from ? ' <span class="muted">(attempt ' + esc(qn.carried_from) + ')</span>' : '') + '</div>' +
            (qn.stars != null ? '<div class="que-grade">' + stars(qn.stars, 3) + ' <span class="muted">' + qn.stars + ' of 3 stars</span></div>' : '') +
            (tags.length ? '<div class="que-tags muted">' + tags.join(' · ') + '</div>' : '') + (qn._extra != null ? qn._extra : data.teacher ? teacherLink(qn, data) : '') + '</div>';
        var body = '<div class="que-text">' + prompt(qn, pub) + '</div>';
        if (s && s.answer !== undefined) {
            body += '<div class="que-answer"><p class="label">' + (k === steps.length ? 'Last answer sent' : 'Answer sent at step ' + k) + ' · ' + esc(T.clock(s.ts, REF)) +
                (s.again ? ' · checked again' : '') + '</p>' + drawView(s.answer, pub) + '</div>';
        } else if (s) {
            body += '<p class="muted">Your instructor has not opened your answers for review yet.</p>';
        } else if (st === 'carried' || st === 'answered earlier') {
            body += '<p class="muted">Nothing sent in this attempt: it was solved in attempt ' + esc(qn.carried_from || '') + '.</p>';
        } else if (!qn.legacy) {
            body += '<p class="muted">Nothing sent in this attempt.</p>';
        }
        var fb = '';
        if (s && s.msg && s.ok !== true) fb += '<div class="fb-specific"><b>The checker said:</b> ' + esc(s.msg) + '</div>';
        if (qn.general) fb += '<div class="fb-general"><b>Explanation:</b> ' + esc(qn.general) + '</div>';
        if (qn.right) fb += '<div class="fb-right"><b>A right answer</b>' + (qn.right.kind === 'program' ? ' <span class="muted">(other answers can be right too)</span>' : '') +
            drawView(qn.right, qn.values[String(qn.now_values)]) + '</div>';
        if (fb) body += '<div class="que-outcome">' + fb + '</div>';
        body += history(qn, k, opts);
        return '<section class="que s-' + cls + '" id="q' + qn.n + '" data-q="' + qn.n + '">' + info + '<div class="que-body">' + body + '</div></section>';
    }
    function history(qn, k, opts) {
        var steps = qn.steps || [], L = qn.legacy, rows = '';
        if (L) {
            if (L.not_stored) {
                rows += '<tr class="legacy"><td data-label="Step">·</td><td data-label="Time">before ' + esc(data.answers_from ? T.clock(data.answers_from) : 'answers were stored') + '</td><td class="wide" data-label="Action">' + L.not_stored + ' wrong check(s): the answers were not stored then' +
                    (L.reasons && L.reasons.length ? '<ul class="rv-reasons">' + L.reasons.map(function (r) { return '<li><span class="st-bad">✗ ×' + esc(r[1]) + '</span> ' + esc(r[0]) + '</li>'; }).join('') + '</ul>' : '') +
                    '</td><td data-label="State"><span class="muted">—</span></td><td data-label="Stars"></td></tr>';
            }
            if (L.solved_ts) rows += '<tr class="legacy"><td data-label="Step">·</td><td data-label="Time">' + esc(T.clock(L.solved_ts, REF)) + '</td><td class="wide" data-label="Action">Solved (answer not stored)</td>' +
                '<td data-label="State"><span class="st-ok">Right</span></td><td data-label="Stars">' + (L.stars != null ? stars(L.stars, 3) : '') + '</td></tr>';
        }
        rows += steps.map(function (s, i) {
            var n = i + 1, on = n === k, can = s.answer !== undefined;
            var act = (s.again ? 'Checked again' : 'Checked') + (s.attempt > 1 ? ' <span class="muted">· new values #' + s.attempt + '</span>' : '') +
                (s.hint ? ' <span class="muted">· hint</span>' : '') + (s.late ? ' <span class="muted">· half XP</span>' : '');
            return '<tr class="' + (on ? 'on' : '') + '"><td data-label="Step">' + (can ? '<button class="linkbtn" type="button" data-step="' + n + '" aria-pressed="' + on + '" title="Show this answer">' + n + '</button>' : n) + '</td>' +
                '<td data-label="Time">' + esc(T.clock(s.ts, REF)) + '</td><td class="wide" data-label="Action">' + act + '</td>' +
                '<td class="wide" data-label="State">' + stepState(s, opts) + '</td><td data-label="Stars">' + (s.ok && s.stars != null ? stars(s.stars, 3) : '') + '</td></tr>';
        }).join('');
        if (!rows) return '';
        return '<details class="que-history" open><summary>Response history</summary><div class="tbl-wrap"><table class="tbl tbl-stack"><thead><tr><th>Step</th><th>Time</th><th>Action</th><th>State</th><th>Stars</th></tr></thead><tbody>' +
            rows + '</tbody></table></div>' + (steps.length > 1 ? '<p class="hint">Press a step number to see that answer.</p>' : '') + '</details>';
    }

    // ── the page: pickers, the summary, the navigation, the questions ──
    function attemptName(a) {
        return 'Attempt ' + a.n + (a.name ? ' · ' + a.name : '') + ' · opened ' + T.when(a.opens_at) + ((a.periods || []).length > 1 ? ' (reopened)' : '') + ' · ' + (a.state === 'finished' ? 'finished' : 'in progress');
    }
    function periodsText(a) {   // when the session was open: its first opening and every reopening
        var ps = a.periods && a.periods.length ? a.periods : [{ opens_at: a.opens_at, closes_at: a.closes_at }];
        return ps.map(function (p, k) { return (k ? 'reopened ' : '') + esc(T.when(p.opens_at)) + '–' + esc(T.clock(Math.min(p.closes_at || data.now, data.now), p.opens_at)); }).join('<br>') +
            (a.next ? '<br><span class="muted">reopens ' + esc(T.when(a.next.opens_at)) + '</span>' : '');
    }
    function summary(a, d) {
        var row = function (k, v) { return '<tr><th scope="row">' + k + '</th><td>' + v + '</td></tr>'; };
        var finished = a.state === 'finished';
        return '<table class="tbl rv-sum"><tbody>' +
            row('Student', esc(d.student.id) + ' · ' + esc(d.student.name)) +
            row('Session', (a.name ? esc(a.name) + '<br>' : '') + periodsText(a)) +
            row('Started on', a.started ? esc(T.when(a.started)) : '—') +
            row('State', finished ? 'Finished' : 'In progress') +
            row('Completed on', finished && a.closes_at ? esc(T.when(Math.min(a.closes_at, d.now))) + ' <span class="muted">(the room closed)</span>' : '—') +
            row('Time taken', a.started && a.last ? esc(dur(a.last - a.started)) + ' <span class="muted">(first to last check)</span>' : '—') +
            (a.stars != null ? row('Stars', '<b>' + a.stars + '</b> out of ' + a.max_stars) : '') +
            row('Puzzles cleared', '<b>' + a.cleared + '</b> out of ' + a.total + (a.total ? ' (' + Math.round(100 * a.cleared / a.total) + '%)' : '')) +
            (a.xp != null ? row('XP', '<b>' + a.xp + '</b>') : '') +
            '</tbody></table>';
    }
    function nav(qs) {
        return '<p class="label">Quiz navigation</p><div class="rv-navgrid">' + qs.map(function (qn) {
            var st = qn.state || 'none', c = st === 'correct' || st === 'carried' ? 'ok' : st === 'incorrect' ? 'bad' : st.indexOf('answered') === 0 ? 'ans' : 'none';
            return '<a class="qbox ' + c + '" href="#q' + qn.n + '" title="Question ' + qn.n + ': L' + (qn.level + 1) + ' ' + esc(qn.level_title) + ' · ' + stageName(qn.stage) + ' · ' + esc(STATE[st] || st) + '">' +
                qn.n + '<i>L' + (qn.level + 1) + ' ' + stageName(qn.stage)[0] + '</i></a>';
        }).join('') + '</div><p class="rv-navkey muted"><span class="qbox ok"></span> correct <span class="qbox bad"></span> incorrect <span class="qbox none"></span> not answered</p>';
    }
    function optionsNote(d) {
        if (d.teacher) return 'You see everything. Students see what you set under Review options on the quiz board.';
        var o = d.options || {}, list = [];
        if (o.attempt) list.push('your answers');
        if (o.correct) list.push('whether each was right');
        if (o.marks) list.push('your stars and XP');
        if (o.specific) list.push('the checker’s reasons');
        if (o.general) list.push('the explanations');
        if (o.right) list.push('a right answer');
        return 'Your instructor decides what this review shows ' + (d.when === 'open' ? 'while the room is open' : 'now the room is closed') + ': ' +
            (list.length ? list.join(', ') : 'only when you checked') + '.';
    }
    function teacherLink(qn, d) {
        var s = (qn.steps || [])[(pick[qn.n] || qn.steps.length) - 1];
        var url = d.room.page + '?room=' + encodeURIComponent(ROOM) + '&view=' + encodeURIComponent(d.student.id) + '&puzzle=' + encodeURIComponent(qn.id) +
            (s ? '&at=' + encodeURIComponent(s.ts) : '') + apiq();
        return '<button class="btn btn-tool" type="button" data-open="' + esc(url) + '" title="The room page as this student has it, read-only">their screen ↗</button>';
    }
    function drawAttempt(d) {
        data = d;
        REF = d.attempt ? d.attempt.opens_at : 0;
        $('screen').classList.add('hidden'); $('app').classList.remove('hidden');
        $('me').textContent = d.teacher ? 'instructor' : (d.student.id || 'student');
        $('title').textContent = d.room.title + (d.attempt ? ' · review of attempt ' + d.attempt.n : '') + (d.teacher ? ' · ' + d.student.id + ' ' + d.student.name : '');
        document.title = 'Review · ' + d.room.title + ' · OS@itc';
        $('note').textContent = optionsNote(d);
        var att = d.attempts || [];
        var pk = att.length > 1 || d.teacher ? '<label>Attempt <select class="input" id="pick-attempt">' + att.map(function (a) {
            return '<option value="' + esc(a.session) + '"' + (d.attempt && a.session === d.attempt.session ? ' selected' : '') + '>' + esc(attemptName(a)) + '</option>';
        }).join('') + '</select></label>' : '';
        if (d.teacher) pk = '<label>Student <select class="input" id="pick-student"><option value="' + esc(d.student.id) + '">' + esc(d.student.id + ' ' + d.student.name) + '</option></select></label>' + pk;
        $('pickers').innerHTML = pk;
        if (!d.attempt) {
            $('summary').innerHTML = '<p class="muted">' + (d.teacher ? 'This student has no attempt in this room yet.' : 'You have no attempt in this room yet: enter the room while it is open.') + '</p>';
            $('qnav').innerHTML = ''; $('questions').innerHTML = '';
            wirePickers(d);
            return;
        }
        $('summary').innerHTML = summary(d.attempt, d);
        $('qnav').innerHTML = nav(d.questions);
        $('questions').innerHTML = KEY + d.questions.map(function (qn) { return question(qn, d.options); }).join('');
        wirePickers(d);
        if (d.teacher) fillStudents(d);
    }
    function redrawQuestion(n) {
        var qn = data.questions.filter(function (x) { return x.n === n; })[0], el = document.getElementById('q' + n);
        if (!qn || !el) return;
        var tmp = document.createElement('div');
        tmp.innerHTML = question(qn, data.options);
        el.replaceWith(tmp.firstChild);
    }
    function wirePickers(d) {
        var pa = $('pick-attempt');
        if (pa) pa.onchange = function () { location.href = selfUrl({ student: STUDENT, session: pa.value }); };
    }
    function fillStudents(d) {   // the other students who took part in this opening, from the board's Results
        api('/api/admin/practice/quests/results?topic=' + encodeURIComponent(ROOM) + '&session=' + encodeURIComponent(d.attempt.session)).then(function (r) {
            var sel = $('pick-student');
            if (!sel) return;
            var rows = r.rows.slice();
            if (!rows.some(function (x) { return x.student === d.student.id; })) rows.unshift({ student: d.student.id, name: d.student.name });
            sel.innerHTML = rows.map(function (x) { return '<option value="' + esc(x.student) + '"' + (x.student === d.student.id ? ' selected' : '') + '>' + esc(x.student + ' ' + x.name) + '</option>'; }).join('');
            sel.onchange = function () { location.href = selfUrl({ student: sel.value, session: d.attempt.session }); };
        }).catch(function () { /* the select keeps this student only */ });
    }

    // ── responses: every student's answer to one puzzle (instructor) ──
    function drawResponses(d) {
        data = d;
        REF = (d.sessions.filter(function (s) { return s.id === d.session; })[0] || {}).opens_at || 0;
        $('screen').classList.add('hidden'); $('app').classList.remove('hidden');
        $('me').textContent = 'instructor';
        var m = PUZZLE.replace('quest-' + ROOM + '-', '').match(/^(.*)-(try|solve)$/), li = m ? d.room.levels.map(function (l) { return l.id; }).indexOf(m[1]) : -1;
        var name = li >= 0 ? 'L' + (li + 1) + ' ' + d.room.levels[li].title + ' · ' + (m[2] === 'try' ? 'Try' : 'Solve') : PUZZLE;
        $('title').textContent = d.room.title + ' · responses · ' + name;
        document.title = 'Responses · ' + name + ' · OS@itc';
        $('note').textContent = 'Each student\'s last answer to this puzzle in this opening, with their own values. Press a student to review their whole attempt.';
        $('pickers').innerHTML = d.sessions.length ? '<label>Opening <select class="input" id="pick-session">' + d.sessions.map(function (s) {
            return '<option value="' + esc(s.id) + '"' + (s.id === d.session ? ' selected' : '') + '>' + esc(s.n + ' · ' + T.when(s.opens_at) + ' · ' + s.state) + '</option>';
        }).join('') + '</select></label>' : '';
        var ps = $('pick-session');
        if (ps) ps.onchange = function () { location.href = selfUrl({ puzzle: PUZZLE, session: ps.value }); };
        var counts = { ok: 0, bad: 0, none: 0 };
        d.rows.forEach(function (r) { var s = r.question.state; counts[s === 'correct' || s === 'carried' ? 'ok' : s === 'incorrect' ? 'bad' : 'none']++; });
        $('summary').innerHTML = '<p class="rv-counts"><span class="st-ok">' + counts.ok + ' correct</span> · <span class="st-bad">' + counts.bad + ' incorrect</span> · <span class="muted">' + counts.none + ' not answered</span> · ' + d.rows.length + ' student(s) in this opening</p>';
        $('qnav').innerHTML = '';
        d.options = { attempt: true };
        d.questions = d.rows.map(function (r) {   // one block per student; n is the student, for the step buttons
            return Object.assign({}, r.question, { n: r.student, _head: '<h4 class="que-who"><b>' + esc(r.student) + '</b> <span class="muted">' + esc(r.name) + '</span></h4>',
                _extra: '<a class="btn btn-tool" href="' + esc(selfUrl({ student: r.student, session: d.session })) + '#q' + r.question.n + '">review attempt ▸</a>' });
        });
        $('questions').innerHTML = d.rows.length ? KEY + d.questions.map(function (qn) { return question(qn, d.options); }).join('')
            : '<p class="muted">Nobody sent an answer to this puzzle in this opening.</p>';
    }

    function load() {
        if (!ROOM) { screen('<p class="err">No quiz room given.</p><p><a class="btn btn-tool" href="quiz-rooms.html">quiz rooms ▶</a></p>'); return; }
        if (!token) { toPortal(); return; }
        $('back').href = (TEACHER ? 'quiz-board.html' : 'quiz-rooms.html') + (LINK.api ? '?api=' + encodeURIComponent(API) : '');
        $('back').textContent = TEACHER ? '← quiz board' : '← quiz rooms';
        var path = PUZZLE ? '/api/admin/practice/quests/responses?topic=' + encodeURIComponent(ROOM) + '&puzzle=' + encodeURIComponent(PUZZLE)
            : STUDENT ? '/api/admin/practice/quests/review?topic=' + encodeURIComponent(ROOM) + '&student=' + encodeURIComponent(STUDENT)
            : '/api/practice/quests/review?topic=' + encodeURIComponent(ROOM);
        if (SESSION) path += '&session=' + encodeURIComponent(SESSION);
        return api(path).then(function (d) {
            T.sync(d.now);
            if (PUZZLE) drawResponses(d); else drawAttempt(d);
            if (location.hash) { var el = document.querySelector(location.hash); if (el) el.scrollIntoView(); }
        }).catch(function (err) {
            if (err.status === 401) { sessionStorage.removeItem('authToken'); toPortal(); return; }
            screen('<p class="prompt">quiz review</p><p class="err">' + esc(err.status === 403 ? 'Only the instructor can open this review.' : err.message) + '</p>' +
                '<p class="acts"><a class="btn btn-tool" href="quiz-rooms.html">quiz rooms ▶</a><a class="btn btn-tool" href="index.html#browse">← menu</a></p>');
        });
    }

    document.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-step]');
        if (b) {
            var sec = b.closest('[data-q]'), n = sec && sec.getAttribute('data-q');
            if (!data || !data.questions) return;
            pick[n] = Number(b.getAttribute('data-step'));
            redrawQuestion(Number(n) || n);
            var again = document.querySelector('#q' + n + ' [data-step="' + pick[n] + '"]');
            if (again) again.focus();
            return;
        }
        var o = e.target.closest && e.target.closest('[data-open]');
        if (o) {   // not noopener: the new tab gets this tab's sign-in; a blocked pop-up opens it here instead
            if (!window.open(o.getAttribute('data-open'), '_blank')) location.href = o.getAttribute('data-open');
        }
    });
    $('reload').addEventListener('click', function () { load(); });
    load();
})();
