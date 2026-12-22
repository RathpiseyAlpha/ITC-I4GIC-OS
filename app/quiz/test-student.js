(() => {
    'use strict';
    const {$, T, manage, root, esc, notice, fail, title, call, prompt, review, token} = TestRoom;
    if (manage || !token) return;
    let ws, connected = false, active = false, deadline = 0, lockedUntil = 0;
    let paper, answers = {}, revision, dirty = false, saving = false, submitting = false;
    let current = 0, retry, autosave, lobbyPoll, ended = false, generation = 0;

    let checking = false, lastTiming = 0, updateTimer;

    function applyTiming(d) {
        if (!active || !d.deadline || d.now < lastTiming) return;
        lastTiming = d.now;
        if (deadline && deadline !== d.deadline) {
            const delta = d.deadline - deadline;
            $('timing-update').textContent = (delta > 0 ? 'Extra time +' : 'Time reduced by ') + T.left(Math.abs(delta));
            clearTimeout(updateTimer);
            updateTimer = setTimeout(() => { $('timing-update').textContent = ''; }, 15000);
        }
        deadline = d.deadline;
        if (deadline > T.now()) root.classList.remove('hidden');
    }

    async function checkTime() {
        if (checking || !active || !deadline) return;
        checking = true;
        try {
            const d = await call('status');
            if (!active || d.now < lastTiming) return;
            if (d.state !== 'running') finish();
            else applyTiming(d);
        } catch {
            if (active && deadline <= T.now()) finish();
        } finally { checking = false; }
    }

    function send(message) {
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    }
    function disconnect() {
        generation++;
        clearTimeout(retry);
        connected = false;
        if (ws) {
            ws.onclose = ws.onmessage = null;
            ws.close();
            ws = null;
        }
    }
    function finish() {
        if (ended) return;
        ended = true;
        deadline = 0;
        active = false;
        clearTimeout(autosave);
        send({t:'e', k:'stop', cts:Date.now()});
        disconnect();
        root.replaceChildren();
        root.classList.remove('hidden');
        $('timing-update').textContent = '';
        $('clock').textContent = '';
        $('back').classList.remove('hidden');
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        lobby().catch(fail);
    }
    async function lobby() {
        clearTimeout(lobbyPoll);
        const d = await call('status'), s = d.session;
        if (active) return;
        title(s.title);
        const done = ['submitted','expired'].includes(d.state), open = T.state(s) === 'open';
        const running = d.state === 'running';
        const rules = '<p class="prose">Work alone without AI, notes or a simulator. You can revisit any question before submitting. ' +
            'The test runs in fullscreen. Leaving it hides the paper and may trigger a wait. Your timer keeps running.</p>' +
            '<p class="prose">Your latest saved answers count when time runs out. The room closes for everyone at ' +
            T.clock(s.closes_at,s.opens_at) + ' Phnom Penh time, even if you start late.</p>';
        root.innerHTML = '<div class="stack"><h2>' + s.marks.length + ' questions · ' + s.minutes + ' minutes · ' + s.total +
            ' marks</h2><p class="muted">' + T.when(s.opens_at) + ' – ' + T.clock(s.closes_at,s.opens_at) +
            ' · Phnom Penh</p>' + (d.paper ? '<h2 class="good">Your score · ' + d.score + ' / ' + s.total +
                '</h2><p class="prose">' + esc(d.feedback) + '</p><div>' + review(d) + '</div>' :
            done ? '<p class="prose">' + (d.state === 'submitted' ? 'Test submitted.' : 'Time is up. Your saved answers are final.') +
                ' Results will appear here when your instructor releases them.</p>' :
            open ? rules + '<p class="warn">One attempt · ' + (running ? 'Time left ' + T.left(d.deadline-T.now()) :
                'Available time ' + T.left(Math.min(s.minutes*60,s.closes_at-T.now()))) +
                '</p><div><button class="btn btn-fill" id="enter">' + (running ? 'Resume test' : 'Start test') + '</button></div>' :
            '<p class="prose">' + (T.state(s) === 'scheduled' ? 'The test will open at the scheduled time.' : 'This test has closed.') +
            '</p>') + '</div>';
        if ($('enter')) $('enter').onclick = enter;
        if (!d.paper && (open || done || T.state(s) === 'scheduled')) lobbyPoll = setTimeout(() => lobby().catch(fail), 10000);
    }

    async function enter() {
        notice('');
        try {
            await document.documentElement.requestFullscreen();
        } catch {
            notice('Allow fullscreen in a supported browser to begin.');
            return;
        }
        clearTimeout(lobbyPoll);
        active = true;
        ended = false;
        $('back').classList.add('hidden');
        connect();
    }
    function block(message, wait = 0) {
        if (!active) return;
        clearTimeout(autosave);
        autosave = null;
        lockedUntil = T.now() + wait;
        root.innerHTML = '<div class="stack"><h2>Paper paused</h2><p class="prose">' + esc(message) +
            (deadline ? ' Your timer continues.' : '') + '</p><div><button id="resume" class="btn btn-fill">Return to test</button></div></div>';
        $('resume').onclick = async () => {
            try {
                if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
                if (!connected) connect();
                else send({t:'unlock'});
            } catch { notice('Allow fullscreen to resume.'); }
        };
        tick();
    }
    async function connect() {
        disconnect();
        const turn = generation;
        root.textContent = 'Connecting to the quiz room…';
        try {
            const ticket = await call('ticket');
            if (!active || turn !== generation) return;
            const socket = ws = new WebSocket(ticket.url);
            socket.onopen = () => socket.send(JSON.stringify({t:'auth',ticket:ticket.ticket,cols:80,rows:24}));
            socket.onmessage = e => {
                if (typeof e.data !== 'string') return;
                const m = JSON.parse(e.data);
                if (m.t === 'hello') {
                    connected = true;
                    send({t:'e',k:'start',cts:Date.now()});
                    if (document.fullscreenElement) loadPaper();
                    else { send({t:'e',k:'fs_exit',cts:Date.now()}); block('Fullscreen is required.'); }
                }
                if (m.t === 'lock') block('The room is locked after leaving fullscreen or reloading.',m.left);
                if (m.t === 'unlocked') loadPaper();
                if (m.t === 'bye') {
                    disconnect();
                    block(m.why === 'replaced' ? 'Another room replaced this connection.' : 'The connection ended.');
                }
            };
            socket.onclose = () => {
                connected = false;
                block('Connection lost. Reconnect to save any pending changes.');
            };
        } catch (e) {
            if (e.status === 409) { finish(); fail(e); }
            else block(e.message);
        }
    }
    async function loadPaper() {
        const turn = generation;
        if (!active || !connected || !document.fullscreenElement) return;
        clearTimeout(retry);
        try {
            const d = await call('start');
            if (!active || !connected || turn !== generation || !document.fullscreenElement) return;
            if (d.gate) {
                if (d.gate.why === 'socket') retry = setTimeout(loadPaper, 800);
                else block(d.gate.message,d.gate.left);
                return;
            }
            paper = d.paper;
            applyTiming(d);
            if (!dirty) answers = d.answers;
            revision = d.revision;
            notice('');
            draw();
            if (dirty) save();
        } catch (e) {
            if (e.status === 409) finish();
            else block(e.message);
        }
    }
    function tick() {
        if (!active) return;
        if (deadline) {
            const remaining = deadline - T.now();
            // The instructor may have extended the test since the last poll.
            // Keep the current answer and socket until the server confirms expiry.
            if (remaining <= 0) {
                $('clock').textContent = 'Checking time…';
                root.querySelector('dialog[open]')?.close();
                root.classList.add('hidden');
                checkTime();
                return;
            }
            $('clock').textContent = T.left(remaining);
        }
        if ($('resume')) {
            const left = lockedUntil - T.now();
            $('resume').disabled = left > 0;
            $('resume').textContent = left > 0 ? 'Return in ' + T.left(left) : 'Return to test';
        }
    }
    document.addEventListener('fullscreenchange', () => {
        if (active && !document.fullscreenElement) {
            send({t:'e',k:'fs_exit',cts:Date.now()});
            block('Return to fullscreen to continue.');
        }
    });
    setInterval(tick, 250);
    setInterval(() => {
        if (!active) return;
        if (connected) send({t:'ping'});
        checkTime();
    }, 5000);

    function answered(i) {
        return paper[i].fields.filter((f,j) => answers[i+'.'+j]?.trim()).length;
    }
    function progress() {
        if (!$('saved')) return;
        $('saved').textContent = saving ? 'Saving…' : dirty ? 'Unsaved changes' : revision ? 'Saved' : 'Autosave on';
        root.querySelectorAll('[data-page]').forEach((btn,i) => {
            const count = answered(i), full = count === paper[i].fields.length;
            btn.querySelector('i').textContent = full ? '✓' : count ? '◐' : '○';
            btn.setAttribute('aria-label', 'Question ' + (i+1) + ', ' + count + ' of ' + paper[i].fields.length + ' answered');
        });
    }
    async function save(final = false) {
        clearTimeout(autosave);
        autosave = null;
        if (saving || !active || !connected || !document.fullscreenElement || !$('saved')) return;
        saving = true;
        dirty = false;
        progress();
        try {
            const d = await call(final ? 'submit' : 'save', {answers,revision});
            if (d.gate) {
                dirty = true;
                block(d.gate.message,d.gate.left);
                return;
            }
            revision = d.revision;
            applyTiming(d);
            notice('');
            if (final) finish();
        } catch (e) {
            dirty = true;
            if (e.status === 409) { finish(); fail(e); }
            else {
                notice('Changes are unsaved. ' + e.message + ' Retrying…');
                autosave = setTimeout(save,3000);
            }
        } finally {
            saving = false;
            submitting = false;
            if ($('sheet')) $('sheet').inert = false;
            progress();
            if (dirty && !autosave && $('saved') && !$('notice').textContent) autosave = setTimeout(save,150);
        }
    }

    function control(f,j) {
        const key = current+'.'+j, value = answers[key] || '';
        const before = '<label class="' + (f.written ? '' : 'field') + '">' + esc(f.label);
        const attrs = ' class="input" data-key="' + key + '"';
        if (f.written) return before + '<textarea maxlength="5000" spellcheck="false"' + attrs + '>' + esc(value) + '</textarea></label>';
        if (f.options) return before + '<select' + attrs + '><option value="">Choose…</option>' +
            f.options.map(o => '<option' + (o === value ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select></label>';
        return before + '<input maxlength="150" autocomplete="off"' + attrs + ' value="' + esc(value) + '"></label>';
    }
    function draw() {
        const q = paper[current];
        root.innerHTML = '<div class="sheet" id="sheet"><aside class="stack"><nav aria-label="Questions">' +
            paper.map((p,i) => '<button data-page="' + i + '" aria-current="' + (i === current) + '">Q' +
                (i+1) + ' <b>' + esc(p.title) + '</b><i></i></button>').join('') +
            '</nav><span class="muted" id="saved" role="status"></span></aside><div class="stack">' +
            prompt(q,current) + '<div class="responses">' + q.fields.map(control).join('') +
            '</div><footer class="row"><button class="btn btn-tool" id="prev" ' + (!current ? 'disabled' : '') +
            '>Previous</button>' + (current < paper.length-1 ? '<button class="btn btn-go" id="next">Next</button>' : '') +
            '<button class="btn btn-fill push" id="submit">Submit test</button></footer></div></div>';
        root.querySelectorAll('[data-key]').forEach(el => el.oninput = () => {
            answers[el.dataset.key] = el.value;
            dirty = true;
            progress();
            if (autosave) return;
            // Throttle instead of postponing every keystroke until a continuous answer ends.
            autosave = setTimeout(save, Math.min(350, Math.max(0, (deadline-T.now()-1)*1000)));
        });
        function go(i) {
            current = i;
            draw();
            window.scrollTo(0,0);
        }
        root.querySelectorAll('[data-page]').forEach((btn,i) => btn.onclick = () => go(i));
        $('prev').onclick = () => go(current-1);
        if ($('next')) $('next').onclick = () => go(current+1);
        // A native confirm() exits fullscreen in Chromium and triggers the gateway lock.
        $('submit').onclick = () => {
            const missing = paper.reduce((n,p,i) => n + p.fields.length - answered(i),0);
            const dialog = document.createElement('dialog');
            dialog.setAttribute('aria-labelledby','confirm-title');
            dialog.innerHTML = '<div class="stack"><h2 id="confirm-title">Submit the whole test?</h2>' +
                '<p class="prose">' + (missing ? missing + ' unanswered parts. ' : 'All parts answered. ') +
                'You cannot edit your answers after submission.</p><div class="row"><button class="btn btn-tool" id="cancel">Keep working</button>' +
                '<button id="confirm" class="btn btn-fill push">Submit now</button></div></div>';
            $('sheet').append(dialog);
            dialog.onclose = () => dialog.remove();
            $('cancel').onclick = () => dialog.close();
            $('confirm').onclick = () => { dialog.close(); submit(); };
            dialog.showModal();
        };
        async function submit() {
            if (submitting) return;
            submitting = true;
            $('sheet').inert = true;
            while (saving) await new Promise(resolve => setTimeout(resolve,50));
            if (active && $('saved')) await save(true);
            submitting = false;
        }
        progress();
        tick();
    }
    lobby().catch(fail);
})();
