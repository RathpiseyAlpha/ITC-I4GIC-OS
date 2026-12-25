// Course calendar page: calendar, planned vs actual, sessions to confirm, set-up.
//
// ONE SOURCE, THREE COPIES. The master copy is E:/Development/2026/course-calendar/core/. The ICT, Cloud Computing and OS
// sites each hold a copy: change the master, then run course-calendar/sync.py. A test in every site compares the copies.
//
// It uses no framework and never calls the server itself. The site gives it
//   api(action, body) -> Promise of the calendar's state. action null reads it. On a refusal it rejects with an Error whose
//                        message is safe to show; err.data holds the rest of the answer (data.clash: what overlaps).
// The server decides what "now" is, so a wrong clock on this computer changes nothing.
//
// NOTHING SCROLLS. The site gives the page a box as high as the window, and everything is made to fit in it: a day shows only the hours
// in use, a month shows "+2 more", a long table turns pages, the set-up shows one part at a time. When the window changes, fit() hides and
// shows what is already there. It must never draw again: a click or a word that is being typed would be lost.

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STATES = { planned: 'Planned', to_confirm: 'To confirm', held: 'Held', cancelled: 'Cancelled' };
const MARKS = { to_confirm: '?', held: '✓', cancelled: '✕' };      // where there is no room for the word
const TYPES = [['content', 'Normal topic'], ['fixed', 'Exam or project task'], ['spare', 'Practice or catch-up']];
const TABS = [['calendar', 'Calendar'], ['compare', 'Planned vs actual'], ['confirm', 'To confirm'], ['setup', 'Set-up']];

// ── Dates: plain text in, plain text out; worked out in UTC so no time zone can move a day ──
const at = (iso) => new Date(iso.slice(0, 10) + 'T00:00:00Z');
const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (day, n) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const weekday = (day) => (at(day).getUTCDay() + 6) % 7;
export const mondayOf = (day) => addDays(day, -weekday(day));
export const nice = (day) => `${at(day).getUTCDate()} ${MONTHS[at(day).getUTCMonth()].slice(0, 3)}`;
export const niceDay = (day) => `${DAYS[weekday(day)].slice(0, 3)} ${nice(day)}`;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// ── What fits: worked out here, without a page, so that it can be tested ──
const mins = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** The hours a day shows, [first, last]: those of the weekly times, and more only when a session on the page starts earlier or ends later. */
export function hours(weekly, sessions) {
  const all = [...weekly, ...sessions].filter((x) => x.start);
  if (!all.length) return [8, 17];
  const first = Math.floor(Math.min(...all.map((x) => mins(x.start))) / 60);
  return [first, Math.max(first + 1, Math.min(24, Math.ceil(Math.max(...all.map((x) => mins(x.start) + Number(x.minutes))) / 60)))];
}
/** The sessions of one day in groups that overlap: { list: [[session, its place], …], places }. The members of a group stand side by side. */
export function sideBySide(sessions) {
  const out = [];
  let list = [], ends = [], until = 0;
  const close = () => { if (list.length) out.push({ list, places: ends.length }); list = []; ends = []; };
  for (const x of [...sessions].sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)) {
    const from = mins(x.start), to = from + Number(x.minutes);
    if (from >= until) close();
    const free = ends.findIndex((e) => e <= from), place = free < 0 ? ends.length : free;
    ends[place] = to;
    until = Math.max(until, to);
    list.push([x, place]);
  }
  close();
  return out;
}
/** A group's name where there is little room. The number is what tells groups apart, so the word gets short: "Groups 1 to 3" is "Gr 1–3". */
export const shortName = (name) => name.replace(/^All groups$/i, 'All').replace(/^Groups?\s+/i, 'Gr ').replace(/(\d) to (\d)/g, '$1–$2').replace(/(\d) and (\d)/g, '$1, $2');
/** What a session's box leaves out, step by step, until the rest fits. line: name and time on one line. word: the state's sign in place of
    its word. long: the short name in place of the long one. bare: no sign, the colour is left. last: also cut the name, because "Gr 1…"
    can be read as another group. */
const CUTS = ['topics', 'topics end', 'topics end kind', 'topics end kind long', 'topics end kind line', 'topics end kind line word', 'topics end kind line word long', 'topics end kind word long',
  'topics end kind word long when', 'topics end kind word long when line bare', 'topics end kind word long when line bare last'];
/** Rows of these heights, cut into pages for this much room: the first row of every page. A row that is too high has a page of its own. */
export function pageStarts(heights, room) {
  const starts = [0];
  let used = 0;
  heights.forEach((high, i) => {
    if (i > starts[starts.length - 1] && used + high > room + 0.5) { starts.push(i); used = 0; }
    used += high;
  });
  return starts;
}

/** The rows of the topics set-up: one per week, the lecture and lab topics one per line. */
export function weekRows(topics, weeks) {
  return Array.from({ length: weeks }, (_, i) => {
    const row = { week: i + 1 };
    for (const kind of ['lecture', 'lab']) {
      const own = topics.filter((t) => t.kind === kind && t.week === i + 1);
      row[kind] = { text: own.map((t) => t.title).join('\n'), type: own[0]?.type || 'content' };
    }
    return row;
  });
}
export function rowTopics(rows) {
  return rows.flatMap((row) => ['lecture', 'lab'].flatMap((kind) => row[kind].text.split('\n').map((s) => s.trim()).filter(Boolean)
    .map((title) => ({ kind, week: row.week, title, type: row[kind].type }))));
}

/** What one cell of the comparison says: [main text, tone, notes]. */
export function cellText(c) {
  if (!c) return ['', '', []];
  const notes = [];
  if (c.status !== 'done') for (const d of c.partly) notes.push(`Partly on ${nice(d)}`);
  for (const d of c.cancelled) notes.push(`${nice(d)} cancelled`);
  if (c.status === 'done') {
    if (c.days > 0) return [nice(c.date), 'late', [`${plural(c.days, 'day')} late`, ...notes]];
    return [nice(c.date), 'ok', c.days < 0 ? [`${plural(-c.days, 'day')} early`, ...notes] : notes];
  }
  if (c.status === 'to_confirm') return [nice(c.date), 'ask', ['To confirm', ...notes]];
  if (c.status === 'behind') return ['Behind', 'bad', [c.next ? `Next: ${nice(c.next)}` : 'Not in a coming session', ...notes]];
  if (c.status === 'skipped') return ['Not held', '', notes];
  return [c.next ? nice(c.next) : 'No session', c.next ? 'soon' : 'bad', [c.next ? 'Planned' : 'Not in a coming session', ...notes]];
}

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false && c !== '') el.append(c);
  return el;
}

/** Numbers for the style sheet. Not a style attribute: a site's content policy may refuse one. */
const vars = (el, values) => { for (const [k, v] of Object.entries(values)) el.style.setProperty('--' + k, String(v)); return el; };

let serial = 0;
/** A label above a control. The control keeps its own events. beside: a button that belongs to the control. */
function field(label, control, help, beside) {
  control.id ||= `ccal-f${++serial}`;
  const hint = help ? h('small', { id: control.id + '-h' }, help) : null;
  if (hint) control.setAttribute('aria-describedby', hint.id);
  return h('div', { class: 'ccal-field' }, h('label', { for: control.id }, label), beside ? h('div', { class: 'ccal-beside' }, control, beside) : control, hint);
}
const button = (label, onclick, kind = '', more = {}) => h('button', { type: 'button', class: `ccal-btn ${kind}`, onclick, ...more }, label);
const dateBox = (value = '') => h('input', { type: 'date', class: 'ccal-input', max: '2099-12-31', value });      // max keeps the year at four digits
const select = (options, value, more = {}) => {
  const el = h('select', { class: 'ccal-input', ...more }, options.map(([v, label, off]) => h('option', { value: String(v), disabled: off }, label)));
  el.value = String(value);
  return el;
};

