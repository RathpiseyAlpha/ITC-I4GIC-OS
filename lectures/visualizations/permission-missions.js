/* The nine missions of the Permission Playground: their texts and hints (used on the public page and in the class room),
   and, for the public page, the folder and the checks. In the class room the folder and the checks come from the server
   (server/practice/playgrounds/permissions.py): fixture(), checks(), may() and checkAnswer() here do the same as there,
   and tools/test_permissions.cjs compares them. Change both files together. */
(function (root) {
  'use strict';
  const FOLDER = '~/practice/play-permissions';
  const WORDS = ['maple', 'river', 'cloud', 'stone', 'tiger', 'lemon', 'ocean', 'panda', 'candle', 'garden', 'pencil', 'rocket',
    'forest', 'silver', 'bridge', 'market', 'comet', 'harbor', 'violet', 'falcon', 'meadow', 'copper', 'glacier', 'orchid'];
  const PEOPLE = { u: 'Dara', g: 'Sokha', o: 'Vanna' };
  const oct = m => (m & 0o7777).toString(8).padStart(3, '0');
  const rwx = m => 'rwxrwxrwx'.split('').map((c, i) => m >> (8 - i) & 1 ? c : '-').join('');

  /* ---------- personal values (public page: random ones; the class room gets them from the server) ---------- */
  function values(rand) {
    rand = rand || Math.random;
    const one = l => l[Math.floor(rand() * l.length)];
    const some = (l, n) => { l = l.slice(); const out = []; while (out.length < n) out.push(l.splice(Math.floor(rand() * l.length), 1)[0]); return out; };
    const w = some(WORDS, 9), plain = some([0o640, 0o644, 0o660, 0o664, 0o604, 0o440], 2), goal = some([0o640, 0o644, 0o660, 0o664, 0o440], 2);
    return {
      read: [['letter.txt', plain[0]], ['timetable.txt', plain[1]], ['tool.sh', one([0o755, 0o750, 0o700, 0o711, 0o754])]],
      numbers: [['diary.txt', 0o600], ['notice.txt', goal[0]], ['scores.txt', goal[1]]],
      run: w[0], owner: w[1], doors: { window: [w[2], w[3]], tunnel: [w[4], w[5]] }, kernel: kernel(one, some),
      delete: { old: w[6], keep: w[7] }, umask: one([0o077, 0o027]), audit: audit(one, some)
    };
  }
  function may(k, who, act, what) {
    const bits = n => k[n] >> { u: 6, g: 3, o: 0 }[who] & 7, way = what === 'key' ? ['class', 'vault'] : ['class'];
    if (way.some(d => !(bits(d) & 1))) return false;
    if (act === 'delete') return !!(bits(way[way.length - 1]) & 2);
    return !!(bits(what) & { read: 4, list: 4, write: 2, run: 1 }[act]);
  }
  const ASK = [['read', 'plan'], ['write', 'plan'], ['read', 'quiz'], ['write', 'quiz'], ['run', 'start'], ['read', 'key'], ['write', 'key'], ['delete', 'key'], ['delete', 'plan'], ['list', 'vault']];
  function kernel(one, some) {
    for (;;) {
      const k = { class: one([0o755, 0o775]), plan: one([0o640, 0o644, 0o664]), quiz: one([0o604, 0o606]), start: one([0o755, 0o750, 0o744]), vault: one([0o750, 0o770, 0o710]), key: one([0o644, 0o444, 0o666]) };
      let ask = [['g', 'read', 'quiz'], ['o', 'read', 'key'], [one(['u', 'g']), 'delete', 'key']];
      const rest = ['u', 'g', 'o'].flatMap(w => ASK.map(a => [w, ...a])).filter(q => !ask.some(a => a.join() === q.join()));
      for (const q of some(rest, rest.length)) if (ask.length < 6 && ask.slice(3).every(a => a.slice(1).join() !== q.slice(1).join())) ask.push(q);
      ask = some(ask, 6);
      const n = ask.filter(q => may(k, ...q)).length;
      if (n >= 2 && n <= 4) return Object.assign(k, { ask });
    }
  }
  function audit(one, some) {
    const names = some(WORDS, WORDS.length), files = [];
    for (const [dir, ext, n] of [['docs', 'txt', 6], ['web', 'html', 5], ['web/img', 'png', 5], ['data', 'csv', 4], ['tools', 'sh', 3]])
      for (let i = 0; i < n; i++) files.push([dir + '/' + names.pop() + '.' + ext, ext === 'sh' ? 0o755 : one([0o644, 0o640, 0o664, 0o600]), false]);
    for (const d of some(['docs', 'web', 'data', 'tools'], 2).concat('web/img')) one(files.filter(f => f[0].replace(/\/[^/]*$/, '') === d))[2] = true;
    const open = one(['docs', 'data']);
    return { files, dirs: ['data', 'docs', 'tools', 'web', 'web/img'].map(d => [d, 0o755, d === open]) };
  }
  function pub(v) {
    return { read: v.read.map(f => f[0]), numbers: v.numbers, doors: { window: v.doors.window[0], tunnel: v.doors.tunnel[0] }, kernel: v.kernel, delete: v.delete, umask: v.umask,
      audit: { files: v.audit.files.filter(f => f[2]).length, dirs: v.audit.dirs.filter(d => d[2]).length } };
  }

  /* ---------- the folder ---------- */
  const START = 'Permission Playground\n\nEach mission has its own folder here: 1-read, 2-numbers, 3-run ...\nMission 6 has no folder: it is on the page.\n\n' +
    'Everything in here is yours, so chmod works without sudo.\nBroke something? Press "Reset the folder" on the page.\n';
  function fixture(v) {
    const f = { 'START.txt': { t: START, m: 0o644 } };
    v.read.forEach(([n, m]) => { f['1-read/' + n] = { t: n.endsWith('.sh') ? '#!/bin/bash\necho tool\n' : 'Read my badge with ls -l.\n', m }; });
    v.numbers.forEach(([n], i) => { f['2-numbers/' + n] = { t: n.split('.')[0] + '\n', m: i ? 0o600 : 0o666 }; });
    f['3-run/hello.sh'] = { t: '#!/bin/bash\necho "Hello! I am a program now."\necho "' + v.run + '" > "$(dirname "$0")/ran.txt"\n', m: 0o644 };
    f['4-owner/locked.txt'] = { t: v.owner + '\n', m: 0o044 };
    for (const d of ['window', 'tunnel']) f['5-doors/' + d + '/' + v.doors[d][0] + '.txt'] = { t: v.doors[d][1] + '\n', m: 0o644 };
    f['7-delete/shelf/' + v.delete.old + '.txt'] = { t: 'old and useless\n', m: 0o444 };
    f['7-delete/shelf/' + v.delete.keep + '.txt'] = { t: 'still needed\n', m: 0o444 };
    v.audit.files.forEach(([p, m, bad]) => { f['9-audit/' + p] = { t: p.split('/').pop() + '\n', m: m | (bad ? 2 : 0) }; });
    const modes = { '5-doors/window': 0o444, '5-doors/tunnel': 0o111, '7-delete/shelf': 0o555 };
    v.audit.dirs.forEach(([p, m, bad]) => { modes['9-audit/' + p] = m | (bad ? 2 : 0); });
    return { dirs: ['8-umask'], files: f, modes };
  }
  /* The same folder as a tree for PermSim (folders that are not in modes are 755). */
  function tree(v) {
    const fx = fixture(v), top = { d: {} };
    const dir = p => p.split('/').filter(Boolean).reduce((n, k) => n.d[k] = n.d[k] || { d: {}, m: 0o755 }, top);
    fx.dirs.forEach(dir);
    for (const p in fx.files) { const i = p.lastIndexOf('/'); dir(p.slice(0, Math.max(0, i))).d[p.slice(i + 1)] = { t: fx.files[p].t, m: fx.files[p].m }; }
    for (const p in fx.modes) dir(p).m = fx.modes[p];
    return top.d;
  }

  /* The public page's little Linux: you own the folder, Sokha is in its group, Vanna is not. */
  const HOME = '/home/student', TOP = HOME + '/practice/play-permissions';
  const room = v => new root.PermSim({ users: { student: ['class'], sokha: ['class'], vanna: ['guests'] }, user: 'student', home: { student: HOME, sokha: '/home/sokha', vanna: '/home/vanna' }, cwd: TOP,
    tree: { home: { d: { student: { u: 'student', g: 'class', d: { practice: { d: { 'play-permissions': { d: tree(v) } } } } }, sokha: { u: 'sokha', g: 'class', m: 0o750, d: {} }, vanna: { u: 'vanna', g: 'guests', m: 0o750, d: {} } } }, tmp: { m: 0o1777, d: {} } } });

  /* ---------- the checks (entries: [{p, t, m, c}], as the collector or PermSim.snapshot() gives them) ---------- */
  function checks(entries, v) {
    const by = {}, out = []; entries.forEach(e => { by[e.p] = e; });
    const ck = (id, label, ok, why) => out.push({ id, label, ok: !!ok, why: ok ? '' : why || '' });
    const modeIs = (id, label, p, want, extra) => { const e = by[p]; ck(id, label, e && e.m === want, !e ? p + ' is missing' : p + ' is ' + oct(e.m) + ' (' + rwx(e.m) + ') now' + (extra || '')); };
    const wordIn = (id, label, p, want) => { const e = by[p]; ck(id, label, e && e.t === 'f' && (e.c || '').trim() === want, !e ? 'there is no ' + p + ' yet' : p + ' does not hold the word'); };
    v.numbers.forEach(([n, m], i) => modeIs('numbers-' + (i + 1), n + ' follows its rule', '2-numbers/' + n, m));
    let e = by['3-run/hello.sh']; const m = e ? e.m : 0;
    ck('run-x', 'hello.sh: only you may run it', e && m === 0o744, !e ? '3-run/hello.sh is missing' : !(m & 0o100) ? 'you may not run it yet' : m & 0o011 ? 'the group or others may run it too: give x to the owner only' :
      oct(m) + ': add x for the owner and change nothing else (it started as 644)');
    wordIn('run-ran', 'It ran and wrote ran.txt', '3-run/ran.txt', v.run);
    modeIs('owner-r', 'You may read locked.txt again, and nothing else changed', '4-owner/locked.txt', 0o444, ': add r for the owner only (it started as 044)');
    wordIn('owner-word', 'word.txt holds the word from locked.txt', '4-owner/word.txt', v.owner);
    wordIn('doors-tunnel', 'tunnel.txt holds the word from the tunnel', '5-doors/tunnel.txt', v.doors.tunnel[1]);
    modeIs('doors-dark', 'The tunnel is still --x--x--x', '5-doors/tunnel', 0o111, ': this door needs no change');
    modeIs('doors-x', 'The window got the one missing right, for you only', '5-doors/window', 0o544, ' (it started as 444)');
    wordIn('doors-window', 'window.txt holds the word from the window', '5-doors/window.txt', v.doors.window[1]);
    const old = '7-delete/shelf/' + v.delete.old + '.txt', keep = '7-delete/shelf/' + v.delete.keep + '.txt', shelf = by['7-delete/shelf'];
    ck('delete-gone', v.delete.old + '.txt is gone', shelf && !by[old], shelf ? old + ' is still there' : 'the shelf is gone');
    e = by[keep];
    ck('delete-kept', v.delete.keep + '.txt is untouched', e && e.m === 0o444 && (e.c || '').trim() === 'still needed', !e ? keep + ' is gone: reset the folder and try again' : keep + ' changed: it should be 444, with its text');
    modeIs('delete-back', 'The shelf is closed again (555)', '7-delete/shelf', 0o555, ': close it when you are done');
    for (const [id, p, base] of [['umask-dir', '8-umask/vault', 0o777], ['umask-file', '8-umask/vault/key.txt', 0o666]]) {
      const kind = base === 0o777 ? 'folder' : 'file', right = by[p] && by[p].t === kind[0].replace('f', kind === 'folder' ? 'd' : 'f');
      ck(id, p.slice(8) + ' was born with the right mode', right && by[p].m === (base & ~v.umask), !right ? 'there is no ' + kind + ' ' + p : 'it is ' + oct(by[p].m) + ' now: remove the vault, set the umask, then make both again');
    }
    const items = v.audit.dirs.concat(v.audit.files).map(([p, x]) => ['9-audit/' + p, x]), lost = items.filter(([p]) => !by[p]), left = items.filter(([p]) => by[p] && by[p].m & 2), other = items.filter(([p, x]) => by[p] && (by[p].m & ~2) !== x);
    ck('audit-closed', 'Others can write nowhere', !left.length && !lost.length, left.length ? 'others can still write to ' + left.length + ' of the files and folders' : lost.length ? lost[0][0] + ' is missing' : '');
    ck('audit-kept', 'Every other permission is as it was', !other.length && !lost.length, other.length ? other[0][0] + ' lost or got something else: take away only the w of others' : lost.length ? lost[0][0] + ' is missing: reset the folder' : '');
    return out;
  }
  function checkAnswer(mid, v, a) {
    if (mid === 'read') {
      const marks = v.read.map(([, m], i) => String(a[i]).trim().replace(/^0+/, '').padStart(3, '0') === oct(m)), bad = marks.filter(x => !x).length;
      return { ok: !bad, msg: bad ? bad + ' of 3 ' + (bad === 1 ? 'is' : 'are') + ' not right. Take one triad at a time: r is 4, w is 2, x is 1.' : 'All three are right.', marks };
    }
    const bad = v.kernel.ask.filter((q, i) => (a[i] === 'yes') !== may(v.kernel, ...q)).length;
    return { ok: !bad, msg: bad ? bad + ' of 6 ' + (bad === 1 ? 'is' : 'are') + ' not right. Check the folders on the way first, then find the one triad that counts.' : 'You decide like the kernel.', marks: null };
  }

  /* ---------- the texts. `code` and **bold** are marked up by the page; v is pub(values) ---------- */
  const RULE = {
    0o600: 'Only you may read it and change it.', 0o640: 'You read and change it. Your group only reads it. Others get nothing.',
    0o644: 'You read and change it. Everybody else only reads it.', 0o660: 'You and your group read and change it. Others get nothing.',
    0o664: 'You and your group read and change it. Others only read it.', 0o440: 'You and your group read it. Nobody changes it, not even you. Others get nothing.'
  };
  const LIST = [
    { id: 'read', n: 1, title: 'Read the badge', xp: 10, kind: 'answer', skill: 'ls -l',
      goal: 'Every file wears a badge that says who may do what. Read three badges and write each one as a number.',
      idea: 'After the first letter come three triads: the **owner**, the **group**, **others**. In each triad `r` is 4, `w` is 2 and `x` is 1. Add them up.',
      example: { title: 'Example: another file', pre: '-rwxr-x--x  1 you class  40 hello\n rwx = 4+2+1 = 7\n    r-x = 4+0+1 = 5\n       --x = 0+0+1 = 1      so: 751' },
      steps: () => ['Go to the first folder and look: <pre>cd ' + FOLDER + '/1-read\nls -l</pre>', 'Turn each badge into three digits.', 'Type the three numbers below and press **Check**.'],
      hints: () => ['The very first character is the type: `-` a file, `d` a folder. The badge is the nine characters after it.', 'Cut the nine characters into three groups of three. A dash counts 0.', '`rw-` is 6, `r--` is 4, `r-x` is 5, `rwx` is 7, `--x` is 1, `---` is 0.'],
      after: 'You can check yourself any time: `stat -c "%a %n" *` prints the numbers.' },
    { id: 'numbers', n: 2, title: 'Set it with numbers', xp: 10, kind: 'terminal', skill: 'chmod 640',
      goal: 'Three files need new badges. Each has a rule in words: turn it into a number and set it.',
      idea: '`chmod` changes the badge. With a number you set all nine letters at once: one digit for the owner, one for the group, one for others.',
      example: { title: 'Example: “You read, change and run it. Others and the group only read it.”', pre: 'owner rwx = 7   group r-- = 4   others r-- = 4\n$ chmod 744 tool.sh' },
      steps: v => ['Go there and look first: <pre>cd ' + FOLDER + '/2-numbers\nls -l</pre>',
        'Give each file its rule:<ul>' + v.numbers.map(([n, m]) => '<li>`' + n + '`: ' + RULE[m] + '</li>').join('') + '</ul>', 'Look again with `ls -l`, then press **Check**.'],
      hints: v => ['Write the rule as nine letters first, then as three digits. “Reads and changes” is `rw-`.', '`rw-` is 6, `r--` is 4, nothing is 0. So “you read and change, nobody else” is 600.', v.numbers.map(([n, m]) => '`' + n + '`: `' + rwx(m) + '`').join(', ') + '.'],
      after: 'No sudo was needed: the owner of a file may always change its mode. `chown` is different. Try `chown root notice.txt` and read the answer.' },
    { id: 'run', n: 3, title: 'Make it run', xp: 10, kind: 'terminal', skill: 'chmod u+x',
      goal: '`hello.sh` is a program, but Linux refuses to start it. Give **only yourself** the right to run it, then run it.',
      idea: 'With letters you change only what you name: who (`u` owner, `g` group, `o` others), then `+` or `-`, then the right. The rest stays as it is.',
      example: { title: 'Example: take w away from the group', pre: '$ chmod g-w plan.txt' },
      steps: () => ['Try it first, and read the error: <pre>cd ' + FOLDER + '/3-run\n./hello.sh</pre>', 'Add the one missing right, for the owner only.', 'Run it again: `./hello.sh`. It writes a word into `ran.txt`.', 'Press **Check**.'],
      hints: () => ['`ls -l hello.sh` shows `rw-` for you. Which letter lets a program run?', 'The form is `chmod WHO+RIGHT FILE`. The owner is `u` (user).', '`chmod u+x hello.sh`, then `./hello.sh`.'],
      after: '`chmod +x` without a letter in front gives x to everybody your umask allows. Say who you mean.' },
    { id: 'owner', n: 4, title: 'Locked out of your own file', xp: 10, kind: 'terminal', skill: 'one triad',
      goal: '`locked.txt` is yours, and everybody may read it, except you. Get the word out of it.',
      idea: 'Linux looks at **one** triad only. You are the owner, so only the first triad counts for you, even when the others allow more.',
      steps: () => ['Look at the badge, then try to read it: <pre>cd ' + FOLDER + '/4-owner\nls -l\ncat locked.txt</pre>', 'Say it in one sentence: who may read this file, and why not you?', 'Give the owner `r` back, and change nothing else.', 'Save the word: <pre>cat locked.txt &gt; word.txt</pre>', 'Press **Check**.'],
      hints: () => ['The badge is `----r--r--`. Your triad is the first one: `---`.', 'The owner may always use `chmod`, even with no right to read. Use letters: they leave the other triads alone.', '`chmod u+r locked.txt`, then `cat locked.txt > word.txt`.'],
      after: 'The kernel stops at the first triad that fits: owner, else group, else others. It never adds them up.' },
    { id: 'doors', n: 5, title: 'Two strange doors', xp: 10, kind: 'terminal', skill: 'folders: r and x',
      goal: 'Two folders each hold a file with a word. One is a **window**: you see in, but you cannot enter. One is a dark **tunnel**: you can enter, but you see nothing.',
      idea: 'On a folder the letters mean something else: `r` read the list of names (`ls`), `x` go through to what is inside (`cd`, `cat folder/file`), `w` add and remove names.',
      steps: v => ['Look at the doors themselves: `-d` shows the folder, not what is in it. <pre>cd ' + FOLDER + '/5-doors\nls -ld window tunnel\nls window\nls tunnel</pre>On the server `ls window` also says “cannot access”: it reads the name, but it cannot reach the file.',
        'The tunnel hides its names, but a friend tells you one: `' + v.doors.tunnel + '.txt`. Save its word **without changing the tunnel**: <pre>cat tunnel/' + v.doors.tunnel + '.txt &gt; tunnel.txt</pre>',
        'Now try the window: `cat window/' + v.doors.window + '.txt`. You see the name, but you cannot open it.', 'Give yourself the one missing right on the `window` folder. Then save its word in `window.txt`.', 'Press **Check**.'],
      hints: () => ['`window` is `r--`: you may read the names, and that is all. Which letter means “go through”?', 'Change the folder, not the file in it: `chmod WHO+RIGHT window`. Only you need it.', '`chmod u+x window`, then `cat window/NAME.txt > window.txt`.'],
      after: 'A web server often gets only `x` on a home folder: it can reach the page it knows, but it cannot list your files.' },
    { id: 'kernel', n: 6, title: 'Be the kernel', xp: 10, kind: 'answer', skill: 'who may do what',
      goal: 'Six requests arrive. Say yes or no to each one, exactly as Linux would.',
      idea: 'Two questions, in this order. **1.** The way: every folder on the path needs `x` for this person. **2.** The thing: find the **one** triad that fits this person, and look for the letter. Deleting a file asks the **folder** for `w` and `x`, not the file.',
      steps: () => ['Dara owns everything here. Sokha is in the group `class`. Vanna is not.', 'Answer the six requests, then press **Check**.'],
      hints: () => ['Dara uses the first triad, Sokha the second, Vanna the third. Never two of them.', '`class/vault/key.txt` has two folders on the way: `class` and `vault`. If one has no `x` for this person, the answer is no, whatever the file says.', 'Look at `quiz.txt`: the group’s triad is `---`. Sokha is in the group, so Sokha gets nothing, even though others may read it.'],
      after: 'That is the whole rule. Everything else in this room is this rule, used with care.' },
    { id: 'delete', n: 7, title: 'Who may delete?', xp: 10, kind: 'terminal', skill: 'w on a folder',
      goal: v => 'Remove `' + v.delete.old + '.txt` from the shelf. Leave `' + v.delete.keep + '.txt` alone, and close the shelf again at the end.',
      idea: 'A folder is a list of names. Deleting a file crosses its name off that list, so Linux asks the **folder** for `w`. The badge of the file does not matter.',
      steps: v => ['Look at the shelf and its files, then try: <pre>cd ' + FOLDER + '/7-delete\nls -ld shelf\nls -l shelf\nrm shelf/' + v.delete.old + '.txt</pre>If `rm` asks about a write-protected file, answer `y`.',
        'It fails. Does the file need a new badge, or the shelf? Change the right one, for you only.', 'Remove the file.', 'Close the shelf again, so that it is `r-xr-xr-x` as before. Then press **Check**.'],
      hints: v => ['Giving `w` to the file changes nothing: try it if you like (then put it back to 444).', 'The shelf is `r-xr-xr-x`: nobody may change the list of names. Give yourself `w` on `shelf`.', '`chmod u+w shelf`, `rm shelf/' + v.delete.old + '.txt`, then `chmod u-w shelf`.'],
      after: 'This is why `/tmp` has the sticky bit (`ls -ld /tmp` ends with `t`): everybody may write there, but you may remove only your own files.' },
    { id: 'umask', n: 8, title: 'Born private', xp: 10, kind: 'terminal', skill: 'umask',
      goal: v => v.umask === 0o077 ? 'Make a folder and a file that are private **from birth**: only you get in.' : 'Make a folder and a file that are born with these rights: all for you, reading for your group, nothing for others.',
      idea: 'New files start from 666 and new folders from 777. The `umask` takes rights away before anybody can look. It works in this terminal only, on things made afterwards.',
      example: { title: 'Example: umask 022 takes w from the group and others', pre: 'folder 777 - 022 = 755   rwxr-xr-x\nfile   666 - 022 = 644   rw-r--r--' },
      steps: v => ['See the umask you have now: <pre>cd ' + FOLDER + '/8-umask\numask</pre>', 'Set the umask that takes away ' + (v.umask === 0o077 ? 'everything from the group and others.' : '`w` from the group and everything from others.'),
        'Then make the folder and the file: <pre>mkdir vault\necho secret &gt; vault/key.txt\nls -ld vault vault/key.txt</pre>', 'No `chmod` this time. Press **Check**.'],
      hints: v => ['Each digit of the umask is what you take away: 0 from you, then the group, then others.', v.umask === 0o077 ? 'To take away r, w and x is 4+2+1.' : 'To take away only w is 2. To take away r, w and x is 4+2+1.', '`umask ' + oct(v.umask) + '`. If you made the vault too early: `rm -r vault`, then make it again.'],
      after: 'Your next terminal has the old umask again. With `chmod` afterwards, the file is open to others for a moment; with `umask` it never is.' },
    { id: 'audit', n: 9, title: 'The night audit', xp: 20, kind: 'terminal', boss: true, skill: 'find -perm',
      goal: v => 'A project of 23 files. Somewhere in it, **others can write** to ' + v.audit.files + ' files and ' + v.audit.dirs + ' folder. Find them and close them, without touching any other right.',
      idea: '`find` walks through all folders and keeps what fits a test. `-perm -o=r` means: others have at least `r`.',
      example: { title: 'Example: everything that the group can write to', pre: '$ find . -perm -g=w' },
      steps: () => ['Look at the size of the problem: <pre>cd ' + FOLDER + '/9-audit\nls -lR</pre>', 'Let `find` list everything that others can write to.', 'Take away only that one right, from each of them. Use letters, not numbers: every file has its own badge.', 'Run your `find` again: it should print nothing. Press **Check**.'],
      hints: () => ['Change one letter of who and one of the right in the example: others are `o`, write is `w`.', '`find . -perm -o=w` lists them. One of them is a folder.', 'One by one: `chmod o-w NAME`. Or all at once: `find . -perm -o=w -exec chmod o-w {} +`'],
      after: 'System administrators run this same `find` on real servers. `chmod -R 755 .` would have looked quick, but it opens the private files too.' }
  ];
  /* Mission 6 in words: the request, and the reason for the answer. */
  const ACT = { read: 'read', write: 'change', run: 'run', delete: 'delete', list: 'list the names in' };
  const PATH = { class: 'class', plan: 'class/plan.txt', quiz: 'class/quiz.txt', start: 'class/start.sh', vault: 'class/vault', key: 'class/vault/key.txt' };
  function why(k, [who, act, what]) {
    const tri = n => rwx(k[n]).substr({ u: 0, g: 3, o: 6 }[who], 3), name = PEOPLE[who], cls = { u: 'the owner', g: 'in the group', o: 'one of the others' }[who];
    const way = what === 'key' ? ['class', 'vault'] : ['class'], shut = way.find(d => !tri(d).includes('x')), last = way[way.length - 1];
    if (shut) return name + ' is ' + cls + ': `' + tri(shut) + '` on the folder `' + shut + '` has no x, so the way is closed.';
    if (act === 'delete') return 'Deleting asks the folder `' + last + '`: ' + name + ' has `' + tri(last) + '` there' + (tri(last).includes('w') ? ', with w and x.' : ', without w.');
    return name + ' is ' + cls + ', so only `' + tri(what) + '` counts: ' + (may(k, who, act, what) ? 'it has ' : 'no ') + { read: 'r', list: 'r', write: 'w', run: 'x' }[act] + '.';
  }

  root.PermMissions = { FOLDER, TOP, LIST, room, PEOPLE, PATH, ACT, RULE, values, pub, fixture, tree, checks, checkAnswer, may, why, oct, rwx };
})(typeof window !== 'undefined' ? window : globalThis);
