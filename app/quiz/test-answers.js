/* Answer area of a test question: tiles dragged into gaps, boxes or slots, like the lecture quests.
   Tapping (or Enter) also works: choose a tile, then its place. The answers stay plain text per field,
   as with lists, so saving and marking do not know about tiles. */
const TestAnswers = (() => {
    'use strict';
    const {esc, prompt} = TestRoom;
    let host, q, page, answers, change, kinds, sel = null, drag = null, dragged = false;

    const value = j => answers[page + '.' + j] || '';
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

    function kindOf(f) {
        if (!f.options) return 'text';
        const gap = /^Gap (\d+)$/.exec(f.label);
        if (gap && (q.code || '').includes('[' + gap[1] + ']')) return 'gap';
        const twins = q.fields.filter(g => g.options && same(g.options, f.options));
        return f.options.length === 2 && twins.length > 1 && twins.length === q.fields.length ? 'bin' : 'choice';
    }
    // wait is outlined and signal is filled, one colour per semaphore, as in the quests.
    function look(v) {
        const op = /^(wait|signal)\((.+)\)$/.exec(v);
        if (!op) return '';
        return (op[1] === 'signal' ? ' sig' : '') + ({red:' c-red', places:' c-yellow'}[op[2]] || '');
    }
    function tile(set, v, extra = '', cls = '') {
        const on = sel && sel.set === set && sel.v === v && sel.from == null;
        return '<button type="button" class="tile' + look(v) + cls + (on ? ' sel' : '') + '" aria-pressed="' + !!on +
            '" data-tile data-set="' + set + '" data-v="' + esc(v) + '" data-f="t-' + set + '-' + esc(v) + '" ' + extra + '>' + esc(v) + '</button>';
    }
    function slot(j, set, empty, style = '') {
        const v = value(j);
        return '<button type="button" class="slot' + (v ? ' full' + look(v) : '') + '" ' + style + ' data-slot="' + j + '" data-set="' + set +
            '" data-f="s-' + j + '"' + (v ? ' data-tile data-from="' + j + '" data-v="' + esc(v) + '"' : '') +
            ' aria-label="' + esc(q.fields[j].label) + ', ' + (v ? esc(v) : 'empty') + '">' + esc(v || empty) + '</button>';
    }

    function gaps() {
        const list = q.fields.map((f, j) => j).filter(j => kinds[j] === 'gap');
        const options = q.fields[list[0]].options, wide = Math.max(...options.map(o => o.length)) + 3;
        // A slot takes the place of its marker and of the spaces after it, so the columns stay in line.
        const code = esc(q.code).replace(/\[(\d+)\]( *)/g, (all, k, space) => {
            const j = list.find(i => q.fields[i].label === 'Gap ' + k);
            return j == null ? all : slot(j, 'gap', k, 'style="width:' + wide + 'ch"') + space.slice(wide - 3);
        });
        return '<pre class="with-slots" tabindex="0">' + code + '</pre><div class="tray" data-tray data-set="gap">' +
            options.map(o => tile('gap', o)).join('') +
            '</div><p class="hint">Drag a tile into a gap, or tap the tile and then the gap. A tile can be used more than once. Tap a filled gap to empty it.</p>';
    }
    function bins() {
        const card = j => {
            const on = sel && sel.set === 'bin' && sel.j === j;
            return '<button type="button" class="tile' + (on ? ' sel' : '') + '" aria-pressed="' + !!on + '" data-tile data-set="bin" data-j="' + j +
                '" data-f="c-' + j + '">' + esc(q.fields[j].label) + '</button>';
        };
        const cards = v => q.fields.map((f, j) => value(j) === v ? card(j) : '').join('');
        return '<div class="tray" data-tray data-set="bin">' + (cards('') || '<span class="muted">All cards are placed.</span>') + '</div><div class="bins">' +
            q.fields[0].options.map(o => '<div class="bin" data-bin="' + esc(o) + '" data-set="bin"><button type="button" class="bin-name" data-f="b-' + esc(o) +
                '">' + esc(o) + '</button>' + cards(o) + '</div>').join('') +
            '</div><p class="hint">Drag each card into a box, or tap the card and then the box.</p>';
    }
    function choice(f, j) {
        return '<div class="pick"><p class="prose">' + esc(f.label) + '</p>' + slot(j, 'f' + j, 'drop here') +
            '<div class="tray" data-tray data-set="f' + j + '">' + f.options.map(o =>
                tile('f' + j, o, 'data-only="' + j + '"', value(j) === o ? ' used' : '')).join('') + '</div></div>';
    }
    function text(f, j) {
        const attrs = ' class="input" data-key="' + j + '" data-f="i-' + j + '"';
        if (f.written) return '<label>' + esc(f.label) + '<textarea maxlength="5000" spellcheck="false"' + attrs + '>' + esc(value(j)) + '</textarea></label>';
        return '<label class="field">' + esc(f.label) + '<input maxlength="150" autocomplete="off"' + attrs + ' value="' + esc(value(j)) + '"></label>';
    }

    function paint() {
        const focus = host.contains(document.activeElement) ? document.activeElement.dataset.f : null;
        const has = k => kinds.includes(k);
        host.innerHTML = prompt(has('gap') ? {...q, code:''} : q, page) + '<div class="responses">' +
            q.fields.map((f, j) => kinds[j] === 'text' ? text(f, j) : '').join('') +
            (has('gap') ? gaps() : '') + (has('bin') ? bins() : '') +
            q.fields.map((f, j) => kinds[j] === 'choice' ? choice(f, j) : '').join('') +
            (has('choice') ? '<p class="hint">Drag an answer into its slot, or tap it. Tap a filled slot to empty it.</p>' : '') + '</div>';
        host.querySelectorAll('[data-key]').forEach(el => el.oninput = () => change(page + '.' + el.dataset.key, el.value));
        if (focus) [...host.querySelectorAll('[data-f]')].find(el => el.dataset.f === focus)?.focus({preventScroll:true});
    }
    function render(element, question, index, current, onChange) {
        host = element; q = question; page = index; answers = current; change = onChange;
        kinds = q.fields.map(kindOf);
        sel = null;
        paint();
    }

    const set = (j, v) => { if (value(j) !== v) change(page + '.' + j, v); };
    const info = el => ({set:el.dataset.set, v:el.dataset.v, only:el.dataset.only,
        j:el.dataset.j == null ? null : Number(el.dataset.j), from:el.dataset.from == null ? null : Number(el.dataset.from)});
    const ready = () => host?.isConnected && !host.closest('[inert]');
    const PLACES = '[data-slot],[data-bin],[data-tray]';

    function put(t, place) {
        sel = null;
        if (t.set === 'bin') {
            if (place) set(t.j, place.dataset.bin || '');
        } else if (place?.dataset.slot != null) {
            const j = Number(place.dataset.slot), old = value(j);
            set(j, t.v);
            if (t.from != null && t.from !== j) set(t.from, old);   // moving between gaps swaps them
        } else if (t.from != null) set(t.from, '');                 // dragged out
        paint();
    }
    function placeAt(x, y, t) {
        const el = document.elementFromPoint(x, y)?.closest(PLACES);
        return el && host.contains(el) && el.dataset.set === t.set ? el : null;
    }
    function endDrag() {
        drag?.ghost?.remove();
        host?.classList.remove('dragging');
        host?.querySelectorAll('.ok,.over').forEach(el => el.classList.remove('ok', 'over'));
        drag = null;
    }

    document.addEventListener('pointerdown', e => {
        dragged = false;
        const el = e.button === 0 && e.isPrimary && ready() && e.target.closest('[data-tile]');
        if (el && host.contains(el)) drag = {el, x:e.clientX, y:e.clientY, id:e.pointerId, t:info(el)};
    });
    document.addEventListener('pointermove', e => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.ghost) {
            if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
            drag.ghost = drag.el.cloneNode(true);
            drag.ghost.className = 'tile ghost' + look(drag.t.v || '');
            drag.ghost.removeAttribute('style');
            document.body.append(drag.ghost);
            host.classList.add('dragging');
            host.querySelectorAll('[data-slot],[data-bin]').forEach(el => el.classList.toggle('ok', el.dataset.set === drag.t.set));
        }
        drag.ghost.style.left = e.clientX + 'px';
        drag.ghost.style.top = e.clientY + 'px';
        const over = placeAt(e.clientX, e.clientY, drag.t);
        host.querySelectorAll('.over').forEach(el => el !== over && el.classList.remove('over'));
        if (over) over.classList.add('over');
    });
    document.addEventListener('pointerup', e => {
        if (!drag || e.pointerId !== drag.id) return;
        const {ghost, t, el} = drag, place = ghost && placeAt(e.clientX, e.clientY, t);
        endDrag();
        if (!ghost) return;   // a tap: the click below handles it
        dragged = true;       // skip the click of this same release, but not a later key press
        setTimeout(() => { dragged = false; }, 50);
        // The paper may have been hidden or changed during the drag.
        if (ready() && host.contains(el)) put(t, place);
    });
    document.addEventListener('pointercancel', endDrag);
    document.addEventListener('click', e => {
        if (dragged) { dragged = false; return; }
        if (!ready() || !host.contains(e.target)) return;
        const el = e.target.closest('[data-tile]'), place = e.target.closest(PLACES);
        const card = el && el.dataset.slot == null;
        if (card) {
            const t = info(el);
            if (t.only != null) return put(t, host.querySelector('[data-slot="' + t.only + '"]'));
            sel = sel && sel.set === t.set && sel.v === t.v && sel.j === t.j ? null : t;
            return paint();
        }
        if (!place) return;
        if (sel && sel.set === place.dataset.set) return put(sel, place);
        if (el) put(info(el), null);   // a filled slot: empty it
    });
    return {render};
})();
