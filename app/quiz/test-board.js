(() => {
    'use strict';
    const {$, T, manage, id, root, esc, notice, fail, sum, title, link, call, review, token} = TestRoom;
    if (!manage || !token) return;
    let refresh, busy = false, view = 0;
    const input = (type, name, value, extra = '') =>
        '<input class="input" required type="' + type + '" id="' + name + '" value="' + esc(value) + '" ' + extra + '>';

    function timingFields(s, started = false) {
        return '<div class="setup"><label>Opens in Phnom Penh' +
            input('datetime-local','open',T.toInput(s.opens_at), started ? 'disabled' : '') +
            '</label><label>Closes in Phnom Penh' + input('datetime-local','closing-time',T.toInput(s.closes_at)) +
            '</label><label>Minutes per student' + input('number','minutes',s.minutes,'min="1" max="240"') +
            '</label></div>';
    }
    function readTiming(s = {}) {
        // Preserve server timestamps when the minute-resolution controls are unchanged.
        const time = (id, original) => original && $(id).value === T.toInput(original) ? original : T.fromInput($(id).value);
        return {minutes:Number($('minutes').value),opens_at:time('open',s.opens_at),closes_at:time('closing-time',s.closes_at)};
    }

    /* How many questions of each type, and the marks for each. An older server sends no pools: marks only. */
    function questionFields(t, each, counts) {
        return '<div class="row"><h2>Questions</h2><b class="push" id="total" role="status"></b></div><div class="setup">' +
            t.samples[0].map((q,i) => '<fieldset class="qset"><legend>' + esc(q.title) + '</legend>' +
                (t.pools ? '<label>Questions<select class="input" id="n' + i + '">' +
                    [0,1,2,3].filter(n => t.pools.every(p => p[i].length >= n)).map(n =>
                        '<option' + (n === counts[i] ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>' : '') +
                '<label>Marks each' + input('number','q'+i,each[i],'min="1" max="100"') + '</label></fieldset>').join('') + '</div>' +
            (t.pools ? '<p class="hint">Choose 0 to leave a type out. Extra questions of one type use different values.</p>' : '');
    }
    function readQuestions(t) {
        const types = t.samples[0].map((q,i) => i);
        const counts = t.pools && types.map(i => Number($('n'+i).value));
        // A type left out keeps a valid mark, even if its box was emptied first.
        const marks = types.map(i => Number($('q'+i).value) || (counts && !counts[i] ? t.samples[0][i].marks : 0));
        return counts ? {marks, counts} : {marks};
    }
    function paperOf(t, variant, {marks, counts}) {
        const pools = t.pools ? t.pools[variant-1] : t.samples[variant-1].map(q => [q]);
        return pools.flatMap((pool,i) => pool.slice(0, counts ? counts[i] : 1).map(q => ({...q,marks:marks[i]})));
    }
    function showQuestions(t, variant) {
        const chosen = readQuestions(t), paper = paperOf(t, variant, chosen);
        (chosen.counts || []).forEach((n,i) => { $('q'+i).disabled = !n; });
        $('total').textContent = paper.length ? paper.length + (paper.length === 1 ? ' question · ' : ' questions · ') +
            sum(paper.map(q => q.marks)) + ' marks' : 'Choose at least one question';
        $('preview-heading').textContent = 'Sample paper and marking guide · variant ' + variant;
        $('preview').innerHTML = review({paper});
        return paper.length;
    }

    async function setup() {
        title('Create test');
        const {templates} = await call('templates');
        if (!templates.length) {
            root.textContent = 'No private test banks installed. Install the question files with examctl first.';
            return;
        }
        root.innerHTML = '<form id="create" class="stack"><label>Question bank<select id="bank" class="input">' +
            templates.map(t => '<option>' + esc(t.title) + '</option>').join('') +
            '</select></label><div id="settings" class="stack"></div></form>';
        function draw() {
            const t = templates[$('bank').selectedIndex], start = Math.ceil((T.now()+60)/300)*300;
            $('settings').innerHTML = '<div class="setup"><label>Room title' + input('text','name', t.title, 'maxlength="80"') +
                '</label><label>Question variant<select class="input" id="form"><option value="mixed">Random per student</option>' +
                Array.from({length:t.forms}, (_,i) => '<option value="' + (i+1) + '">Everyone gets variant ' + (i+1) + '</option>').join('') +
                '</select></label></div>' + timingFields({opens_at:start, closes_at:start + (t.minutes+10)*60, minutes:t.minutes}) +
                '<p class="hint">One attempt per student. The room closing time cuts short any remaining time. Results stay private until you release them.</p>' +
                questionFields(t, t.samples[0].map(q => q.marks), t.samples[0].map(() => 1)) +
                '<div class="row"><button class="btn btn-fill" id="make">Schedule test</button><span id="window" class="warn"></span></div>' +
                '<h2 id="preview-heading"></h2><div id="preview"></div>';
            function update() {
                $('window').textContent = T.fromInput($('closing-time').value) - Math.max(T.now(),T.fromInput($('open').value)) <
                    Number($('minutes').value)*60 ? 'The available window is shorter than the test duration.' : '';
            }
            $('settings').oninput = e => {
                update();
                if (e.target.id === 'form' || /^[nq][0-9]+$/.test(e.target.id)) questions();
            };
            function questions() { $('make').disabled = !showQuestions(t, Number($('form').value) || 1); }
            questions();
            update();
            $('create').onsubmit = async e => {
                e.preventDefault();
                if (busy) return;
                busy = true;
                try {
                    const d = await call('create',{bank:t.id,title:$('name').value,form:Number($('form').value)||'mixed',
                        ...readTiming(),...readQuestions(t)});
                    location.replace(link(d.session.id));
                } catch (err) { fail(err); busy = false; }
            };
        }
        $('bank').onchange = draw;
        draw();
    }

    async function inspect(user) {
        const turn = ++view;
        const d = await call('review',{user});
        if (turn !== view) return;
        window.scrollTo(0,0);
        const editable = !d.session.released && d.state !== 'running';
        root.innerHTML = '<form id="grade" class="stack"><div class="row"><button class="btn btn-tool" type="button" id="list">← Results</button><h2>' +
            esc(d.student.name) + '</h2><span>' + esc(d.student.id) + ' · variant ' + d.form + ' · ' + d.state + '</span></div>' +
            '<div>' + review(d,editable) + '</div>' + (editable ?
                '<label>Feedback for this student<textarea class="input" maxlength="3000" id="feedback">' + esc(d.feedback) +
                '</textarea></label><div><button class="btn btn-fill">Save marks</button></div>' : '<p class="prose">' + esc(d.feedback) + '</p>') + '</form>';
        $('list').onclick = () => results();
        $('grade').onsubmit = async e => {
            e.preventDefault();
            if (!editable || busy) return;
            const scores = d.scores.slice();
            root.querySelectorAll('[data-mark]').forEach(el => { scores[el.dataset.mark] = Number(el.value); });
            busy = true;
            try {
                await call('mark', {user,scores,revision:d.revision,feedback:$('feedback').value});
                await results();
            } catch (err) { fail(err); } finally { busy = false; }
        };
    }

    function editSchedule(d, extend) {
        clearTimeout(refresh);
        ++view; // A roster poll already in flight must not overwrite these inputs.
        notice('');
        const s = d.session, started = d.rows.some(r => r.started), form = $('schedule');
        $('actions').classList.add('hidden');
        form.classList.remove('hidden');
        form.innerHTML = '<h2>' + (extend ? 'Extend time' : 'Edit schedule') + '</h2>' +
            (extend ? '<div class="row"><label>Extra minutes' +
                input('number','extra', Math.min(5,240-s.minutes), 'min="1" max="' + (240-s.minutes) + '"') +
                '</label>' + [5,10,15].filter(n => n+s.minutes <= 240).map(n =>
                    '<button class="btn btn-tool" type="button" data-add="' + n + '">+' + n + ' min</button>').join('') +
                '</div><p class="hint">Adds time to the room and each active or new attempt. Finished papers stay final.</p>' :
                timingFields(s, started) + '<p class="hint">' + (started ?
                    'The opening time is fixed because students have started. Duration runs from each student’s original start. ' : '') +
                    'Everyone stops at the room closing time, even if their timer has time left.</p>') +
            '<p id="impact" class="prose" role="status"></p><div class="row"><button class="btn btn-fill" id="save-time">' +
            (extend ? 'Apply extension' : 'Save schedule') + '</button><button id="discard" type="button" class="btn btn-tool">Cancel</button></div>';
        function values() {
            if (!extend) return readTiming(s);
            const add = Number($('extra').value);
            return {opens_at:s.opens_at, closes_at:s.closes_at+add*60, minutes:s.minutes+add};
        }
        function update() {
            const v = values(), impact = $('impact');
            const valid = form.checkValidity() && v.closes_at > Math.max(v.opens_at,T.now());
            $('save-time').disabled = !valid;
            impact.className = 'prose';
            if (!valid) {
                impact.textContent = extend ? 'Choose a positive extension within the 240-minute limit.' :
                    'Check the duration and choose a closing time after opening and in the future.';
                return;
            }
            const shortened = d.rows.filter(r => r.state === 'running' && r.deadline > T.now() &&
                Math.min(v.closes_at,r.started+v.minutes*60) < r.deadline);
            const ended = shortened.filter(r => r.started+v.minutes*60 <= T.now());
            const summary = v.minutes + ' min per student · closes ' + T.when(v.closes_at) + ' in Phnom Penh.';
            let warning = '';
            if (shortened.length) warning = 'Active attempts losing time · ' + shortened.length +
                (ended.length ? '. Ending immediately · ' + ended.length : '');
            else if (!extend && v.closes_at-Math.max(v.opens_at,T.now()) < v.minutes*60)
                warning = 'New attempts will have less than the full duration.';
            if (warning) impact.classList.add('warn');
            impact.textContent = summary + (warning ? ' ' + warning : '');
        }
        form.oninput = update;
        form.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => {
            $('extra').value = btn.dataset.add;
            update();
        });
        $('discard').onclick = () => results();
        form.onsubmit = async e => {
            e.preventDefault();
            if (busy) return;
            const v = values();
            if (started && (v.minutes < s.minutes || v.closes_at < s.closes_at) &&
                !confirm('This change may shorten active attempts or end them immediately. Save these times?')) return;
            busy = true;
            form.inert = true;
            const turn = ++view;
            try {
                const response = await call('schedule', {...v, version:d.version});
                if (turn !== view) return;
                show(response);
                notice(extend ? 'Time extended. Active timers will update automatically.' : 'Schedule saved.');
            } catch (err) { fail(err); }
            finally { busy = false; form.inert = false; }
        };
        update();
        $(extend ? 'extra' : started ? 'closing-time' : 'open').focus();
    }

    async function editQuestions(d) {
        clearTimeout(refresh);
        const turn = ++view, s = d.session, form = $('schedule');
        notice('');
        $('actions').classList.add('hidden');
        try {
            const t = (await call('templates')).templates.find(x => x.id === s.bank);
            if (turn !== view) return;
            if (!t?.pools) throw new Error('This question bank is not installed on the course server.');
            const variant = Number(s.form) || 1;
            form.classList.remove('hidden');
            form.innerHTML = questionFields(t, s.each || s.marks, s.counts || s.marks.map(() => 1)) +
                '<p class="hint">The duration stays at ' + s.minutes + ' minutes. Use Edit schedule to change it.</p>' +
                '<div class="row"><button class="btn btn-fill" id="save-questions">Save questions</button>' +
                '<button id="discard" type="button" class="btn btn-tool">Cancel</button></div><h2 id="preview-heading"></h2><div id="preview"></div>';
            const update = () => { $('save-questions').disabled = !showQuestions(t, variant); };
            form.oninput = update;
            update();
            $('discard').onclick = () => results();
            form.onsubmit = async e => {
                e.preventDefault();
                if (busy) return;
                busy = true;
                form.inert = true;
                try {
                    show(await call('questions', readQuestions(t)));
                    notice('Questions saved.');
                } catch (err) { fail(err); }
                finally { busy = false; form.inert = false; }
            };
        } catch (err) {
            await results();
            fail(err);
        }
    }

    function show(d) {
        const s = d.session, state = T.state(s);
        title(s.title);
        const started = d.rows.filter(r => r.started), done = started.filter(r => r.state !== 'running');
        const graded = done.filter(r => !r.scores.includes(null));
        const pending = done.length - graded.length;
        const mean = graded.length ? (sum(graded.map(r => sum(r.scores)))/graded.length).toFixed(1) : '—';
        const list = started.concat(d.rows.filter(r => !r.started));
        root.innerHTML = '<div class="stack"><div class="row"><span class="pill s-' + state + '">' + (s.released ? 'Released' : state) +
            '</span><span>' + T.when(s.opens_at) + ' – ' + T.clock(s.closes_at, s.opens_at) + ' · ' + s.minutes + ' min · ' + s.marks.length +
            (s.marks.length === 1 ? ' question · ' : ' questions · ') + s.total + ' marks</span>' + (s.released ? '' : state === 'closed' ?
                '<button class="btn btn-fill push" id="release" ' + (pending ? 'disabled' : '') + '>Release results</button>' :
                '<div class="row push" id="actions">' + (d.can_edit_questions ?
                    '<button id="edit-questions" class="btn btn-tool">Edit questions</button>' : '') + '<button id="edit-time" class="btn btn-tool">Edit schedule</button>' +
                (state === 'open' && s.minutes < 240 ? '<button id="extend" class="btn btn-go">Extend time</button>' : '') +
                '<button id="close" class="btn btn-tool">' + (state === 'scheduled' ? 'Cancel test' : 'Close now') + '</button></div>') +
            '</div><form class="stack hidden" id="schedule"></form><div class="row"><b>' + started.length + ' / ' + d.rows.length + ' started</b><span>' + done.length +
            ' finished</span><span class="warn">' + pending + ' to mark</span><span class="push">Graded mean ' + mean + ' / ' + s.total +
            '</span></div><div class="scroll"><table><thead><tr><th>Student</th><th>Status</th><th>Due</th><th>Parts answered</th><th>Marks</th><th>Paper</th></tr></thead><tbody>' +
            list.map((r,i) => '<tr><td>' + esc(r.name) + '<br><small class="muted">' + esc(r.id) + '</small></td><td>' +
                (r.state === 'unstarted' ? 'Not started' : r.state === 'expired' ? 'Time up' : r.state) + '</td><td>' +
                T.clock(r.deadline,s.opens_at) + '</td><td>' + (r.answered ?? '—') + '</td><td>' +
                (!r.scores || r.state === 'running' ? '—' : r.scores.includes(null) ? 'Needs marking' : sum(r.scores) + ' / ' + s.total) +
                '</td><td>' + (r.started ? '<button class="btn btn-tool" data-row="' + i + '">Review</button>' : '—') + '</td></tr>').join('') +
            '</tbody></table></div></div>';
        if ($('edit-time')) $('edit-time').onclick = () => editSchedule(d, false);
        if ($('edit-questions')) $('edit-questions').onclick = () => editQuestions(d);
        if ($('extend')) $('extend').onclick = () => editSchedule(d, true);
        root.querySelectorAll('[data-row]').forEach(btn => btn.onclick = () => {
            if (busy) return;
            if (!$('schedule').classList.contains('hidden') && !confirm('Discard the unsaved changes?')) return;
            clearTimeout(refresh);
            inspect(list[btn.dataset.row].user).catch(fail);
        });
        for (const action of ['close','release']) {
            if ($(action)) $(action).onclick = () => {
                const message = action === 'close' ? 'End this session now? All saved answers will become final.' :
                    'Release marks, answers, and explanations to students? Marking will close.';
                if (confirm(message)) results(action);
            };
        }
        if (state !== 'closed') refresh = setTimeout(() => results(), 10000);
    }
    async function results(action = 'results') {
        clearTimeout(refresh);
        notice('');
        const turn = ++view;
        try {
            const d = await call(action);
            if (turn !== view) return;
            if (d.session.cancelled) { location.replace($('back').href); return; }
            show(d);
        } catch (err) { fail(err); }
    }
    if (id === 'new') setup().catch(fail);
    else results();
})();