export function mountCalendar(root, { api }) {
  let s = null, tab = 'calendar', day = '', span = 'week', only = '', kind = '', picked = new Set(), draft = null, busy = false, gone = false, part = '';
  let fits = [], popFits = [];       // what to do when the room changes, on the page and in a pop-up
  const openAt = {};                 // the row each long list is open at
  const message = h('p', { class: 'ccal-msg', role: 'status', 'aria-live': 'polite' });
  const tabs = h('div', { class: 'ccal-tabs', role: 'tablist', 'aria-label': 'Course calendar' });
  const view = h('div', { class: 'ccal-view', role: 'tabpanel', id: 'ccal-panel' });
  root.classList.add('ccal');
  root.replaceChildren(tabs, message, view);

  const track = (id) => s.tracks.find((t) => t.id === id);
  const topic = (id) => s.topics.find((t) => t.id === Number(id));
  const today = () => s.now.slice(0, 10);
  const fixed = () => Boolean(s.setup.fixed_at);
  const started = (x) => `${x.date}T${x.start}` <= s.now;
  const who = (x) => `${track(x.track).name}, ${track(x.track).kind}`;
  const when = (x) => `${niceDay(x.date)}, ${x.start} to ${x.end}`;
  const waiting = () => s.sessions.filter((x) => x.state === 'to_confirm');
  const say = (text, bad) => { message.textContent = text || ''; message.classList.toggle('is-bad', Boolean(bad)); };

  // ── Fitting: hides and shows, never draws ──
  const fit = () => { for (const f of fits) f(); };
  const fitPopup = () => { for (const f of popFits) f(); };
  const resized = () => { fit(); fitPopup(); };
  const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
  watch?.observe(view);
  window.addEventListener('resize', resized);
  document.fonts?.ready.then(() => { if (!gone) resized(); });

  /** A long list turns pages. box: the element with the room. rows(): the rows as they are now. one, many: what a row is called.
      The rows of the other pages stay on the page, hidden. turned(): called after the shown rows changed. */
  function pages(key, box, rows, one, many, turned) {
    let starts = [0];
    const here = () => starts.filter((n) => n <= (openAt[key] || 0)).length - 1;
    const go = (n) => () => { const to = starts[here() + n]; if (to !== undefined) { openAt[key] = to; show(); } };
    const text = h('span', { role: 'status' });
    const back = button('‹', go(-1), 'is-icon', { 'aria-label': `${many} before` }), next = button('›', go(1), 'is-icon', { 'aria-label': `More ${many.toLowerCase()}` });
    const el = h('div', { class: 'ccal-pager', role: 'group', 'aria-label': 'Pages' }, back, text, next);
    function show() {
      const all = rows();
      for (const row of all) row.hidden = false;
      el.hidden = false;                                     // measured with the buttons there; without them there is only more room
      starts = [0];
      if (box.clientHeight && all.length) {
        const above = all[0].getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;       // the head of a table
        starts = pageStarts(all.map((row) => row.getBoundingClientRect().height), box.clientHeight - above - (parseFloat(getComputedStyle(box).paddingBottom) || 0) - 1);
      }
      const n = here(), first = starts[n], end = starts[n + 1] ?? all.length;
      all.forEach((row, i) => { row.hidden = i < first || i >= end; });
      el.hidden = starts.length < 2;
      const alone = end - first === 1;
      const words = [`${alone ? one : many} `, `${first + 1}${alone ? '' : ` to ${end}`} of ${all.length}`];
      if (text.textContent !== words.join('')) text.replaceChildren(h('span', { class: 'ccal-word' }, words[0]), words[1]);      // a screen reader says every change
      back.setAttribute('aria-disabled', String(n === 0));
      next.setAttribute('aria-disabled', String(n === starts.length - 1));
      box.scrollTop = 0;
      turned?.();
    }
    show.box = box;                    // a pop-up that closes takes its own lists away with this
    return { el, show };
  }

  /** The page is drawn again after each change. Call before; the function it returns puts the keyboard back on the same control. */
  const nameOf = (el) => el.dataset.key || el.dataset.session || el.getAttribute('aria-label') || (el.labels?.[0] || el).textContent;
  const controls = () => [...tabs.children, ...view.querySelectorAll('button, input, select, textarea')];
  function keepFocus() {
    const el = document.activeElement, all = controls();
    if (!all.includes(el)) return () => {};
    const same = (x) => x.tagName === el.tagName && nameOf(x) === name, name = nameOf(el), n = all.filter(same).indexOf(el);
    return () => { if (document.activeElement === document.body) controls().filter(same)[n]?.focus({ preventScroll: true }); };
  }

  /** Send one action. A refusal keeps the page as it is and is shown where the person is working. */
  async function send(action, body, done, onError) {
    if (busy) return false;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      s = await api(action, body || {});
      if (gone) return false;
      picked = new Set([...picked].filter((id) => waiting().some((x) => x.id === id)));
      say(done);
      draw();
      return true;
    } catch (err) {
      if (onError) onError(err); else say(err.message, true);
      return false;
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
    }
  }

  async function load() {
    view.replaceChildren(h('p', { class: 'ccal-note' }, 'Loading the calendar…'));
    try {
      s = await api(null);
      if (gone) return;
      day ||= today();
      if (!fixed()) tab = 'setup';
      draw();
    } catch (err) {
      if (gone) return;
      tabs.replaceChildren();
      view.replaceChildren(h('div', { class: 'ccal-empty' }, h('p', {}, err.message), button('Try again', load)));
    }
  }

  // ── Frame ──
  function draw() {
    const n = waiting().length, refocus = keepFocus();
    fits = [];
    tabs.replaceChildren(...TABS.map(([id, label]) => h('button', {
      type: 'button', role: 'tab', id: 'ccal-tab-' + id, 'data-key': 'tab-' + id, class: 'ccal-tab', 'aria-selected': String(tab === id), 'aria-controls': 'ccal-panel', tabindex: tab === id ? '0' : '-1',
      onclick: () => open(id), onkeydown: (e) => {
        const i = TABS.findIndex((t) => t[0] === tab), to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        open(TABS[(to + TABS.length) % TABS.length][0]);
        tabs.querySelector('[aria-selected=true]').focus();
      },
    }, label, id === 'confirm' && n ? h('span', { class: 'ccal-count' }, String(n)) : null)));
    view.setAttribute('aria-labelledby', 'ccal-tab-' + tab);
    const body = tab === 'setup' ? (fixed() ? setupFixed() : setupForm())
      : !fixed() ? h('div', { class: 'ccal-empty' }, h('p', {}, 'The calendar starts after the set-up: the first teaching week, the weekly times and the topics.'), button('Open the set-up', () => open('setup'), 'is-main'))
        : { calendar, compare, confirm }[tab]();
    view.replaceChildren(...[body].flat());
    fit();
    refocus();
  }
  function open(id) { tab = id; say(''); draw(); }

  // ── Pop-up ──
  function popup(title, ...body) {
    const error = h('p', { class: 'ccal-error', role: 'alert' }), refocus = keepFocus();
    const box = h('dialog', { class: 'ccal-dialog', 'aria-label': title },
      h('div', { class: 'ccal-dialog-head' }, h('h2', {}, title), button('Close', () => box.close(), 'is-quiet')), ...body, error);
    box.addEventListener('close', () => { popFits = popFits.filter((f) => !box.contains(f.box)); box.remove(); refocus(); });
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
    root.append(box);
    box.showModal();
    fitPopup();
    return { box, fail: (err) => { error.replaceChildren(err.message); fitPopup(); }, clear: () => error.replaceChildren(), error };
  }
  /** Buttons at the foot of a pop-up. `go` gets the pop-up's way to show an error. */
  function ask(title, body, label, action, collect, done, kind_ = 'is-main') {
    const p = popup(title, body);
    p.box.addEventListener('input', p.clear);      // a warning is about what was sent: "Save it anyway" must not cover a new date
    const go = async (anyway) => {
      p.clear();
      let data;
      try { data = collect(); } catch (err) { p.fail(err); return; }
      const ok = await send(action, anyway ? { ...data, anyway: true } : data, done, (err) => {
        p.fail(err);
        const clash = err.data?.clash;
        if (clash?.length) p.error.append(h('ul', {}, clash.map((c) => h('li', {}, c))), button('Save it anyway', () => go(true)));
        fitPopup();
      });
      if (ok) p.box.close();
    };
    p.error.before(h('div', { class: 'ccal-foot' }, button(label, () => go(false), kind_), button('Back', () => p.box.close(), 'is-quiet')));
    fitPopup();
    return p;
  }

  // ── Calendar ──
  const titles = (ids) => ids.map((id) => topic(id)?.title).filter(Boolean);
  const taught = (x) => (x.state === 'held' ? Object.keys(x.covered) : x.planned);
  const shownState = (x) => (x.state === 'planned' ? (x.makeup_for ? 'Make-up' : '') : STATES[x.state] + (x.makeup_for ? ', make-up' : ''));
  const topicsOf = (x) => titles(taught(x)).join('; ') || 'No topic chosen';
  /** One session. All its words are in its name, because a small box shows only some of them. */
  const card = (x, kind_, ...inside) => h('button', { type: 'button', class: `ccal-card is-${x.state} ${kind_}`, onclick: () => session(x.id), 'data-session': x.id,
    'aria-label': [who(x), when(x), shownState(x), topicsOf(x)].filter(Boolean).join('. ') }, inside);
  const nameTag = (x) => [h('span', { class: 'ccal-full' }, track(x.track).name), h('span', { class: 'ccal-tiny' }, shortName(track(x.track).name))];
  const mark = (x) => h('span', { class: `ccal-sign is-${x.state}` }, MARKS[x.state] || (x.makeup_for ? '+' : ''));

  function calendar() {
    const month = at(day).getUTCMonth(), used = new Set([0, 1, 2, 3, 4, ...s.sessions.map((x) => weekday(x.date))]);
    const from = span === 'month' ? day.slice(0, 8) + '01' : mondayOf(day), days = [];
    const to = span === 'month' ? (() => { const d = at(from); d.setUTCMonth(d.getUTCMonth() + 1); return addDays(iso(d), -1); })() : day;
    if (span === 'day') days.push(day);
    else {
      let first = mondayOf(from);
      if (![0, 1, 2, 3, 4, 5, 6].some((n) => used.has(n) && addDays(first, n) >= from)) first = addDays(first, 7);      // a month that starts on a weekend nobody teaches
      for (let d = first; d <= addDays(mondayOf(to), 6); d = addDays(d, 1)) if (used.has(weekday(d))) days.push(d);
    }
    const step = (n) => {
      if (span === 'month') { const d = at(from); d.setUTCMonth(d.getUTCMonth() + n); day = iso(d); }
      else if (span === 'week') day = addDays(day, 7 * n);
      else { do { day = addDays(day, n); } while (!used.has(weekday(day))); }
      draw();
    };
    const number = s.week_mondays.indexOf(mondayOf(day)) + 1, week = number ? ` · Week ${number}` : '';
    const title = span === 'month' ? `${MONTHS[month]} ${day.slice(0, 4)}` : span === 'week' ? `${nice(mondayOf(day))} to ${nice(addDays(mondayOf(day), 6))}${week}` : `${niceDay(day)}${week}`;
    const of = (d) => s.sessions.filter((x) => x.date === d && (!only || x.track === Number(only))).sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
    const off = (d) => { const o = s.days_off.find((y) => y.first <= d && d <= y.last); return o ? h('p', { class: 'ccal-off', title: o.name }, o.name) : null; };
    const openDay = (d) => { day = d; span = 'day'; draw(); view.querySelector('select').focus({ preventScroll: true }); };
    const dayBox = (d, date, ...inside) => h('section', { class: `ccal-day${d === today() ? ' is-today' : ''}${span === 'month' && at(d).getUTCMonth() !== month ? ' is-out' : ''}`, 'aria-label': `${DAYS[weekday(d)]} ${nice(d)}` },
      h('div', { class: 'ccal-dayhead' }, h('h3', {}, span === 'day' ? date : h('button', { type: 'button', class: 'ccal-date', onclick: () => openDay(d), 'aria-label': `Open ${niceDay(d)}` }, date), d === today() ? h('span', { class: 'ccal-today' }, 'Today') : null), inside[0]), inside.slice(1));
    const grid = span === 'month' ? monthGrid(days, of, off, dayBox, openDay) : timeGrid(days, of, off, dayBox, openDay);
    if (!days.some((d) => of(d).length)) grid.append(h('p', { class: 'ccal-none' }, `No sessions ${span === 'day' ? 'on this day' : 'in this ' + span}.`));
    return [
      h('div', { class: 'ccal-row' },
        h('div', { class: 'ccal-group' }, button('‹', () => step(-1), 'is-icon', { 'aria-label': `${span[0].toUpperCase() + span.slice(1)} before` }),
          button('Today', () => { day = today(); draw(); }), button('›', () => step(1), 'is-icon', { 'aria-label': `Next ${span}` })),
        h('h2', { class: 'ccal-title' }, title),
        h('div', { class: 'ccal-group is-end' },
          select([['day', 'Day'], ['week', 'Week'], ['month', 'Month']], span, { 'aria-label': 'Show', onchange: (e) => { span = e.target.value; draw(); } }),
          groupChoice(() => {}),
          button(['Add', h('span', { class: 'ccal-long' }, ' a session')], () => addForm(), '', { 'aria-label': 'Add a session' }))),
      grid,
    ];
  }
  const groupChoice = (first) => select([['', 'All groups'], ...s.tracks.map((t) => [t.id, `${t.name}, ${t.kind}`])], only, { 'aria-label': 'Group', class: 'ccal-input is-groups', onchange: (e) => { only = e.target.value; first(); draw(); } });

  /** A day or a week: the days side by side, the hours from top to bottom, and only the hours that are used. */
  function timeGrid(days, of, off, dayBox, openDay) {
    const [lo, hi] = hours(s.tracks, days.flatMap(of)), all = hi - lo;
    const spot = (start, end, place = 0, places = 1) => ({ top: (start / 60 - lo) / all, tall: (Math.min(end / 60, hi) - start / 60) / all, place, places });
    const block = ([x, place], places) => vars(card(x, 'is-block', h('strong', {}, mark(x), nameTag(x), h('em', {}, ' ', track(x.track).kind)),
      h('span', { class: 'ccal-meta' }, h('span', { class: 'ccal-when' }, x.start, h('span', { class: 'ccal-end' }, ` to ${x.end}`)), shownState(x) ? h('span', { class: `ccal-state is-${x.state}` }, shownState(x)) : null),
      h('span', { class: 'ccal-topics' }, topicsOf(x))),
    spot(mins(x.start), mins(x.start) + Number(x.minutes), place, places));
    const narrow = [];                // groups that may have to become one box, "3 at once", because the day is too narrow for them
    const together = (d) => ({ list, places }) => {
      const boxes = list.map((one) => block(one, places));
      if (places < 2) return boxes;
      const from = Math.min(...list.map(([x]) => mins(x.start))), to = Math.max(...list.map(([x]) => mins(x.start) + Number(x.minutes)));
      const many = vars(h('button', { type: 'button', class: 'ccal-card is-block ccal-many', onclick: () => openDay(d), 'aria-label': `${plural(list.length, 'session')} at the same time on ${niceDay(d)}. Open the day` },
        h('strong', {}, `${list.length} at once`)), spot(from, to));
      narrow.push({ boxes, many, places });
      return [boxes, many];
    };
    const grid = h('div', { class: `ccal-grid is-time is-${span}` },
      h('div', { class: 'ccal-axis', 'aria-hidden': 'true' }, h('div', { class: 'ccal-hours' }, Array.from({ length: all }, (_, i) => vars(h('span', {}, String(lo + i).padStart(2, '0'), h('span', { class: 'ccal-long' }, ':00')), { top: i / all })))),
      days.map((d) => dayBox(d, [h('span', {}, DAYS[weekday(d)].slice(0, 3)), ' ', h('span', {}, String(at(d).getUTCDate()), h('span', { class: 'ccal-long' }, ' ' + nice(d).split(' ')[1]))], off(d), h('div', { class: 'ccal-hours' }, sideBySide(of(d)).map(together(d))))));
    fits.push(() => {
      for (const { boxes, many, places } of narrow) {
        const wide = many.parentElement.clientWidth, one = days.length > 1 && wide > 0 && wide / places < 40;      // the Day view always shows them all
        for (const el of boxes) el.hidden = one;
        many.hidden = !one;
      }
      for (const el of grid.querySelectorAll('.is-block:not(.ccal-many, [hidden])')) trim(el);
    });
    return vars(grid, { cols: days.length, hours: all });
  }
  /** Leave words out of a session's box until the rest fits. */
  function trim(el) {
    const topics = el.lastChild, over = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    el.dataset.cut = '';
    topics.style.removeProperty('-webkit-line-clamp');
    if (!over()) return;
    const lines = Math.floor((el.getBoundingClientRect().bottom - topics.getBoundingClientRect().top - 3) / parseFloat(getComputedStyle(topics).lineHeight));
    if (lines > 0) { topics.style.setProperty('-webkit-line-clamp', String(lines)); if (!over()) return; }
    for (const cut of CUTS) { el.dataset.cut = cut; if (!over()) return; }
  }

  /** A month: equal rows. A day shows as many sessions as fit, and "+2 more" opens the day. */
  function monthGrid(days, of, off, dayBox, openDay) {
    const cells = days.map((d, i) => {
      const more = h('button', { type: 'button', class: 'ccal-more', onclick: () => openDay(d) }), list = of(d), free = off(d);
      const lines = [free, ...list.map((x) => card(x, 'is-line', mark(x), h('span', { class: 'ccal-when' }, x.start), h('strong', {}, nameTag(x))))].filter(Boolean);
      const body = h('div', { class: 'ccal-lines' }, lines);
      const [n, name] = nice(d).split(' ');
      return { d, more, lines, free, body, el: dayBox(d, i === 0 || n === '1' ? `${n} ${name}` : n, more, body) };
    });
    const cols = new Set(days.map(weekday)).size;
    fits.push(() => {
      for (const c of cells) for (const line of c.lines) line.hidden = false;
      const first = cells.find((c) => c.lines.length)?.lines[0], room = cells[0].body.clientHeight;
      const n = first && room ? Math.floor((room + 2) / (first.getBoundingClientRect().height + 2)) : Infinity;
      for (const c of cells) {
        c.lines.forEach((line, i) => { line.hidden = i >= n; });
        const left = c.lines.filter((line) => line.hidden && line !== c.free).length;
        c.more.hidden = !left;
        if (c.more.textContent !== `+${left} more`) c.more.replaceChildren(`+${left}`, h('span', { class: 'ccal-long' }, ' more'));
        c.more.setAttribute('aria-label', `${plural(left, 'more session')} on ${niceDay(c.d)}`);
      }
    });
    return vars(h('div', { class: 'ccal-grid is-month' }, h('div', { class: 'ccal-names', 'aria-hidden': 'true' }, days.slice(0, cols).map((d) => h('span', {}, DAYS[weekday(d)].slice(0, 3)))), cells.map((c) => c.el)), { cols });
  }

  // ── One session ──
  function session(id) {
    const x = s.sessions.find((y) => y.id === id);
    if (!x) return;
    const lost = x.makeup_for && s.sessions.find((y) => y.id === x.makeup_for), extra = x.made_up_by && s.sessions.find((y) => y.id === x.made_up_by);
    const line = (label, value) => (value ? [h('dt', {}, label), h('dd', {}, value)] : null);
    const list = (ids, how) => (ids.length ? h('ul', {}, ids.map((t) => h('li', {}, topic(t)?.title, how && x.covered[t] === 'partly' ? ' (partly)' : ''))) : 'None');
    const then = (fn) => () => { p.box.close(); fn(); };
    const quick = async (action, body, done) => { p.clear(); if (await send(action, body, done, p.fail)) p.box.close(); };
    const open_ = x.state === 'planned' || x.state === 'to_confirm';
    const main = !open_ ? null : started(x) ? h('div', { class: 'ccal-choices' },
      x.planned.length ? button('Held as planned', () => quick('as-planned', { ids: [x.id] }, 'Saved: held as planned.')) : null,
      button(x.planned.length ? 'Held, but different' : 'Held', then(() => logForm(x))), button('Cancelled', then(() => cancelForm(x)))) : null;
    const p = popup(who(x), h('p', { class: 'ccal-sub' }, when(x)),
      h('dl', { class: 'ccal-facts' },
        line('State', STATES[x.state] + (x.state === 'cancelled' ? `: ${s.reasons[x.reason] || 'no reason given'}` : '')),
        line('Teacher', x.teacher), line('First planned for', x.moved_from && niceDay(x.moved_from)),
        line('Make-up for', lost && niceDay(lost.date)), line('Made up by', extra && `${niceDay(extra.date)} (${STATES[extra.state].toLowerCase()})`),
        line('Planned', list(x.planned)), x.state === 'held' ? line('Covered', list(Object.keys(x.covered), true)) : null,
        line('Note', x.note), line('Logged by', x.logged_by && `${x.logged_by}, ${nice(x.logged_at)} ${x.logged_at.slice(11, 16)}`)),
      main,
      h('div', { class: 'ccal-foot' },
        open_ && !started(x) ? button('Cancel the session', then(() => cancelForm(x))) : null,
        open_ ? button('Move', then(() => moveForm(x))) : null, open_ ? button('Change the topics', then(() => planForm(x))) : null,
        open_ && x.extra ? button('Remove', () => quick('remove', { id: x.id }, 'The extra session is removed.'), 'is-danger') : null,
        x.state === 'cancelled' && !x.made_up_by ? button('Add a make-up session', then(() => addForm(x)), 'is-main') : null,
        !open_ && !x.made_up_by ? button(x.state === 'held' ? 'Undo: not held' : 'Undo: not cancelled', () => quick('undo', { id: x.id }, 'Undone.')) : null));
  }

  /** Topics to tick, by week. Nothing is ticked that the caller does not name. how: also ask finished or partly.
      planned: the session's own topics. They are named, and the list opens at the first one. */
  function topicList(kind_, chosen, how, planned = []) {
    const rows = s.topics.filter((t) => t.kind === kind_).map((t) => {
      const box = h('input', { type: 'checkbox', checked: chosen.includes(t.id), value: String(t.id), id: `ccal-t${t.id}-${++serial}` });
      const amount = how ? select([['', 'How much?'], ['full', 'Finished'], ['partly', 'Partly']], '', { 'aria-label': `How much of ${t.title}` }) : null;
      const row = h('li', {}, h('label', { for: box.id }, box, h('span', {}, h('small', {}, `Week ${t.week}`, planned.includes(t.id) ? h('strong', {}, ', planned for this session') : null), h('span', { class: 'ccal-name', title: t.title }, t.title))), amount);
      const show = () => { if (amount) amount.hidden = !box.checked; };
      box.addEventListener('change', show);
      show();
      return { id: t.id, box, amount, row };
    });
    const list = h('ul', { class: 'ccal-pick' }, rows.map((r) => r.row));
    openAt.pick = Math.max(0, rows.findIndex((r) => planned.includes(r.id)));      // open at the planned topic
    const turn = pages('pick', list, () => rows.map((r) => r.row), 'Topic', 'Topics');
    popFits.push(turn.show);
    return {
      el: h('div', { class: 'ccal-choose' }, list, turn.el),
      show: turn.show,
      ids: () => rows.filter((r) => r.box.checked).map((r) => r.id),
      covered: () => rows.filter((r) => r.box.checked).map((r) => {
        if (!r.amount.value) throw new Error(`Choose Finished or Partly for “${topic(r.id).title}”.`);
        return { topic: r.id, how: r.amount.value };
      }),
    };
  }
  const noteBox = () => h('textarea', { class: 'ccal-input', rows: '2', maxlength: '500' });

  function logForm(x) {
    const pick = topicList(track(x.track).kind, [], true, x.planned), note = noteBox();
    ask('What did you cover?', h('div', { class: 'ccal-form' }, h('p', { class: 'ccal-sub' }, `${who(x)}. ${when(x)}`), pick.el, field('Note (only teachers see it)', note)),
      'Save as held', 'log', () => ({ id: x.id, covered: pick.covered(), note: note.value }), 'Saved: held.');
  }
  function cancelForm(x) {
    const reason = select([['', 'Choose the reason', true], ...Object.entries(s.reasons)], ''), note = noteBox();
    ask('Cancel this session', h('div', { class: 'ccal-form' }, h('p', { class: 'ccal-sub' }, `${who(x)}. ${when(x)}`), field('Reason', reason), field('Note (only teachers see it)', note)),
      'Cancel the session', 'cancel', () => { if (!reason.value) throw new Error('Choose the reason.'); return { id: x.id, reason: reason.value, note: note.value }; },
      'The session is cancelled. Open it to add a make-up session.', 'is-danger');
  }
  function planForm(x) {
    const pick = topicList(track(x.track).kind, x.planned, false, x.planned);
    ask('Topics of this session', h('div', { class: 'ccal-form' }, h('p', { class: 'ccal-sub' }, `${who(x)}. ${when(x)}. The original plan does not change.`), pick.el),
      'Save the topics', 'plan', () => ({ id: x.id, topics: pick.ids() }), 'The topics are changed.');
  }
  const timeFields = (d, start, minutes) => {
    const a = dateBox(d), b = h('input', { type: 'time', class: 'ccal-input', value: start });
    const c = h('input', { type: 'number', class: 'ccal-input', min: '15', max: '600', step: '5', value: String(minutes) });
    return { el: h('div', { class: 'ccal-three' }, field('Day', a), field('Start', b), field('Minutes', c)), minutes: c, read: () => ({ date: a.value, start: b.value, minutes: c.value }) };
  };
  function moveForm(x) {
    const time = timeFields(x.date, x.start, x.minutes);
    ask('Move this session', h('div', { class: 'ccal-form' }, h('p', { class: 'ccal-sub' }, `${who(x)}. Now: ${when(x)}`), time.el),
      'Move the session', 'move', () => ({ id: x.id, ...time.read() }), 'The session is moved.');
  }
  function addForm(lost) {
    const t0 = lost && track(lost.track);
    const group = select([['', 'Choose the group', true], ...s.tracks.map((t) => [t.id, `${t.name}, ${t.kind}`])], '');
    const time = timeFields('', lost ? lost.start : '', lost ? lost.minutes : ''), slot = h('div', { class: 'ccal-slot' });
    let pick = null;
    const topics = (kind_, chosen) => { popFits = []; pick = topicList(kind_, chosen, false, lost ? lost.planned : []); slot.replaceChildren(h('p', { class: 'ccal-label' }, 'Topics'), pick.el); fitPopup(); };
    if (lost) topics(t0.kind, lost.planned); else group.addEventListener('change', () => {
      const t = track(Number(group.value));
      time.minutes.value = String(t.minutes);         // this group's usual length
      topics(t.kind, []);
    });
    ask(lost ? 'Add a make-up session' : 'Add a session', h('div', { class: 'ccal-form' },
      lost ? h('p', { class: 'ccal-sub' }, `${who(lost)}. Replaces ${niceDay(lost.date)}.`) : field('Group', group), time.el, slot),
    'Add the session', 'add', () => {
      if (!pick) throw new Error('Choose the group.');
      return { ...(lost ? { makeup_for: lost.id } : { track: group.value }), ...time.read(), topics: pick.ids() };
    }, lost ? 'The make-up session is added.' : 'The session is added.');
  }

  // ── Planned vs actual ──
  function compare() {
    const kinds = ['lecture', 'lab'].filter((k) => s.tracks.some((t) => t.kind === k));
    if (!kinds.includes(kind)) kind = kinds[0];
    const own = s.tracks.filter((t) => t.kind === kind), rows = s.topics.filter((t) => t.kind === kind);
    const sum = (key) => own.reduce((n, t) => n + s.totals[t.id][key], 0);
    const behind = own.filter((t) => s.totals[t.id].behind.length);
    const plans = (t) => [...new Set(own.map((k) => s.compare[k.id][t.id]?.plan).filter(Boolean))].sort();
    const lost = own.filter((t) => s.totals[t.id].unplaced.length);
    const names = (ids) => ids.slice(0, 3).map((t) => `“${topic(t).title}”`).join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '');
    const tile = (label, value, note, tone) => h('div', { class: `ccal-tile ${tone || ''}` }, h('span', {}, label), h('strong', {}, value), h('small', {}, note));
    const lostList = () => h('ul', {}, lost.map((t) => h('li', {}, `${t.name}: ${names(s.totals[t.id].unplaced)}`)));
    const body = h('tbody', {}, rows.map((t) => h('tr', {},
      h('th', { scope: 'row' }, h('span', { class: 'ccal-name', title: t.title }, t.title), h('small', {}, `Week ${t.week}${plans(t).length ? `: ${plans(t).map(nice).join(', ')}` : ''}`)),
      own.map((k) => {
        const [text, tone, notes] = cellText(s.compare[k.id][t.id]);
        return h('td', { 'data-label': k.name }, h('span', { class: `ccal-mark is-${tone || 'none'}` }, text), notes.map((n) => h('small', {}, n)));
      }))));
    const box = h('div', { class: 'ccal-fit' }, h('table', { class: 'ccal-table is-compare' }, h('caption', { class: 'ccal-hide' }, `${kind === 'lab' ? 'Lab' : 'Lecture'} topics: the planned day, and the day each group finished`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Planned topic'), own.map((t) => h('th', { scope: 'col' }, t.name)))), body));
    const now = s.week_mondays.filter((d) => d <= today()).length, turn = pages('compare-' + kind, box, () => [...body.children], 'Topic', 'Topics');
    openAt['compare-' + kind] ??= Math.max(0, rows.findIndex((t) => t.week >= now));       // open at this week
    fits.push(turn.show);
    return [
      h('div', { class: 'ccal-row' }, h('h2', { class: 'ccal-title is-tab' }, 'Planned vs actual'),
        h('div', { class: 'ccal-group is-end' }, turn.el, kinds.length > 1 ? select(kinds.map((k) => [k, k === 'lab' ? 'Labs' : 'Lectures']), kind, { 'aria-label': 'Show', onchange: (e) => { kind = e.target.value; draw(); } }) : null)),
      h('div', { class: 'ccal-tiles' },
        tile('Held', String(sum('held')), `${sum('coming')} still to come`), tile('Cancelled', String(sum('cancelled')), `${sum('made_up')} made up`),
        tile('To confirm', String(sum('to_confirm')), sum('to_confirm') ? 'Not counted as behind' : 'All sessions are logged'),
        tile('Behind the plan', behind.length ? behind.map((t) => t.name).join(', ') : 'No group', behind.length ? behind.map((t) => plural(s.totals[t.id].behind.length, 'topic')).join(', ') : 'By today’s date', behind.length ? 'is-bad' : '')),
      lost.length ? h('div', { class: 'ccal-warn is-line' }, h('div', {}, h('strong', {}, 'No session is planned for these topics. '), lostList()),
        button('See them', () => popup('Topics with no session', h('p', {}, 'Add a session, or open a coming session and press Change the topics.'), lostList()))) : null,
      box,
    ].filter(Boolean);
  }

  // ── To confirm ──
  function confirm() {
    const all = waiting(), list = all.filter((x) => !only || x.track === Number(only));
    if (!all.length) return h('div', { class: 'ccal-empty' }, h('p', {}, 'Nothing to confirm. Every past session is logged.'));
    const save = button('', () => send('as-planned', { ids: [...picked] }, `${plural(picked.size, 'session')} saved as held.`), 'is-main');
    const every = h('input', { type: 'checkbox', 'aria-label': 'Tick all sessions shown' });
    const boxes = [], able_ = () => boxes.filter((b) => !b.disabled && !b.closest('tr').hidden);      // never a session on another page
    const count = () => {
      save.textContent = picked.size ? `Held as planned: ${plural(picked.size, 'session')}` : 'Held as planned';
      const able = able_();
      every.checked = able.length > 0 && able.every((b) => b.checked);
      every.indeterminate = !every.checked && able.some((b) => b.checked);
    };
    every.addEventListener('change', () => { for (const b of able_()) { b.checked = every.checked; picked[every.checked ? 'add' : 'delete'](Number(b.value)); } count(); });
    const rows = list.map((x) => {
      const box = h('input', { type: 'checkbox', value: String(x.id), checked: picked.has(x.id), disabled: !x.planned.length, 'aria-label': `${who(x)}, ${when(x)}` });
      box.addEventListener('change', () => { picked[box.checked ? 'add' : 'delete'](x.id); count(); });
      boxes.push(box);
      return h('tr', {}, h('td', { class: 'is-tick' }, box), h('td', { 'data-label': 'Session' }, h('strong', {}, niceDay(x.date)), h('small', {}, `${x.start} to ${x.end}`)),
        h('td', { 'data-label': 'Group' }, track(x.track).name, h('small', {}, track(x.track).kind)),
        h('td', { 'data-label': 'Planned topic' }, h('span', { class: 'ccal-name' }, titles(x.planned).join('; ') || 'No topic planned')), h('td', { class: 'is-act' }, button('Something else', () => session(x.id), '', { 'aria-label': `Something else: ${who(x)}, ${niceDay(x.date)}` })));
    });
    const box = h('div', { class: 'ccal-fit' }, h('table', { class: 'ccal-table is-confirm' }, h('thead', {}, h('tr', {}, h('th', { class: 'is-tick' }, every), ['Session', 'Group', 'Planned topic', ''].map((t) => h('th', { scope: 'col' }, t || h('span', { class: 'ccal-hide' }, 'Change'))))), h('tbody', {}, rows)));
    const turn = pages('confirm', box, () => rows, 'Session', 'Sessions', count);
    fits.push(turn.show);
    return [
      h('div', { class: 'ccal-row' }, h('h2', { class: 'ccal-title is-tab' }, 'Past sessions to confirm'), h('div', { class: 'ccal-group is-end' }, turn.el, groupChoice(() => { picked.clear(); openAt.confirm = 0; }), save)),
      h('p', { class: 'ccal-note' }, 'Tick the sessions that went as planned. Use “Something else” for a session that was different or cancelled.'),
      list.length ? box : h('p', { class: 'ccal-note' }, 'This group has nothing to confirm.'),
    ];
  }

  // ── Set-up: one part at a time. The other parts stay on the page, hidden, so nothing that was typed is lost ──
  function steps(parts) {
    if (!parts.some((p) => p.id === part)) part = parts[0].id;
    const choose = (id) => { part = id; mark_(); fit(); };
    const buttons = parts.map((p) => h('button', { type: 'button', class: 'ccal-step', 'data-key': 'part-' + p.id, onclick: () => choose(p.id) }, p.label));
    const mark_ = () => parts.forEach((p, i) => { p.el.hidden = p.id !== part; buttons[i].setAttribute('aria-pressed', String(p.id === part)); });
    mark_();
    return [h('div', { class: 'ccal-steps', role: 'group', 'aria-label': 'Parts of the set-up' }, buttons), parts.map((p) => p.el)].flat();
  }
  /** One part. note: a line above it. rows and names: a list in it that turns pages. */
  function setupPart(id, label, note, inside, rows, names = []) {
    const box = h('div', { class: 'ccal-fit' }, inside), turn = rows ? pages('part-' + id, box, rows, ...names) : null;
    if (turn) fits.push(turn.show);
    return { id, label, el: h('section', { class: 'ccal-part', 'aria-label': label }, h('div', { class: 'ccal-row' }, note ? h('p', { class: 'ccal-note' }, note) : null, turn ? h('div', { class: 'ccal-group is-end' }, turn.el) : null), box) };
  }

  // ── Set-up, before the plan is fixed ──
  function makeDraft() {
    const from = s.setup.saved ? { ...s.setup, tracks: s.tracks, topics: s.topics } : { start: '', weeks: 16, breaks: [], tracks: [], topics: [], ...(s.suggest || {}) };
    const weeks = from.weeks || 16;
    return { start: from.start || '', weeks, breaks: [...(from.breaks || [])], tracks: from.tracks.map((t) => ({ ...t })), rows: weekRows(from.topics, weeks), note: s.setup.saved ? '' : from.note || '' };
  }
  const draftBody = () => ({ start: draft.start, weeks: draft.weeks, breaks: draft.breaks, topics: rowTopics(draft.rows.slice(0, draft.weeks)),
    tracks: draft.tracks.map(({ kind: k, name, weekday: d, start, minutes, teacher }) => ({ kind: k, name, weekday: d, start, minutes, teacher })) });
  const wholeDate = (d) => d >= '2000';      // while the year is typed, the field gives 0002, then 0020
  function mondays() {
    if (!wholeDate(draft.start) || weekday(draft.start) !== 0) return [];
    const out = [];
    for (let d = draft.start; out.length < draft.weeks; d = addDays(d, 7)) if (!draft.breaks.includes(d)) out.push(d);
    return out;
  }
  function setupForm() {
    draft ||= makeDraft();
    const bind = (el, set) => { el.addEventListener('input', () => set(el.value)); return el; };
    const redraw = draw;
    const start = dateBox(draft.start), hint = h('span'), topicRows = h('tbody'), rowOf = [];
    // A browser sends "change" at the first digit of the year, and between the press and the release of a button that is clicked
    // straight after typing. So these two fields change the text around them and never replace a field or a button.
    start.addEventListener('change', () => { draft.start = start.value; refresh(); });
    const weeks = h('input', { type: 'number', class: 'ccal-input', min: '1', max: '30', value: String(draft.weeks) });
    weeks.addEventListener('change', () => {
      draft.weeks = Math.min(30, Math.max(1, Math.round(Number(weeks.value)) || draft.weeks));
      weeks.value = String(draft.weeks);
      refresh();
    });
    const pause = dateBox();
    const timeRow = (t, i) => h('tr', {},
      h('td', { 'data-label': 'Type' }, bind(select([['lecture', 'Lecture'], ['lab', 'Lab']], t.kind, { 'aria-label': 'Type' }), (v) => { t.kind = v; })),
      h('td', { 'data-label': 'Groups' }, bind(h('input', { class: 'ccal-input', value: t.name || '', maxlength: '60', 'aria-label': 'Groups', placeholder: 'Group 1' }), (v) => { t.name = v; })),
      h('td', { 'data-label': 'Day' }, bind(select([['', 'Choose', true], ...DAYS.map((d, n) => [n, d])], t.weekday ?? '', { 'aria-label': 'Day' }), (v) => { t.weekday = Number(v); })),
      h('td', { 'data-label': 'Start' }, bind(h('input', { type: 'time', class: 'ccal-input', value: t.start || '', 'aria-label': 'Start' }), (v) => { t.start = v; })),
      h('td', { 'data-label': 'Minutes' }, bind(h('input', { type: 'number', class: 'ccal-input', min: '15', max: '600', step: '5', value: String(t.minutes || ''), 'aria-label': 'Minutes' }), (v) => { t.minutes = v; })),
      h('td', { 'data-label': 'Teacher' }, bind(h('input', { class: 'ccal-input', value: t.teacher || '', maxlength: '80', 'aria-label': 'Teacher' }), (v) => { t.teacher = v; })),
      h('td', { class: 'is-act' }, button('Remove', () => { draft.tracks.splice(i, 1); redraw(); }, 'is-quiet', { 'aria-label': `Remove ${t.name || 'this weekly time'}` })));
    const topicCell = (row, k) => h('td', { 'data-label': k === 'lab' ? 'Lab' : 'Lecture' }, bind(h('textarea', { class: 'ccal-input', rows: '2', value: row[k].text, 'aria-label': `Week ${row.week}, ${k} topics` }), (v) => { row[k].text = v; }),
      bind(select(TYPES, row[k].type, { 'aria-label': `Week ${row.week}, kind of ${k}` }), (v) => { row[k].type = v; }));
    const weekRow = (row) => {
      const monday = h('small');
      return { monday, el: h('tr', {}, h('th', { scope: 'row' }, String(row.week), monday), topicCell(row, 'lecture'), topicCell(row, 'lab')) };
    };
    function refresh() {
      const dates = mondays();
      hint.textContent = dates.length ? `Week ${draft.weeks} starts on ${nice(dates[dates.length - 1])}.`
        : wholeDate(draft.start) ? `${niceDay(draft.start)} is not a Monday.` : 'Choose the Monday, also when the first class is later that week.';
      while (draft.rows.length < draft.weeks) draft.rows.push({ week: draft.rows.length + 1, lecture: { text: '', type: 'content' }, lab: { text: '', type: 'content' } });
      while (topicRows.children.length > draft.weeks) topicRows.lastChild.remove();
      for (let i = topicRows.children.length; i < draft.weeks; i += 1) topicRows.append((rowOf[i] ||= weekRow(draft.rows[i])).el);
      rowOf.forEach((row, i) => { row.monday.textContent = dates[i] ? nice(dates[i]) : ''; });
    }
    refresh();
    const saveDraft = () => send('setup-save', draftBody(), 'The draft is saved.').then((ok) => { if (ok) { draft = null; draw(); } });
    const fix = () => {
      const body = draftBody();
      const p = popup('Fix the plan?', h('p', {}, `This makes the sessions of ${plural(body.weeks, 'week')} for ${plural(body.tracks.length, 'weekly time')} with ${plural(body.topics.length, 'topic')}.`),
        h('p', {}, 'The plan then stays as the original, so later changes can be compared with it. You can come back to this set-up until the first session is logged.'));
      p.error.before(h('div', { class: 'ccal-foot' }, button('Fix the plan', async () => {
        p.clear();
        if (!await send('setup-save', body, '', p.fail)) return;
        // The form stays on the page when the plan is refused, so its draft is dropped only afterwards.
        if (await send('setup-fix', {}, 'The plan is fixed and the sessions are made.', p.fail)) { draft = null; p.box.close(); tab = waiting().length ? 'confirm' : 'calendar'; draw(); }
      }, 'is-main'), button('Back', () => p.box.close(), 'is-quiet')));
    };
    const add = (kind_, minutes) => () => { draft.tracks.push({ kind: kind_, name: '', start: '', minutes, teacher: '' }); openAt['part-times'] = draft.tracks.length - 1; redraw(); };
    const times = h('tbody', {}, draft.tracks.map(timeRow));
    return [
      h('div', { class: 'ccal-row' }, h('h2', { class: 'ccal-title is-tab' }, 'Set-up'), h('div', { class: 'ccal-group is-end' }, button('Save the draft', saveDraft), button('Fix the plan', fix, 'is-main'))),
      ...steps([
        setupPart('weeks', 'Weeks', '', [draft.note ? h('p', { class: 'ccal-warn' }, draft.note) : null, h('div', { class: 'ccal-three' }, field('Monday of week 1', start, hint),
          field('Number of weeks', weeks), field('Week off (optional)', pause, 'Usually empty. For a week with no class, choose a day in it and press Add.', button('Add', () => {
            if (!pause.value) { say('No week was added. If every week has classes, leave this empty and go on to Weekly times.'); return; }
            const m = mondayOf(pause.value);
            if (!draft.breaks.includes(m)) draft.breaks = [...draft.breaks, m].sort();
            say('');
            redraw();
          }, '', { 'aria-label': 'Add this week off' }))),
        draft.breaks.length ? h('div', { class: 'ccal-chips' }, h('span', {}, 'No teaching:'), draft.breaks.map((b) => h('span', { class: 'ccal-chip' }, `${nice(b)} to ${nice(addDays(b, 6))}`, button('Remove', () => { draft.breaks = draft.breaks.filter((x) => x !== b); redraw(); }, 'is-quiet', { 'aria-label': `Remove the week of ${nice(b)}` })))) : null]),
        setupPart('times', 'Weekly times', [h('span', { class: 'ccal-long' }, 'One row for each class you teach every week. Groups that sit together share one row. '), button('Add a lecture', add('lecture', 60)), ' ', button('Add a lab', add('lab', 120))],
          draft.tracks.length ? h('table', { class: 'ccal-table is-times' }, h('thead', {}, h('tr', {}, ['Type', 'Groups', 'Day', 'Start', 'Minutes', 'Teacher', ''].map((t) => h('th', { scope: 'col' }, t || h('span', { class: 'ccal-hide' }, 'Remove'))))), times) : null,
          () => [...times.children], ['Weekly time', 'Weekly times']),
        daysOff(),
        setupPart('topics', 'Topics', ['One topic on each line. ', h('span', { class: 'ccal-word' }, 'A week with no lecture or lab topic gets no lecture or lab session.')],
          h('table', { class: 'ccal-table is-topics is-form' }, h('thead', {}, h('tr', {}, ['Week', 'Lecture', 'Lab'].map((t) => h('th', { scope: 'col' }, t)))), topicRows), () => [...topicRows.children], ['Week', 'Weeks']),
      ]),
    ];
  }

  function daysOff() {
    const add = () => {
      const first = dateBox(), last = dateBox(), name = h('input', { class: 'ccal-input', maxlength: '80' });
      const hit = h('p', { class: 'ccal-note', 'aria-live': 'polite' });
      const show = () => {
        const a = first.value, b = last.value || a;
        const list = a ? s.sessions.filter((x) => (x.state === 'planned' || x.state === 'to_confirm') && a <= x.date && x.date <= b) : [];
        hit.textContent = !a || !fixed() ? '' : list.length ? `Cancels ${plural(list.length, 'session')}: ${list.map((x) => `${track(x.track).name} on ${nice(x.date)}`).join(', ')}.` : 'No session on these days.';
      };
      first.addEventListener('change', show);
      last.addEventListener('change', show);
      ask('Add a day off', h('div', { class: 'ccal-form' }, field('Name', name, 'For example the name of the holiday'), h('div', { class: 'ccal-three' }, field('First day', first), field('Last day', last, 'Leave empty for one day')), hit),
        'Add the day off', 'dayoff-add', () => ({ name: name.value, first: first.value, last: last.value }), 'The day off is added.');
    };
    return setupPart('off', 'Days off', '',
      h('div', { class: 'ccal-chips' }, button('Add a day off', add), s.days_off.map((o) => h('span', { class: 'ccal-chip' }, `${o.name}: ${nice(o.first)}${o.last !== o.first ? ` to ${nice(o.last)}` : ''}`,
        button('Remove', () => ask('Remove this day off?', h('p', {}, `${o.name}. Its cancelled sessions are planned again, except those with a make-up session.`), 'Remove the day off', 'dayoff-remove', () => ({ id: o.id }), 'The day off is removed.', 'is-danger'), 'is-quiet', { 'aria-label': `Remove ${o.name}` }))),
      s.days_off.length ? null : h('span', { class: 'ccal-note' }, 'None yet.')));
  }

  // ── Set-up, after the plan is fixed ──
  function setupFixed() {
    const change = (t) => {
      const from = dateBox(), d = select(DAYS.map((x, n) => [n, x]), t.weekday), b = h('input', { type: 'time', class: 'ccal-input', value: t.start });
      const m = h('input', { type: 'number', class: 'ccal-input', min: '15', max: '600', step: '5', value: String(t.minutes) }), teacher = h('input', { class: 'ccal-input', value: t.teacher, maxlength: '80' });
      ask(`New time: ${t.name}, ${t.kind}`, h('div', { class: 'ccal-form' }, field('From', from, 'Sessions before this day, and sessions already logged or moved, keep their time.'),
        h('div', { class: 'ccal-three' }, field('Day', d), field('Start', b), field('Minutes', m)), field('Teacher', teacher)),
      'Change the time', 'track-time', () => ({ id: t.id, from: from.value, weekday: d.value, start: b.value, minutes: m.value, teacher: teacher.value }), 'The weekly time is changed.');
    };
    const rename = (t) => {
      const title = h('input', { class: 'ccal-input', value: t.title, maxlength: '200' });
      ask('Rename this topic', h('div', { class: 'ccal-form' }, field('Title', title)), 'Save the title', 'topic-rename', () => ({ id: t.id, title: title.value }), 'The topic is renamed.');
    };
    const weeks = Array.from({ length: s.setup.weeks }, (_, i) => i + 1);
    const names = (w, k) => s.topics.filter((t) => t.week === w && t.kind === k).map((t) => h('span', { class: 'ccal-line' }, h('span', { class: 'ccal-name', title: t.title }, t.title), button('Rename', () => rename(t), 'is-quiet', { 'aria-label': `Rename ${t.title}` })));
    const times = h('tbody', {}, s.tracks.map((t) => h('tr', {}, h('td', { 'data-label': 'Groups' }, t.name, h('small', {}, t.kind)), h('td', { 'data-label': 'Time' }, `${DAYS[t.weekday]}, ${t.start}`, h('small', {}, `${t.minutes} minutes`)),
      h('td', { 'data-label': 'Teacher' }, t.teacher || 'Not given'), h('td', { class: 'is-act' }, button('Change the time', () => change(t), '', { 'aria-label': `Change the time of ${t.name}, ${t.kind}` })))));
    const topics = h('tbody', {}, weeks.map((w) => h('tr', {}, h('th', { scope: 'row' }, String(w), h('small', {}, nice(s.week_mondays[w - 1]))), h('td', { 'data-label': 'Lecture' }, names(w, 'lecture')), h('td', { 'data-label': 'Lab' }, names(w, 'lab')))));
    return [
      h('div', { class: 'ccal-row' }, h('h2', { class: 'ccal-title is-tab' }, 'Set-up'), h('div', { class: 'ccal-group is-end' }, s.logged ? null : button('Correct the set-up', () => ask('Correct the set-up?',
        h('p', {}, 'The sessions are made again when you fix the plan. Nothing is logged yet, so nothing is lost.'), 'Correct the set-up', 'setup-reopen', () => { draft = null; return {}; }, 'You can change the set-up again.')))),
      ...steps([
        setupPart('times', 'Weekly times', [`Week 1 starts on ${niceDay(s.setup.start)}. The original plan was fixed on ${nice(s.setup.fixed_at)}`, s.logged ? ' and stays as it is, because sessions are logged.' : '.'],
          h('table', { class: 'ccal-table is-fixed' }, h('thead', {}, h('tr', {}, ['Groups', 'Time', 'Teacher', ''].map((t) => h('th', { scope: 'col' }, t || h('span', { class: 'ccal-hide' }, 'Change'))))), times), () => [...times.children], ['Weekly time', 'Weekly times']),
        daysOff(),
        setupPart('topics', 'Topics', '', h('table', { class: 'ccal-table is-topics' }, h('thead', {}, h('tr', {}, ['Week', 'Lecture', 'Lab'].map((t) => h('th', { scope: 'col' }, t)))), topics), () => [...topics.children], ['Week', 'Weeks']),
      ]),
    ];
  }

  load();
  return () => { gone = true; watch?.disconnect(); window.removeEventListener('resize', resized); root.replaceChildren(); };
}
