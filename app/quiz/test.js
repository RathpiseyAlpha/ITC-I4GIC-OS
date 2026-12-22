/* Common test transport, read-only review and marking guide. */
const TestRoom = (() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const T = window.QuizTime, params = new URLSearchParams(location.search);
    const manage = params.get('manage'), id = manage || params.get('id');
    // Match the portal's local development override without sending a login to an arbitrary host.
    const local = ['127.0.0.1','localhost'].includes(location.hostname) &&
        /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(params.get('api')) ? params.get('api') : '';
    const suffix = local ? 'api=' + encodeURIComponent(local) : '';
    const api = local || (typeof CONFIG !== 'undefined' && CONFIG.server?.url || '').replace(/\/$/, '');
    const token = sessionStorage.getItem('authToken');
    const root = $('content');
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const notice = msg => { $('notice').textContent = msg; };
    const fail = e => notice(e.message);
    const sum = vals => Math.round(vals.reduce((a,b) => a + b, 0) * 100) / 100;
    const title = s => { $('title').textContent = s; document.title = s + ' · OS@itc'; };
    const link = target => 'quiz-test.html?manage=' + encodeURIComponent(target) + (suffix ? '&' + suffix : '');
    if (manage) {
        $('back').href = 'quiz-board.html';
        $('back').textContent = '← Quiz board';
    }
    if (suffix) $('back').href += '?' + suffix;
    if (!token) location.replace('index.html?next=' + encodeURIComponent('quiz-test.html' + location.search));

    async function call(action, payload = {}) {
        const res = await fetch(api + '/api/' + (manage ? 'admin/' : '') + 'practice/tests/' + action, {
            method: 'POST', headers: {'Content-Type':'application/json', Authorization:'Bearer ' + token},
            body: JSON.stringify({id, ...payload}), cache:'no-store', signal: AbortSignal.timeout(12000)
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
            const error = new Error(d.error === 'Unauthorized' ? 'Sign in with the correct portal account to continue.' :
                d.error || 'The test service is unavailable (' + res.status + ').');
            error.status = res.status;
            throw error;
        }
        T.sync(d.now);
        return d;
    }
    function prompt(q, i) {
        return '<div class="row"><h2>' + (i+1) + '. ' + esc(q.title) + '</h2><span class="muted push">' +
            q.marks + ' marks</span></div><p class="prose">' + esc(q.prompt) + '</p>' +
            (q.code ? '<pre tabindex="0">' + esc(q.code) + '</pre>' : '');
    }
    function review(d, editable = false) {
        return d.paper.map((q,i) => {
            const score = d.scores?.[i], written = q.fields[0].written;
            const fields = q.fields.map((f,j) => {
                const answer = d.answers?.[i+'.'+j];
                return '<div><p class="prose">' + esc(f.label) + '</p>' +
                    (d.answers ? '<p class="answer">' + (esc(answer) || '—') + '</p>' : '') +
                    (f.answer != null ? '<div class="good">Key · ' + esc(f.answer) + '</div>' : '') + '</div>';
            }).join('');
            return '<details' + (written && editable ? ' open' : '') + '><summary>Q' + (i+1) + ' · ' + esc(q.title) +
                (d.scores ? ' · ' + (score ?? 'Pending') + ' / ' + q.marks : '') + '</summary><div class="stack">' +
                prompt(q,i) + fields + '<p class="guide">' + esc(q.explain) + '</p>' +
                (written && editable ? '<label>Written mark out of ' + q.marks + '<input required type="number" class="input small" min="0" max="' +
                    q.marks + '" step="0.5" data-mark="' + i + '" value="' + (score ?? '') + '"></label>' : '') +
                '</div></details>';
        }).join('');
    }
    return {$,T,manage,id,root,esc,notice,fail,sum,title,link,call,prompt,review,token};
})();
