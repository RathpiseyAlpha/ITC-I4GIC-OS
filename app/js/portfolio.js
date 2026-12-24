/* Portfolio hosting: "my portfolio" on a student's Profile page and the Portfolios tab of the admin panel.
   app.js calls Portfolio.student(el, url, token) and Portfolio.admin(el, url, token). When the server has no hosting, the
   student sees nothing. The page never asks for the Cloudflare tunnel token: it stays in the student's .env file. */
(function () {
    'use strict';
    var NEEDS = { static: 'Web pages only', backend: 'Web pages and a backend', database: 'A backend and a database' };
    var STATES = {   // state -> [class, instructor's word, student's word]
        pending: ['wait', 'waiting for you', 'waiting for approval'], working: ['wait', 'working…', 'setting up…'],
        ready: ['on', 'running', 'approved'], paused: ['off', 'paused', 'paused'], refused: ['off', 'refused', 'refused'],
        failed: ['bad', 'setup failed', 'being checked'], ended: ['off', 'ended', 'ended']
    };
    var ORDER = ['pending', 'failed', 'working', 'ready', 'paused', 'refused', 'ended'];
    var timer = null;

    function esc(s) {
        return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function mb(n) { return n === null || n === undefined ? null : Math.round(n / 1048576); }
    function size(n) { var m = mb(n); return m === null ? '–' : m >= 1000 ? (m / 1024).toFixed(1) + ' GB' : m + ' MB'; }
    function day(ts) {
        return ts ? new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Phnom_Penh' }) : '';
    }
    function dayOf(iso) { return iso ? day(Date.parse(iso + 'T12:00:00+07:00') / 1000) : ''; }
    function today() { return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); }
    function link(host) { return '<a class="pf-link" href="https://' + esc(host) + '" target="_blank" rel="noopener noreferrer">' + esc(host) + '</a>'; }
    function chip(cls, text) { return '<span class="pf-chip ' + cls + '">' + esc(text) + '</span>'; }
    function meter(label, used, max, text) {
        var pct = used === null || used === undefined || !max ? 0 : Math.min(100, Math.round(used / max * 100));
        return '<div class="pf-meter' + (pct >= 85 ? ' high' : '') + '"><span class="pf-meter-k">' + label + '</span>' +
            '<span class="pf-bar" role="img" aria-label="' + label + ' ' + pct + '%"><i style="width:' + pct + '%"></i></span>' +
            '<span class="pf-meter-v">' + text + '</span></div>';
    }
    function meters(live) {
        return '<div class="pf-meters">' +
            meter('memory', live.memory, live.memory_max, live.memory === null ? '–' : mb(live.memory) + ' of ' + (mb(live.memory_max) || '–') + ' MB') +
            meter('disk', live.disk, live.disk_size, live.disk === null ? '–' : size(live.disk) + ' of ' + size(live.disk_size)) +
            meter('cpu', live.cpu, 100, live.cpu === null ? '–' : live.cpu + '%') + '</div>';
    }

    function call(url, token, path, body) {
        return fetch(url + path, {
            method: body ? 'POST' : 'GET', mode: 'cors',
            headers: body ? { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' } : { 'Authorization': 'Bearer ' + token },
            body: body ? JSON.stringify(body) : undefined
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (r.ok) return d;
                if ((r.status === 401 || r.status === 403) && window.verifyOrLogout) window.verifyOrLogout();
                var e = new Error(d.error || (r.status === 404 ? 'not installed' : 'HTTP ' + r.status));
                e.status = r.status;
                throw e;
            });
        });
    }

    // Draw only what changed, never under an open form, and stop when the page has moved on.
    function live(el, load, draw, wait, busy, quiet) {
        clearTimeout(timer);
        var last = '';
        function tick() {
            if (!document.body.contains(el)) return;
            load().then(function (d) {
                if (!document.body.contains(el)) return;
                var now = JSON.stringify(d);
                if (now !== last && !busy()) { last = now; draw(d); }
                clearTimeout(timer);
                timer = setTimeout(tick, wait(d));
            }).catch(function (e) {
                if (!document.body.contains(el)) return;
                if (e.status === 404) { el.innerHTML = ''; return; }
                // A server without these routes refuses the browser's advance check, so there is no status to read either.
                if (quiet && !last && !e.status) { timer = setTimeout(tick, 60000); return; }
                if (!last) el.innerHTML = '<p class="pf-note bad">Portfolio hosting could not be loaded: ' + esc(e.message) + '</p>';
                timer = setTimeout(tick, 15000);
            });
        }
        tick();
        return function () { last = ''; clearTimeout(timer); tick(); };
    }

    // ── Student ──────────────────────────────────────────────
    function checking(m) { return !!(m && m.state === 'ready' && m.live && m.live.containers && !m.online); }  // first look, a few seconds
    function steps(state, online) {
        var at = state === 'pending' ? 1 : state === 'working' || state === 'failed' ? 2 : online === 'online' ? 4 : 3;
        return '<ol class="pf-steps">' + ['Request sent', 'Approved', 'Docker ready', 'Site online'].map(function (t, i) {
            var done = i < at;
            return '<li class="' + (done ? 'done' : i === at ? 'now' : '') + '"><span class="pf-dot" aria-hidden="true">' + (done ? '✓' : i + 1) + '</span>' + t + '</li>';
        }).join('') + '</ol>';
    }

    function rules(f) {
        return '<ul class="pf-rules">' +
            '<li>Host only your own portfolio, on your own domain and your own Cloudflare account.</li>' +
            '<li>You get ' + esc(f.memory.replace('M', ' MB')) + ' of memory and ' + esc(f.disk_gb) + ' GB of disk.</li>' +
            '<li>Your site goes offline during OS exams and comes back afterwards.</li>' +
            '<li>Keep your site in Git, without the <code>.env</code> file. The server is not a backup.</li></ul>';
    }

    function form(f, old, again) {
        return '<form class="pf-form" novalidate>' +
            '<label class="pf-field"><span>Address of your site</span>' +
            '<input class="admin-input" name="host" autocomplete="off" spellcheck="false" placeholder="portfolio.yourdomain.com" value="' + esc(old ? old.host : '') + '">' +
            '<small>On a domain you own, added to your Cloudflare account.</small></label>' +
            '<fieldset class="pf-field"><legend>What your site needs</legend><div class="pf-radios">' + Object.keys(NEEDS).map(function (k) {
                return '<label><input type="radio" name="needs" value="' + k + '"' + (old && old.needs === k ? ' checked' : '') + '> ' + NEEDS[k] + '</label>';
            }).join('') + '</div></fieldset>' +
            '<div class="pf-field"><span>Rules</span>' + rules(f) + '<label class="pf-agree"><input type="checkbox" name="agree"> I have read the rules</label></div>' +
            '<p class="pf-error" role="alert"></p>' +
            '<div class="pf-row"><button type="submit" class="admin-btn pf-main">' + (again ? 'Send again' : old ? 'Save changes' : 'Send request') + '</button>' +
            (old && !again ? '<button type="button" class="admin-btn pf-quiet" data-do="cancel">Cancel</button>' : '') + '</div></form>';
    }

    function code(text) {
        var words = text.split(' ').map(function (w) { return '<span>' + esc(w) + '</span>'; }).join(' ');   // break lines only at spaces
        return '<div class="pf-code"><pre>' + words + '</pre><button type="button" class="pf-copy" data-copy="' + esc(text) + '">copy</button></div>';
    }

    function guide(m, user) {
        return '<ol class="pf-guide">' +
            '<li><b>Put your site on the server.</b> Sign in with SSH as <code>' + esc(user) + '</code>. Your project folder is ready: put your pages in <code>site/</code>.' + code('cd ~/portfolio') + '</li>' +
            '<li><b>Create your tunnel.</b> In your Cloudflare account, open Networking &gt; Tunnels &gt; Create Tunnel and copy only the token. Paste it after <code>TUNNEL_TOKEN=</code>. This website never asks for it.' + code('nano .env') + '</li>' +
            '<li><b>Start your site.</b>' + code('docker compose up -d --build') + '</li>' +
            '<li><b>Connect your address.</b> In the tunnel’s Routes tab, choose Add route &gt; Published application. Hostname: <code>' + esc(m.host) + '</code>. Service URL:' + code('http://web:80') + '</li></ol>';
    }

    function student(el, url, token) {
        var editing = false, refresh;
        el.className = 'pf';
        function draw(d) {
            if (!d.available) { el.innerHTML = ''; return; }
            var m = d.mine, f = d.facts, h = '<div class="admin-header pf-head">// my portfolio</div>';
            if (!m) {
                el.innerHTML = h + '<p class="pf-lead">Host your portfolio on the course server, in your own Docker. Send a request; your instructor approves it, then you deploy.</p>' + form(f);
                return;
            }
            var st = STATES[m.state], word = st[2], cls = st[0];
            if (m.state === 'ready') {
                if (f.exam) { cls = 'off'; word = 'offline during the exam'; }
                else if (m.online === 'online') { cls = 'on'; word = 'online'; }
                else if (!m.live || !m.live.containers) { cls = 'wait'; word = 'ready for you to deploy'; }
                else { cls = 'wait'; word = 'running, ' + (m.online || 'checking the address…'); }
            }
            h += '<div class="pf-title">' + (m.state === 'ready' ? link(m.host) : '<span class="pf-host">' + esc(m.host) + '</span>') + chip(cls, word) + '</div>';
            if (m.state === 'pending') {
                h += steps('pending') + '<p class="pf-lead">Sent on ' + day(m.at) + ' · ' + esc(NEEDS[m.needs]) + '. This page changes by itself when your instructor answers.</p>' +
                    '<div class="pf-row"><button type="button" class="admin-btn pf-quiet" data-do="edit">Change request</button><button type="button" class="admin-btn pf-quiet" data-do="withdraw">Withdraw</button></div>';
            } else if (m.state === 'working') {
                h += steps('working') + '<p class="pf-lead">The server is working on your hosting. This takes about ten seconds.</p>';
            } else if (m.state === 'failed') {
                h += steps('failed') + '<p class="pf-lead">Your request is approved, but the server could not finish the setup. Your instructor can see the reason. You do not need to do anything.</p>';
            } else if (m.state === 'refused') {
                h += '<p class="pf-note bad"><b>Your instructor’s answer:</b> ' + esc(m.text) + '</p>' + form(f, m, true);
            } else if (m.state === 'ended') {
                h += '<p class="pf-lead">Your hosting has ended. You can ask for it again.</p>' + form(f, m, true);
            } else if (m.state === 'paused') {
                h += '<p class="pf-note">Your instructor paused this site. Your files are kept. Ask your instructor if you do not know why.</p>';
            } else {
                h += steps('ready', m.online) + (f.exam ? '<p class="pf-note">All portfolio sites are offline while an exam is running. Yours comes back by itself afterwards.</p>' : '') +
                    (m.live ? meters(m.live) : '') +
                    (m.until ? '<p class="pf-lead">Hosting is planned until ' + dayOf(m.until) + '.</p>' : '') +
                    (checking(m) ? '' : m.online === 'online' ? '<p class="pf-sub">Update your site</p><p class="pf-lead">Change the files in <code>~/portfolio/site</code>, then:</p>' + code('cd ~/portfolio && docker compose up -d --build && docker image prune -f')
                        : '<p class="pf-sub">Deploy your site</p>' + guide(m, d.user));
            }
            el.innerHTML = h;
        }
        var data = null;
        function load() { return call(url, token, '/api/my/portfolio').then(function (d) { data = d; return d; }); }
        function touched() { return editing || !!el.querySelector('.pf-form[data-touched]'); }
        el.onclick = function (e) {
            var b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.copy !== undefined) {
                navigator.clipboard.writeText(b.dataset.copy).then(function () { b.textContent = 'copied'; setTimeout(function () { b.textContent = 'copy'; }, 1500); });
            } else if (b.dataset.do === 'edit') {
                editing = true;
                el.innerHTML = '<div class="admin-header pf-head">// my portfolio</div>' + form(data.facts, data.mine);
                el.querySelector('input[name=host]').focus();
            } else if (b.dataset.do === 'cancel') {
                editing = false; refresh();
            } else if (b.dataset.do === 'withdraw') {
                b.disabled = true;
                call(url, token, '/api/my/portfolio', { withdraw: true }).then(refresh, refresh);
            }
        };
        el.oninput = function (e) { var fm = e.target.closest('.pf-form'); if (fm) fm.setAttribute('data-touched', ''); };
        el.onsubmit = function (e) {
            e.preventDefault();
            var fm = e.target, need = fm.querySelector('input[name=needs]:checked'), btn = fm.querySelector('.pf-main');
            btn.disabled = true;
            call(url, token, '/api/my/portfolio', { host: fm.host.value, needs: need ? need.value : '', agree: fm.agree.checked }).then(function () {
                editing = false; fm.removeAttribute('data-touched'); refresh();
            }).catch(function (err) { btn.disabled = false; fm.querySelector('.pf-error').textContent = err.message; });
        };
        refresh = live(el, load, draw, function (d) {
            var s = d.mine && d.mine.state;
            return !d.available ? 600000 : s === 'working' || checking(d.mine) ? 2000 : 15000;
        }, touched, true);
    }

    // ── Instructor ───────────────────────────────────────────
    function admin(el, url, token) {
        var open = null, search = '', refresh, data = null;   // open = {user, action}
        el.className = 'pf';

        function actions(r, exam) {
            var b = { pending: [['approve', 'Approve', 1], ['refuse', 'Refuse']], failed: [['approve', 'Try again', 1], ['remove', 'Remove']],
                ready: [['pause', 'Pause'], ['remove', 'Remove']], paused: [['resume', 'Resume'], ['remove', 'Remove']] }[r.state] || [];
            return b.map(function (x) {
                return '<button type="button" class="pf-act' + (x[2] ? ' main' : '') + '" data-act="' + x[0] + '"' + (exam && x[0] !== 'refuse' ? ' disabled' : '') + '>' + x[1] + '</button>';
            }).join('');
        }
        function status(r, exam) {
            var s = STATES[r.state], text = s[1], cls = s[0], more = r.text;
            if (r.state === 'ready') {
                if (exam) { cls = 'off'; text = 'offline, exam'; }
                else if (r.online === 'online') text = 'online';
                else if (!r.live.containers) { cls = 'off'; text = 'not deployed yet'; }
                else if (r.online) { cls = 'bad'; text = 'not online'; more = r.online; }
            }
            if (r.state === 'working') text = { approve: 'setting up…', pause: 'pausing…', resume: 'starting…', remove: 'removing…' }[r.action] || text;
            return chip(cls, text) + (more ? '<div class="pf-more">' + esc(more) + '</div>' : '');
        }
        function editor(r) {
            var a = open.action, name = '<b>' + esc(r.name) + '</b>', h = '';
            if (a === 'approve') h = '<p>Approve ' + name + ' for ' + link(r.host) + '? The server gives this account its own Docker and disk.</p>' +
                '<label>Host until <input type="date" class="admin-input" name="until" min="' + today() + '" value="' + esc(r.until || '') + '"></label> <small>Optional. A reminder for you; nothing stops by itself.</small>';
            if (a === 'refuse') h = '<label class="pf-wide"><span>Reason for refusing ' + name + '</span><input class="admin-input" name="reason" maxlength="300" autocomplete="off"></label><small>The student sees this and can send the request again.</small>';
            if (a === 'pause') h = '<p>Pause ' + name + '? The site goes offline until you resume it. Nothing is deleted.</p>';
            if (a === 'resume') h = '<p>Resume ' + name + '? The site starts again.</p>';
            if (a === 'remove') h = '<p>Remove hosting for ' + name + '? The site goes offline, and the student’s open terminals close.</p>' +
                '<label><input type="checkbox" name="delete"> Also delete their Docker disk (images and databases). This cannot be undone.</label>';
            var word = { approve: 'Approve', refuse: 'Send refusal', pause: 'Pause site', resume: 'Resume site', remove: 'Remove hosting' }[a];
            return '<tr class="pf-edit"><td colspan="6"><form data-user="' + esc(r.user) + '">' + h + '<p class="pf-error" role="alert"></p>' +
                '<div class="pf-row"><button type="submit" class="admin-btn' + (a === 'remove' ? ' danger' : ' pf-main') + '">' + word + '</button>' +
                '<button type="button" class="admin-btn pf-quiet" data-act="close">Cancel</button></div></form></td></tr>';
        }
        function draw(d) {
            if (!d.available) {
                el.innerHTML = '<p class="pf-note">Portfolio hosting is not installed on this server. See <code>server/hosting/README.md</code>.</p>';
                return;
            }
            var f = d.facts, rows = d.rows.slice().sort(function (a, b) {
                return ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (a.at || 0) - (b.at || 0);
            });
            var n = function (s) { return rows.filter(function (r) { return r.state === s; }).length; };
            var h = '<div class="admin-section-header">Portfolio sites<div class="admin-search-bar"><input type="text" class="pf-search" placeholder="Search students or sites..." aria-label="Search students or sites" value="' + esc(search) + '"></div></div>' +
                '<div class="admin-summary pf-summary"><span class="admin-stat"><span class="admin-stat-val' + (n('pending') ? ' pf-hot' : '') + '">' + n('pending') + '</span> waiting for you</span>' +
                '<span class="admin-stat"><span class="admin-stat-val">' + rows.filter(function (r) { return r.online === 'online' && !f.exam; }).length + '</span> online</span>' +
                '<span class="admin-stat"><span class="admin-stat-val">' + f.used + '</span> of ' + f.places + ' places used</span></div>' +
                (f.exam ? '<p class="pf-note">Student Docker is stopped for an exam. Sites come back when you turn hardening off. Until then you can only refuse requests.</p>' : '');
            if (!rows.length) { el.innerHTML = h + '<p class="pf-lead">No requests yet. Students send them from their Profile page.</p>'; return; }
            h += '<table class="admin-table pf-table"><thead><tr><th>Student</th><th>Site</th><th>Status</th><th>Use</th><th>Until</th><th><span class="pf-sr">Actions</span></th></tr></thead><tbody>';
            rows.forEach(function (r) {
                var isOpen = open && open.user === r.user, late = r.until && r.until < today() && r.state === 'ready';
                h += '<tr data-user="' + esc(r.user) + '" data-find="' + esc((r.name + ' ' + r.id + ' ' + r.user + ' ' + r.host).toLowerCase()) + '"' + (isOpen ? ' class="is-open"' : '') + '>' +
                    '<td data-l="Student"><span class="admin-user">' + esc(r.name) + '</span><div class="pf-more">' + esc(r.id) + '</div></td>' +
                    '<td data-l="Site">' + link(r.host) + '<div class="pf-more">' + esc(NEEDS[r.needs]) + '</div></td>' +
                    '<td data-l="Status">' + status(r, f.exam) + '</td>' +
                    '<td data-l="Use">' + (r.live && r.state === 'ready' && !f.exam ? meters(r.live) : r.state === 'pending' ? '<span class="pf-more">asked ' + day(r.at) + '</span>' : '<span class="pf-more">–</span>') + '</td>' +
                    '<td data-l="Until"' + (late ? ' class="pf-late"' : '') + '>' + (r.until ? dayOf(r.until) + (late ? '<div class="pf-more">date passed</div>' : '') : '<span class="pf-more">–</span>') + '</td>' +
                    '<td class="pf-acts">' + actions(r, f.exam) + '</td></tr>' + (isOpen ? editor(r) : '');
            });
            el.innerHTML = h + '</tbody></table><p class="pf-lead pf-none" hidden>No student or site matches.</p>';
            filter();
        }
        function filter() {
            var any = false;
            el.querySelectorAll('tr[data-find]').forEach(function (tr) {
                var on = tr.dataset.find.indexOf(search.trim().toLowerCase()) >= 0;
                tr.hidden = !on; any = any || on;
                if (tr.nextElementSibling && tr.nextElementSibling.classList.contains('pf-edit')) tr.nextElementSibling.hidden = !on;
            });
            var none = el.querySelector('.pf-none');
            if (none) none.hidden = any;
        }
        function load() { return call(url, token, '/api/admin/portfolios').then(function (d) { data = d; return d; }); }
        el.oninput = function (e) { if (e.target.classList.contains('pf-search')) { search = e.target.value; filter(); } };
        el.onclick = function (e) {
            var b = e.target.closest('button[data-act]');
            if (!b) return;
            if (b.dataset.act === 'close') { open = null; draw(data); return; }
            open = { user: b.closest('tr').dataset.user, action: b.dataset.act };
            open.host = data.rows.filter(function (r) { return r.user === open.user; })[0].host;   // the address you decide on
            draw(data);
            var first = el.querySelector('.pf-edit input, .pf-edit button');
            if (first) first.focus();
        };
        el.onsubmit = function (e) {
            e.preventDefault();
            var fm = e.target, send = { user: fm.dataset.user, action: open.action }, btn = fm.querySelector('button[type=submit]');
            send.host = open.host;
            if (fm.until) send.until = fm.until.value || null;
            if (fm.reason) send.reason = fm.reason.value;
            if (fm['delete']) send['delete'] = fm['delete'].checked;
            btn.disabled = true;
            call(url, token, '/api/admin/portfolios', send).then(function () { open = null; refresh(); })
                .catch(function (err) { btn.disabled = false; fm.querySelector('.pf-error').textContent = err.message; });
        };
        refresh = live(el, load, draw, function (d) {
            return d.available && d.rows.some(function (r) { return r.state === 'working'; }) ? 2000 : 10000;
        }, function () { return !!open || document.activeElement && document.activeElement.classList.contains('pf-search'); });
    }

    window.Portfolio = { student: student, admin: admin };
})();
