/* A small Linux for learning permissions: users, groups, a file tree and the commands of Lab 6, in memory only.
   permission-playground.html gives it a terminal, permissions-lesson.html shows its output on the slides, and
   tools/test_permissions.cjs compares it with a real Linux (the real chmod, find, ls and the kernel's own answers).

     const s = new PermSim({ users: {ana: ['ana', 'lab']}, user: 'ana', cwd: '/home/ana', tree: {...} });
     s.run('chmod 640 notes.txt')  ->  { out: 'the text the command printed', code: 0 }
     s.can('ana', '/home/ana/notes.txt', 'r')  ->  { ok, why: 'class' | 'path' | 'missing', cls, at }

   A tree is { name: file or folder }. A file is { m: mode, t: text, u, g }, a folder { m, u, g, d: {...} }.
   The kernel's rule is in one place, bits(): the owner gets the first triad, else a member of the group the second,
   else the third. Only one triad counts, even when another one would allow more. */
(function (root) {
  'use strict';
  const R = 4, W = 2, X = 1;
  const oct = m => (m & 0o7777).toString(8).padStart(3, '0');
  function letters(m, dir) {                       // 0o640 -> -rw-r-----
    const t = n => (n & 4 ? 'r' : '-') + (n & 2 ? 'w' : '-') + (n & 1 ? 'x' : '-');
    let s = (t(m >> 6 & 7) + t(m >> 3 & 7) + t(m & 7)).split('');
    if (m & 0o4000) s[2] = s[2] === 'x' ? 's' : 'S';
    if (m & 0o2000) s[5] = s[5] === 'x' ? 's' : 'S';
    if (m & 0o1000) s[8] = s[8] === 'x' ? 't' : 'T';
    return (dir ? 'd' : '-') + s.join('');
  }

  /* chmod's MODE argument, with the rules of GNU chmod. Without u, g, o or a in front (chmod +x), the umask's bits are
     left alone. A folder keeps its setuid and setgid bits unless the argument names them. */
  function parseMode(spec, cur, dir, umask) {
    const SID = 0o6000;
    if (/^[0-7]+$/.test(spec)) {
      const m = parseInt(spec, 8);
      return m > 0o7777 ? null : dir && spec.length < 5 ? m | (cur & SID) : m;
    }
    let m = cur & 0o7777;
    for (const part of spec.split(',')) {
      const g = /^([ugoa]*)((?:[-+=](?:[ugo]|[rwxXst]*))+)$/.exec(part);
      if (!g) return null;
      const who = (g[1].includes('a') ? 0o7777 : 0) | (g[1].includes('u') ? 0o4700 : 0) | (g[1].includes('g') ? 0o2070 : 0) | (g[1].includes('o') ? 0o1007 : 0);
      for (const a of g[2].match(/[-+=][ugorwxXst]*/g)) {
        const op = a[0], p = a.slice(1); let v = 0;
        if (/^[ugo]$/.test(p)) v = (m >> { u: 6, g: 3, o: 0 }[p] & 7) * 0o111;
        else {
          v = (p.includes('r') ? 0o444 : 0) | (p.includes('w') ? 0o222 : 0) | (p.includes('s') ? SID : 0) | (p.includes('t') ? 0o1000 : 0);
          if (p.includes('x') || (p.includes('X') && (dir || m & 0o111))) v |= 0o111;
        }
        const keep = dir ? SID & ~(who ? who & v : v) : 0;
        v &= (who || ~(umask || 0)) & ~keep;
        if (op === '+') m |= v; else if (op === '-') m &= ~v; else m = (m & ((who ? ~who : 0) | keep)) | v;
      }
    }
    return m & 0o7777;
  }

  const glob = p => new RegExp('^' + p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
  const HELP = [
    'Look      ls -l   ls -ld DIR   ls -a   stat FILE   cat FILE   pwd   id   groups   namei -l PATH',
    'Change    chmod 640 FILE   chmod u+x FILE   chmod -R go-w DIR   umask   umask 077',
    'Files     echo text > FILE   touch   mkdir   cp   mv   rm   rmdir   cd DIR   ./script.sh',
    'Search    find . -perm -o=w   find . -type f -name "*.txt"   grep WORD FILE   (and pipes: | wc -l)',
    'People    whoami   su NAME (try the same thing as another student)   exit',
    'Screen    clear   help'
  ].join('\n');

  class PermSim {
    constructor(o) {
      this.users = o.users; this.user = o.user; this.home = o.home || {}; this.cwd = o.cwd || '/';
      this.umask = o.umask == null ? 0o022 : o.umask; this.date = o.date || 'Dec 14 09:30';
      this.stack = []; this.ask = null; this.last = 0; this.late = '';   // late: errors of a $( ), shown before the command's own output
      const build = (n, u, g) => {
        const r = { u: n.u || u, g: n.g || g, m: n.m == null ? (n.d ? 0o755 : 0o644) : n.m };
        if (n.d) { r.d = {}; for (const k in n.d) r.d[k] = build(n.d[k], r.u, r.g); } else r.t = n.t || '';
        return r;
      };
      this.root = build({ d: o.tree || {}, u: 'root', g: 'root', m: 0o755 }, 'root', 'root');
    }

    /* ---------- the kernel's side ---------- */
    groups(user) { return user === 'root' ? ['root'] : this.users[user] || []; }
    cls(user, n) { return user === n.u ? 'u' : this.groups(user).includes(n.g) ? 'g' : 'o'; }
    bits(user, n) {
      if (user === 'root') return R | W | (n.d || n.m & 0o111 ? X : 0);
      return n.m >> { u: 6, g: 3, o: 0 }[this.cls(user, n)] & 7;
    }
    abs(p, cwd) {
      const home = this.home[this.user] || '/';
      if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
      const out = [];
      for (const x of (p.startsWith('/') ? p : (cwd || this.cwd) + '/' + p).split('/')) { if (!x || x === '.') continue; if (x === '..') out.pop(); else out.push(x); }
      return '/' + out.join('/');
    }
    /* Follow a path as this user: every folder on the way needs x. Gives the node, or the error and where it stopped. */
    walk(user, path) {
      const parts = this.abs(path).split('/').filter(Boolean);
      let n = this.root, at = '/', parent = null, name = '/';
      for (const p of parts) {
        if (!n.d) return { err: 'ENOTDIR', at };
        if (!(this.bits(user, n) & X)) return { err: 'EACCES', at, node: n };
        if (!Object.prototype.hasOwnProperty.call(n.d, p)) return { err: 'ENOENT', at, parent: p === parts[parts.length - 1] ? n : null, name: p };
        parent = n; name = p; n = n.d[p]; at = (at === '/' ? '' : at) + '/' + p;
      }
      return { node: n, parent, name, path: at };
    }
    /* what: r, w or x on the thing itself; "d" to delete it (or make it), which is a right on its folder. */
    can(user, path, what) {
      const w = this.walk(user, path);
      if (w.err === 'EACCES') return { ok: false, why: 'path', at: w.at, cls: this.cls(user, w.node) };
      if (w.err) return { ok: false, why: 'missing', at: w.at };
      if (what === 'd') {
        const p = w.parent, cls = p && this.cls(user, p);
        if (!p || (this.bits(user, p) & (W | X)) !== (W | X)) return { ok: false, why: 'folder', cls };
        if (p.m & 0o1000 && user !== 'root' && user !== p.u && user !== w.node.u) return { ok: false, why: 'sticky', cls };
        return { ok: true, why: 'folder', cls };
      }
      return { ok: !!(this.bits(user, w.node) & { r: R, w: W, x: X }[what]), why: 'class', cls: this.cls(user, w.node) };
    }
    get(path) { const w = this.walk('root', path); return w.err ? null : w.node; }
    /* The tree under a folder as the practice room's collector reports it: [{p, t, m, c}]. */
    snapshot(path) {
      const out = [], go = (n, pre) => { for (const k of Object.keys(n.d).sort()) { const c = n.d[k], p = pre + k; out.push(c.d ? { p, t: 'd', m: c.m } : { p, t: 'f', m: c.m, c: this.collect && !(c.m & 0o400) ? null : c.t }); if (c.d) go(c, p + '/'); } };
      const b = this.get(path); if (b && b.d) go(b, '');
      return out;
    }

    /* ---------- the shell's side ---------- */
    prompt() {
      const h = this.home[this.user] || '/', c = this.cwd;
      return this.user + '@playground:' + (c === h ? '~' : c.startsWith(h + '/') ? '~' + c.slice(h.length) : c) + '$ ';
    }
    run(line) {
      if (this.ask) { const f = this.ask.then; this.ask = null; const r = f(line); this.last = r.code; return r; }
      let r;
      try { r = this.list(line); } catch (e) { if (!(e instanceof Bad)) throw e; r = { out: 'bash: ' + e.message + '\n', code: 2 }; }
      this.last = r.code;
      return r;
    }
    list(line) {
      let out = '', std = '', code = 0, clear = false, skip = false;
      for (const part of splitTop(line)) {
        if (!skip && part.cmd.length) {
          const r = this.pipe(part.cmd); out += this.late + r.out; this.late = ''; std += r.std; code = this.last = r.code;
          if (r.clear) { clear = true; out = ''; }
          if (this.ask) break;
        }
        skip = part.sep === '&&' ? code !== 0 : part.sep === '||' ? code === 0 : false;
      }
      return { out, std, code, clear };
    }
    pipe(toks) {
      const cmds = [[]];
      for (const t of toks) t.op === '|' ? cmds.push([]) : cmds[cmds.length - 1].push(t);
      let input = null, err = '', r = null;
      for (const c of cmds) {
        if (!c.length) throw new Bad("syntax error near unexpected token `|'");
        r = this.one(c, input); err += r.err; input = r.std;
      }
      return { out: cmds.length === 1 ? r.merged : err + input, std: input, code: r.code, clear: r.clear };
    }
    /* One command: expand $NAME, $(...), ~ and * in its words, open its > or >>, then run it. */
    one(toks, input) {
      const words = [], redir = []; let quiet = false;
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (t.op) {
          const f = toks[++i]; if (!f || f.op) throw new Bad("syntax error near unexpected token `newline'");
          const name = this.expand(f)[0] || '';
          if (t.op === '2>') { quiet = quiet || name === '/dev/null'; continue; }
          redir.push({ op: t.op, name });
        } else words.push(...this.expand(t));
      }
      const io = { in: input, std: '', err: '', merged: '' };
      const say = s => { io.std += s; io.merged += s; }, fail = s => { if (!quiet) { io.err += s; io.merged += s; } };
      let sink = null;
      for (const r of redir) {
        if (r.op === '<') { const f = this.open(r.name); if (f.err) { fail('bash: ' + r.name + ': ' + f.err + '\n'); return done(1); } io.in = f.node.t; continue; }
        if (r.name === '/dev/null') { sink = { t: '' }; continue; }
        const f = this.create(r.name);
        if (f.err) { fail('bash: ' + r.name + ': ' + f.err + '\n'); return done(1); }
        if (r.op === '>') f.node.t = '';
        sink = f.node;
      }
      let code = 0, clear = false;
      if (words.length) {
        const name = words[0], fn = COMMANDS[name];
        if (name.includes('/')) code = this.exec(name, words.slice(1), say, fail);
        else if (!fn) { fail(name + ': command not found\n'); code = 127; }
        else { const c = fn.call(this, words.slice(1), say, fail, io); clear = c === 'clear'; code = typeof c === 'number' ? c : 0; }
      }
      if (sink) { sink.t += io.std; io.std = ''; io.merged = io.err; }
      return done(code, clear);
      function done(c, cl) { return { std: io.std, err: io.err, merged: io.merged, code: c, clear: cl }; }
    }
    expand(t) {
      let words = [''], globby = false, any = false;
      for (const s of t.parts) {
        let v = s.v;
        if (s.q !== "'") {
          v = v.replace(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|\$\{?(\w+|\?)\}?/g, (m, sub, name) => {
            if (sub != null) {
              if (this.arg0 && /^dirname "?\$0"?$/.test(sub.trim())) return this.arg0;
              const r = this.list(sub); this.late += r.out === r.std ? '' : r.out.split('\n').filter(l => l && !r.std.split('\n').includes(l)).map(l => l + '\n').join('');
              return r.std.replace(/\n+$/, '');
            }
            return { USER: this.user, HOME: this.home[this.user] || '/', PWD: this.cwd, '?': '' + this.last, 0: this.arg0 || 'bash' }[name] || '';
          });
        }
        if (s.q) { any = true; words[words.length - 1] += v; continue; }
        if (words.length === 1 && !words[0] && (v === '~' || v.startsWith('~/'))) v = (this.home[this.user] || '/') + v.slice(1);
        if (/[*?]/.test(s.v)) globby = true;
        const bits = v.split(/\s+/); words[words.length - 1] += bits[0]; words.push(...bits.slice(1));
      }
      if (!any) words = words.filter(Boolean);
      return globby ? words.flatMap(w => /[*?]/.test(w) ? this.globs(w) : [w]) : words;
    }
    globs(w) {
      const abs = w.startsWith('/'), segs = w.split('/').filter(Boolean);
      let found = [abs ? '/' : ''];
      segs.forEach(seg => {
        found = found.flatMap(base => {
          const f = this.walk(this.user, base || '.'); if (f.err || !f.node.d) return [];
          const join = k => base === '/' ? '/' + k : base ? base + '/' + k : k;
          if (!/[*?]/.test(seg)) return this.walk(this.user, join(seg)).err ? [] : [join(seg)];
          if (!(this.bits(this.user, f.node) & R)) return [];
          return Object.keys(f.node.d).filter(k => glob(seg).test(k) && (seg[0] === '.' || k[0] !== '.')).sort(byName).map(join);
        });
      });
      return found.length ? found : [w];
    }
    open(name) {
      const w = this.walk(this.user, name);
      if (w.err) return { err: MSG[w.err] };
      if (!(this.bits(this.user, w.node) & R)) return { err: MSG.EACCES };
      if (w.node.d) return { err: 'Is a directory' };
      return { node: w.node };
    }
    create(name) {
      const w = this.walk(this.user, name);
      if (w.node && !w.err) {
        if (w.node.d) return { err: 'Is a directory' };
        return this.bits(this.user, w.node) & W ? { node: w.node } : { err: MSG.EACCES };
      }
      if (w.err !== 'ENOENT' || !w.parent) return { err: MSG[w.err] };
      return this.add(w.parent, w.name, { t: '', m: 0o666 & ~this.umask });
    }
    add(dir, name, node) {
      if ((this.bits(this.user, dir) & (W | X)) !== (W | X)) return { err: MSG.EACCES };
      node.u = this.user; node.g = dir.m & 0o2000 ? dir.g : this.groups(this.user)[0];
      if (node.d && dir.m & 0o2000) node.m |= 0o2000;
      dir.d[name] = node;
      return { node, made: true };
    }
    exec(name, args, say, fail) {
      const w = this.walk(this.user, name);
      if (w.err) { fail('bash: ' + name + ': ' + MSG[w.err] + '\n'); return w.err === 'ENOENT' ? 127 : 126; }
      if (w.node.d) { fail('bash: ' + name + ': Is a directory\n'); return 126; }
      if (!(this.bits(this.user, w.node) & X)) { fail('bash: ' + name + ': Permission denied\n'); return 126; }
      if (!(this.bits(this.user, w.node) & R)) { fail('bash: ' + name + ': Permission denied\n'); return 126; }   // a script is read by its shell
      return this.script(name, w.node, say);
    }
    script(name, node, say) {
      const old = this.arg0, cwd = this.cwd; let code = 0;
      this.arg0 = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) || '/' : '.';
      for (const line of node.t.split('\n')) { if (!line.trim() || line.trim()[0] === '#') continue; const r = this.list(line); say(r.out); code = r.code; }
      this.arg0 = old; this.cwd = cwd;
      return code;
    }
  }
  class Bad extends Error {}

  const MSG = { ENOENT: 'No such file or directory', EACCES: 'Permission denied', ENOTDIR: 'Not a directory' };
  const byName = (a, b) => { const x = a.replace(/^\W+/, '').toLowerCase(), y = b.replace(/^\W+/, '').toLowerCase(); return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; };

  function subEnd(line, i) {                        // the end of a $( ... ) that starts at i
    let d = 0; for (let j = i + 1; j < line.length; j++) { if (line[j] === '(') d++; if (line[j] === ')' && !--d) return j + 1; }
    throw new Bad('unexpected EOF while looking for matching `)\'');
  }
  /* Words, quotes and operators of a line; then the line cut at ; && || (each part a list of words and | > >> 2> <). */
  function splitTop(line) {
    const toks = []; let i = 0, cur = null;
    const part = (v, q) => { cur = cur || { parts: [] }; const l = cur.parts[cur.parts.length - 1]; if (!q && l && !l.q) l.v += v; else cur.parts.push({ v, q: q || '' }); };
    const end = () => { if (cur) toks.push(cur); cur = null; };
    while (i < line.length) {
      const c = line[i];
      if (/\s/.test(c)) { end(); i++; }
      else if (c === '#' && !cur) break;
      else if (c === "'" || c === '"') {
        let j = i + 1, v = '';
        while (j < line.length && line[j] !== c) {
          if (c === '"' && line[j] === '\\' && /["\\$]/.test(line[j + 1] || '')) j++;
          else if (c === '"' && line[j] === '$' && line[j + 1] === '(') { const e = subEnd(line, j); v += line.slice(j, e); j = e; continue; }
          v += line[j++];
        }
        if (j >= line.length) throw new Bad('unexpected EOF while looking for matching `' + c + "'");
        part(v, c); i = j + 1;
      } else if (c === '\\') { if (i + 1 < line.length) part(line[i + 1], "'"); i += 2; }
      else if (c === '$' && line[i + 1] === '(') {
        const e = subEnd(line, i); part(line.slice(i, e)); i = e;
      } else {
        const op = /^(&&|\|\||2>&1|2>|>>|[;|<>&])/.exec(line.slice(i));
        if (op && !(op[1][0] === '2' && cur)) { end(); if (op[1] !== '2>&1') toks.push({ op: op[1] }); i += op[1].length; }
        else { part(c); i++; }
      }
    }
    end();
    const out = [{ cmd: [], sep: '' }];
    for (const t of toks) {
      if (t.op === '&') throw new Bad('background jobs (&) are not part of this playground');
      if (t.op === ';' || t.op === '&&' || t.op === '||') { if (!out[out.length - 1].cmd.length) throw new Bad("syntax error near unexpected token `" + t.op + "'"); out[out.length - 1].sep = t.op; out.push({ cmd: [], sep: '' }); }
      else out[out.length - 1].cmd.push(t);
    }
    return out;
  }
  /* -l -a -ld ... and the rest; "--" ends the options. Returns null and reports an unknown one. */
  function opts(name, args, ok, fail) {
    const o = {}, rest = []; let stop = false;
    for (const a of args) {
      if (stop || a === '-' || a[0] !== '-') { rest.push(a); continue; }
      if (a === '--') { stop = true; continue; }
      if (a.startsWith('--')) { const k = ok.long && ok.long[a.split('=')[0]]; if (k == null) { fail(name + ": unrecognized option '" + a + "'\n"); return null; } if (k) o[k] = true; continue; }
      for (const c of a.slice(1)) { if (!ok.short.includes(c)) { fail(name + ": invalid option -- '" + c + "'\n"); return null; } o[c] = true; }
    }
    return { o, rest };
  }
  const missing = (name, fail) => { fail(name + ': missing operand\n'); return 1; };
  const size = n => n.d ? 4096 : unescape(encodeURIComponent(n.t)).length;

  const COMMANDS = {
    help(a, say) { say(HELP + '\n'); return 0; },
    clear() { return 'clear'; },
    true() { return 0; }, false() { return 1; },
    pwd(a, say) { say(this.cwd + '\n'); return 0; },
    whoami(a, say) { say(this.user + '\n'); return 0; },
    groups(a, say, fail) { const u = a[0] || this.user; if (!this.users[u] && u !== 'root') { fail("groups: '" + u + "': no such user\n"); return 1; } say((a[0] ? u + ' : ' : '') + this.groups(u).join(' ') + '\n'); return 0; },
    id(a, say, fail) {
      const u = a.filter(x => x[0] !== '-')[0] || this.user, names = Object.keys(this.users), all = [...new Set(Object.values(this.users).flat())];
      if (!this.users[u] && u !== 'root') { fail("id: '" + u + "': no such user\n"); return 1; }
      if (a.includes('-un')) { say(u + '\n'); return 0; } if (a.includes('-Gn') || a.includes('-nG')) { say(this.groups(u).join(' ') + '\n'); return 0; }
      const uid = x => x === 'root' ? 0 : 1001 + names.indexOf(x), gid = x => x === 'root' ? 0 : 1001 + (names.includes(x) ? names.indexOf(x) : 500 + all.indexOf(x));
      const g = this.groups(u);
      say('uid=' + uid(u) + '(' + u + ') gid=' + gid(g[0]) + '(' + g[0] + ') groups=' + g.map(x => gid(x) + '(' + x + ')').join(',') + '\n'); return 0;
    },
    echo(a, say) { const n = a[0] === '-n'; say((n ? a.slice(1) : a).join(' ') + (n ? '' : '\n')); return 0; },
    cd(a, say, fail) {
      const p = a[0] === '-' ? this.old || this.cwd : a[0] || '~', w = this.walk(this.user, p);
      if (w.err) { fail('bash: cd: ' + p + ': ' + MSG[w.err] + '\n'); return 1; }
      if (!w.node.d) { fail('bash: cd: ' + p + ': Not a directory\n'); return 1; }
      if (!(this.bits(this.user, w.node) & X)) { fail('bash: cd: ' + p + ': Permission denied\n'); return 1; }
      this.old = this.cwd; this.cwd = this.abs(p); return 0;
    },
    ls(args, say, fail) {
      const q = opts('ls', args, { short: 'laAd1hRnitrS', long: { '--color': '', '--all': 'a' } }, fail); if (!q) return 2;
      const o = q.o, rest = q.rest.length ? q.rest : ['.']; let code = 0;
      const row = (name, n) => [letters(n.m, !!n.d), n.d ? 2 + Object.values(n.d).filter(x => x.d).length : 1, n.u, n.g, size(n), this.date, name];
      const show = rows => {
        if (!o.l) { if (rows.length) say(rows.map(r => r[0]).join(o[1] || rows.length > 24 ? '\n' : '  ') + '\n'); return; }
        const t = rows.map(r => r[1] ? row(r[0], r[1]) : ['-?????????', '?', '?', '?', '?', '           ?', r[0]]);
        const wd = [1, 2, 3, 4].map(i => Math.max(...t.map(x => ('' + x[i]).length)));
        t.forEach(x => say([x[0], ('' + x[1]).padStart(wd[0]), x[2].padEnd(wd[1]), x[3].padEnd(wd[2]), ('' + x[4]).padStart(wd[3]), x[5], x[6]].join(' ') + '\n'));
      };
      const files = [], dirs = [];
      for (const p of rest) {
        const w = this.walk(this.user, p);
        if (w.err) { fail("ls: cannot access '" + p + "': " + MSG[w.err] + '\n'); code = 2; continue; }
        (w.node.d && !o.d ? dirs : files).push([p, w.node]);
      }
      if (files.length) show(files.sort((x, y) => byName(x[0], y[0])));
      const list = (p, n, head) => {
        if (!(this.bits(this.user, n) & R)) { fail("ls: cannot open directory '" + p + "': Permission denied\n"); code = 2; return; }
        if (head) say((head === 2 ? '\n' : '') + p + ':\n');
        const enter = this.bits(this.user, n) & X;
        let rows = Object.keys(n.d).filter(k => o.a || o.A || k[0] !== '.').sort(byName).map(k => [k, n.d[k]]);
        if (o.a) { const up = this.get(this.abs(p) + '/..'); rows = [['.', n], ['..', up]].concat(rows); }
        if (o.l && !enter) { rows.forEach(r => { fail("ls: cannot access '" + (p === '.' ? '' : p.replace(/\/$/, '') + '/') + r[0] + "': Permission denied\n"); r[1] = null; }); code = 1; }
        if (o.l) say('total ' + (enter ? 4 * rows.filter(r => r[1] && (r[1].d || r[1].t)).length : 0) + '\n');
        show(rows);
        if (o.R && enter) Object.keys(n.d).sort(byName).filter(k => n.d[k].d).forEach(k => list(p.replace(/\/$/, '') + '/' + k, n.d[k], 2));
      };
      dirs.sort((a, b) => byName(a[0], b[0])).forEach(([p, n], i) => list(p, n, o.R || rest.length > 1 ? (i || files.length ? 2 : 1) : 0));
      return code;
    },
    cat(a, say, fail, io) {
      if (!a.length) { say(io.in || ''); return 0; }
      let code = 0;
      for (const p of a.filter(x => x !== '-n')) { const f = this.open(p); if (f.err) { fail('cat: ' + p + ': ' + f.err + '\n'); code = 1; } else say(a.includes('-n') ? f.node.t.replace(/\n$/, '').split('\n').map((l, i) => ('' + (i + 1)).padStart(6) + '\t' + l + '\n').join('') : f.node.t); }
      return code;
    },
    head(a, say, fail, io) { return cut.call(this, 'head', a, say, fail, io, (l, n) => l.slice(0, n)); },
    tail(a, say, fail, io) { return cut.call(this, 'tail', a, say, fail, io, (l, n) => l.slice(-n)); },
    sort(a, say, fail, io) { return cut.call(this, 'sort', a, say, fail, io, l => l.slice().sort()); },
    wc(a, say, fail, io) {
      const o = a.filter(x => x[0] === '-').join(''), files = a.filter(x => x[0] !== '-');
      const count = t => { const c = [(t.match(/\n/g) || []).length, t.split(/\s+/).filter(Boolean).length, t.length], k = [['l', 0], ['w', 1], ['c', 2]].filter(x => !o || o.includes(x[0])).map(x => c[x[1]]); return k.join(' '); };
      if (!files.length) { say(count(io.in || '') + '\n'); return 0; }
      let code = 0; for (const p of files) { const f = this.open(p); if (f.err) { fail('wc: ' + p + ': ' + f.err + '\n'); code = 1; } else say(count(f.node.t) + ' ' + p + '\n'); }
      return code;
    },
    grep(a, say, fail, io) {
      const o = a.filter(x => x[0] === '-').join(''), rest = a.filter(x => x[0] !== '-'), pat = rest.shift(); let hit = false, code = 0;
      if (pat == null) { fail('Usage: grep [OPTION]... PATTERNS [FILE]...\n'); return 2; }
      let re; try { re = new RegExp(pat, o.includes('i') ? 'i' : ''); } catch (e) { re = { test: s => s.includes(pat) }; }
      const go = (t, name) => { const l = t.replace(/\n$/, '').split('\n').filter(x => re.test(x) !== o.includes('v')); if (l.length) hit = true; if (o.includes('c')) say((rest.length > 1 ? name + ':' : '') + l.length + '\n'); else l.forEach(x => say((rest.length > 1 ? name + ':' : '') + x + '\n')); };
      if (!rest.length) go(io.in || '', '');
      for (const p of rest) { const f = this.open(p); if (f.err) { fail('grep: ' + p + ': ' + f.err + '\n'); code = 2; } else go(f.node.t, p); }
      return code || (hit ? 0 : 1);
    },
    xargs(a, say, fail, io) { const w = (io.in || '').split(/\s+/).filter(Boolean), fn = COMMANDS[a[0]]; if (!fn) { fail('xargs: ' + (a[0] || 'echo') + ': No such file or directory\n'); return 127; } return fn.call(this, a.slice(1).concat(w), say, fail, { in: '' }); },
    touch(a, say, fail) {
      if (!a.length) { fail('touch: missing file operand\n'); return 1; }
      let code = 0; for (const p of a) { const w = this.walk(this.user, p); if (!w.err) { if (w.node.u !== this.user && !(this.bits(this.user, w.node) & W)) { fail("touch: cannot touch '" + p + "': Permission denied\n"); code = 1; } continue; } const f = this.create(p); if (f.err) { fail("touch: cannot touch '" + p + "': " + f.err + '\n'); code = 1; } }
      return code;
    },
    mkdir(a, say, fail) {
      let mode = null; const r = [], par = a.includes('-p');
      for (let i = 0; i < a.length; i++) { if (a[i] === '-m') mode = a[++i]; else if (a[i] !== '-p') r.push(a[i]); }
      if (!r.length) return missing('mkdir', fail);
      let code = 0;
      for (const p of r) {
        const steps = par ? this.abs(p).split('/').filter(Boolean).map((x, i, l) => '/' + l.slice(0, i + 1).join('/')) : [p];
        for (const s of steps) {
          const w = this.walk(this.user, s); let err = '';
          if (!w.err) { if (par && w.node.d) continue; err = 'File exists'; } else if (w.err !== 'ENOENT' || !w.parent) err = MSG[w.err];
          else { const f = this.add(w.parent, w.name, { d: {}, m: 0o777 & ~this.umask }); err = f.err || ''; if (!err && mode && s === steps[steps.length - 1]) { const m = parseMode(mode, 0o777, false, this.umask); if (m == null) { fail("mkdir: invalid mode '" + mode + "'\n"); delete w.parent.d[w.name]; return 1; } f.node.m = m; } }
          if (err) { fail("mkdir: cannot create directory '" + p + "': " + err + '\n'); code = 1; break; }
        }
      }
      return code;
    },
    rmdir(a, say, fail) {
      if (!a.length) return missing('rmdir', fail);
      let code = 0; for (const p of a) { const w = this.walk(this.user, p); let e = w.err ? MSG[w.err] : !w.node.d ? 'Not a directory' : Object.keys(w.node.d).length ? 'Directory not empty' : !this.can(this.user, p, 'd').ok ? 'Permission denied' : ''; if (e) { fail("rmdir: failed to remove '" + p + "': " + e + '\n'); code = 1; } else delete w.parent.d[w.name]; }
      return code;
    },
    rm(args, say, fail) {
      const q = opts('rm', args, { short: 'rRfiv', long: { '--force': 'f', '--recursive': 'r' } }, fail); if (!q) return 1;
      const o = q.o, todo = q.rest.slice(); let code = 0;
      if (!todo.length && !o.f) return missing('rm', fail);
      const kill = p => {
        const w = this.walk(this.user, p);
        if (w.node.d) for (const k of Object.keys(w.node.d).sort()) {
          const b = this.bits(this.user, w.node);
          if (!(b & R)) { fail("rm: cannot remove '" + p + "': Permission denied\n"); code = 1; return; }
          if (!(b & X)) { fail("rm: cannot remove '" + p + '/' + k + "': Permission denied\n"); code = 1; return; }
          kill(p + '/' + k);
        }
        if (w.node.d && Object.keys(w.node.d).length) return;
        const c = this.can(this.user, p, 'd');
        if (!c.ok) { fail("rm: cannot remove '" + p + "': " + (c.why === 'sticky' ? 'Operation not permitted' : 'Permission denied') + '\n'); code = 1; } else delete w.parent.d[w.name];
      };
      const next = (say2, fail2) => {
        while (todo.length) {
          const p = todo.shift(), w = this.walk(this.user, p);
          if (w.err) { if (!(o.f && w.err === 'ENOENT')) { fail2("rm: cannot remove '" + p + "': " + MSG[w.err] + '\n'); code = 1; } continue; }
          if (w.node.d && !(o.r || o.R)) { fail2("rm: cannot remove '" + p + "': Is a directory\n"); code = 1; continue; }
          if (!w.parent || this.cwd === w.path || this.cwd.startsWith(w.path + '/')) { fail2("rm: refusing to remove '" + p + "': you are inside it\n"); code = 1; continue; }
          if (!w.node.d && !o.f && (o.i || !(this.bits(this.user, w.node) & W))) {
            const text = 'rm: remove ' + (this.bits(this.user, w.node) & W ? '' : 'write-protected ') + 'regular ' + (w.node.t ? '' : 'empty ') + "file '" + p + "'? ";
            this.ask = { text, then: ans => { let s = ''; const add = x => { s += x; }; if (/^y/i.test(ans.trim())) { const f0 = fail; fail = add; kill(p); fail = f0; } next(add, add); return { out: s, code }; } };
            return;
          }
          const f0 = fail; fail = fail2; kill(p); fail = f0;
        }
      };
      next(say, fail);
      return code;
    },
    cp(args, say, fail) {
      const q = opts('cp', args, { short: 'pfv' }, fail); if (!q) return 1;
      const r = q.rest; if (r.length < 2) return missing('cp', fail);
      const to = r.pop(), tw = this.walk(this.user, to); let code = 0;
      for (const p of r) {
        const f = this.open(p); if (f.err) { fail(f.err === 'Is a directory' ? "cp: -r not specified; omitting directory '" + p + "'\n" : f.err === MSG.EACCES && !this.walk(this.user, p).err ? "cp: cannot open '" + p + "' for reading: Permission denied\n" : "cp: cannot stat '" + p + "': " + f.err + '\n'); code = 1; continue; }
        const dst = !tw.err && tw.node.d ? to.replace(/\/$/, '') + '/' + p.split('/').pop() : to, c = this.create(dst);
        if (c.err) { fail("cp: cannot create regular file '" + dst + "': " + c.err + '\n'); code = 1; continue; }
        c.node.t = f.node.t; if (c.made) c.node.m = f.node.m & 0o777 & ~this.umask; if (q.o.p && c.node.u === this.user) c.node.m = f.node.m;
      }
      return code;
    },
    mv(args, say, fail) {
      const q = opts('mv', args, { short: 'fv' }, fail); if (!q) return 1;
      const r = q.rest; if (r.length < 2) return missing('mv', fail);
      const to = r.pop(); let code = 0;
      for (const p of r) {
        const w = this.walk(this.user, p); if (w.err) { fail("mv: cannot stat '" + p + "': " + MSG[w.err] + '\n'); code = 1; continue; }
        let tw = this.walk(this.user, to), dst = to; if (!tw.err && tw.node.d) { dst = to.replace(/\/$/, '') + '/' + w.name; tw = this.walk(this.user, dst); }
        const dir = tw.err ? tw.parent : tw.parent, from = this.can(this.user, p, 'd');
        if (tw.err && (tw.err !== 'ENOENT' || !dir)) { fail("mv: cannot move '" + p + "' to '" + dst + "': " + MSG[tw.err] + '\n'); code = 1; continue; }
        if (!from.ok || (this.bits(this.user, dir) & 3) !== 3 || (w.node.d && (dst + '/').startsWith(w.path + '/'))) { fail("mv: cannot move '" + p + "' to '" + dst + "': Permission denied\n"); code = 1; continue; }
        delete w.parent.d[w.name]; dir.d[tw.name] = w.node;
      }
      return code;
    },
    chmod(args, say, fail) {
      const rec = args.some(x => /^-R|^--recursive/.test(x)), a = args.filter(x => !/^(-R|-v|-c|-f|--recursive|--)$/.test(x));
      if (a.length < 2) { fail(a.length ? "chmod: missing operand after '" + a[0] + "'\n" : 'chmod: missing operand\n'); return 1; }
      const spec = a.shift(); let code = 0;
      if (parseMode(spec, 0, false, 0) == null) { fail("chmod: invalid mode: '" + spec + "'\nTry 'chmod --help' for more information.\n"); return 1; }
      const one = (p, n) => {
        if (this.user !== 'root' && this.user !== n.u) { fail("chmod: changing permissions of '" + p + "': Operation not permitted\n"); code = 1; }
        else n.m = parseMode(spec, n.m, !!n.d, this.umask);
        if (rec && n.d) { const b = this.bits(this.user, n); if (!(b & R)) { fail("chmod: cannot read directory '" + p + "': Permission denied\n"); code = 1; return; } for (const k of Object.keys(n.d)) { if (!(b & X)) { fail("chmod: cannot access '" + p + '/' + k + "': Permission denied\n"); code = 1; } else one(p + '/' + k, n.d[k]); } }
      };
      for (const p of a) { const w = this.walk(this.user, p); if (w.err) { fail("chmod: cannot access '" + p + "': " + MSG[w.err] + '\n'); code = 1; } else one(p, w.node); }
      return code;
    },
    chown(args, say, fail) {
      const a = args.filter(x => x[0] !== '-'); if (a.length < 2) return missing('chown', fail);
      const [u, g] = a.shift().split(':'), all = Object.values(this.users).flat(); let code = 0;
      if (u && u !== 'root' && !this.users[u]) { fail("chown: invalid user: '" + u + "'\n"); return 1; }
      if (g && g !== 'root' && !all.includes(g)) { fail("chown: invalid group: '" + g + "'\n"); return 1; }
      for (const p of a) {
        const w = this.walk(this.user, p); if (w.err) { fail("chown: cannot access '" + p + "': " + MSG[w.err] + '\n'); code = 1; continue; }
        const may = this.user === 'root' || (this.user === w.node.u && (!u || u === w.node.u) && (!g || this.groups(this.user).includes(g)));
        if (!may) { fail('chown: changing ' + (u ? 'ownership' : 'group') + " of '" + p + "': Operation not permitted\n"); code = 1; continue; }
        if (u) w.node.u = u; if (g) w.node.g = g;
      }
      return code;
    },
    chgrp(args, say, fail) {
      const a = args.filter(x => x[0] !== '-'); if (a.length < 2) return missing('chgrp', fail);
      return COMMANDS.chown.call(this, [':' + a[0], ...a.slice(1)], say, s => fail(s.replace(/chown:/g, 'chgrp:')));
    },
    umask(a, say, fail) {
      if (a[0] === '-S') { const m = 0o777 & ~this.umask, t = n => (n & 4 ? 'r' : '') + (n & 2 ? 'w' : '') + (n & 1 ? 'x' : ''); say('u=' + t(m >> 6 & 7) + ',g=' + t(m >> 3 & 7) + ',o=' + t(m & 7) + '\n'); return 0; }
      if (!a.length) { say('0' + oct(this.umask) + '\n'); return 0; }
      if (/^[0-7]{1,4}$/.test(a[0])) { this.umask = parseInt(a[0], 8) & 0o777; return 0; }
      const m = /^\d/.test(a[0]) ? null : parseMode(a[0], 0o777 & ~this.umask, false, 0);
      if (m == null) { fail('bash: umask: ' + a[0] + ': ' + (/^\d/.test(a[0]) ? 'octal number out of range' : 'invalid symbolic mode operator') + '\n'); return 1; }
      this.umask = 0o777 & ~m; return 0;
    },
    stat(args, say, fail) {
      let f = null; const r = [];
      for (let i = 0; i < args.length; i++) { if (args[i] === '-c') f = args[++i]; else if (args[i].startsWith('--format=')) f = args[i].slice(9); else r.push(args[i]); }
      if (!r.length) return missing('stat', fail);
      let code = 0;
      for (const p of r) {
        const w = this.walk(this.user, p); if (w.err) { fail("stat: cannot statx '" + p + "': " + MSG[w.err] + '\n'); code = 1; continue; }
        const n = w.node, v = { a: (n.m & 0o7777).toString(8), A: letters(n.m, !!n.d), U: n.u, G: n.g, n: p, s: size(n), F: n.d ? 'directory' : size(n) ? 'regular file' : 'regular empty file', '%': '%' };
        say(f != null ? f.replace(/%([aAUGnsF%])/g, (m, k) => v[k]) + '\n' : '  File: ' + p + '\n  Size: ' + v.s + '\t' + v.F + '\nAccess: (' + (n.m & 0o7777).toString(8).padStart(4, '0') + '/' + v.A + ')  Uid: ' + n.u + '   Gid: ' + n.g + '\n');
      }
      return code;
    },
    namei(args, say, fail) {
      const r = args.filter(x => x[0] !== '-'); if (!r.length) return missing('namei', fail);
      const p = this.abs(r[0]).split('/').filter(Boolean), rows = [['/', this.root]]; let n = this.root, stop = '';
      say('f: ' + r[0] + '\n');
      for (const k of p) { if (!n.d || !(this.bits(this.user, n) & X)) { stop = k + ' - Permission denied'; break; } n = n.d[k]; if (!n) { stop = k + ' - No such file or directory'; break; } rows.push([k, n]); }
      const w1 = Math.max(...rows.map(x => x[1].u.length)), w2 = Math.max(...rows.map(x => x[1].g.length));
      rows.forEach(([k, x]) => say(letters(x.m, !!x.d) + ' ' + x.u.padEnd(w1) + ' ' + x.g.padEnd(w2) + ' ' + k + '\n')); if (stop) say(' '.repeat(12 + w1 + w2) + ' ' + stop + '\n');
      return stop ? 1 : 0;
    },
    find(args, say, fail) {
      const starts = []; while (args.length && args[0][0] !== '-' && args[0] !== '!') starts.push(args.shift());
      const tests = []; let run = null, neg = false, code = 0;
      const add = f => { const n = neg; tests.push((x, p) => f(x, p) !== n); neg = false; };
      for (let i = 0; i < args.length; i++) {
        const a = args[i], v = args[i + 1];
        if (a === '!' || a === '-not') { neg = !neg; continue; }
        if (a === '-print') continue;
        if (a === '-ls') { run = { ls: true }; continue; }
        if (a === '-exec') { const end = args.findIndex((x, j) => j > i && (x === ';' || x === '+')); if (end < 0) { fail("find: missing argument to `-exec'\n"); return 1; } run = { cmd: args.slice(i + 1, end), many: args[end] === '+' }; i = end; continue; }
        if (!['-type', '-name', '-perm', '-user', '-group', '-maxdepth'].includes(a)) { fail("find: unknown predicate `" + a + "'\n"); return 1; }
        if (v == null) { fail("find: missing argument to `" + a + "'\n"); return 1; }
        i++;
        if (a === '-type') { if (!/^[fdl]$/.test(v)) { fail('find: Unknown argument to -type: ' + v + '\n'); return 1; } add(n => v === 'd' ? !!n.d : v === 'f' ? !n.d : false); }
        else if (a === '-name') { const g = glob(v); add((n, p) => g.test(p.split('/').pop())); }
        else if (a === '-user') add(n => n.u === v); else if (a === '-group') add(n => n.g === v);
        else if (a === '-maxdepth') starts.max = +v;
        else { const k = /^[-/]/.test(v) ? v[0] : '', m = parseMode(k ? v.slice(1) : v, 0, false, 0); if (m == null) { fail("find: invalid mode '" + v + "'\n"); return 1; } add(n => k === '-' ? (n.m & m) === m : k === '/' ? !m || (n.m & m) !== 0 : (n.m & 0o7777) === m); }
      }
      const look = args.some(x => /^-(perm|user|group|ls)$/.test(x));   // names and types come with the list; the rest needs x
      const hits = [], go = (p, n, depth) => {
        if (tests.every(t => t(n, p))) hits.push(p);
        if (!n.d || depth >= (starts.max == null ? 99 : starts.max)) return;
        const b = this.bits(this.user, n);
        if (!(b & R)) { fail("find: '" + p + "': Permission denied\n"); code = 1; return; }
        for (const k of Object.keys(n.d).sort()) { const q = (p === '/' ? '' : p.replace(/\/$/, '')) + '/' + k; if (b & X) go(q, n.d[k], depth + 1); else if (look) { fail("find: '" + q + "': Permission denied\n"); code = 1; } else if (tests.every(t => t(n.d[k], q))) hits.push(q); }
      };
      for (const p of starts.length ? starts : ['.']) { const w = this.walk(this.user, p); if (w.err) { fail("find: '" + p + "': " + MSG[w.err] + '\n'); code = 1; } else go(p, w.node, 0); }
      if (!run) hits.forEach(p => say(p + '\n'));
      else if (run.ls) hits.forEach(p => { const n = this.get(p); say(letters(n.m, !!n.d) + ' ' + n.u + ' ' + n.g + ' ' + p + '\n'); });
      else {
        const fn = COMMANDS[run.cmd[0]]; if (!fn) { fail("find: '" + run.cmd[0] + "': No such file or directory\n"); return 1; }
        const sub = list => run.cmd.slice(1).flatMap(x => x === '{}' ? list : [x.includes('{}') ? x.replace(/\{\}/g, list[0]) : x]);
        if (run.many) { if (hits.length) fn.call(this, sub(hits), say, fail, { in: '' }); } else hits.forEach(p => fn.call(this, sub([p]), say, fail, { in: '' }));
      }
      return code;
    },
    bash(a, say, fail) { if (!a.length) return 0; const f = this.open(a[0]); if (f.err) { fail('bash: ' + a[0] + ': ' + f.err + '\n'); return f.err === MSG.ENOENT ? 127 : 126; } return this.script(a[0], f.node, say); },
    sh(a, say, fail) { return COMMANDS.bash.call(this, a, say, fail); },
    su(a, say, fail) {
      const u = a.filter(x => x[0] !== '-')[0] || 'root';
      if (u === 'root') { fail('su: Authentication failure\n'); return 1; }
      if (!this.users[u]) { fail('su: user ' + u + ' does not exist or the user entry does not contain all the required fields\n'); return 1; }
      this.stack.push([this.user, this.umask]); this.user = u; return 0;
    },
    exit(a, say) { const u = this.stack.pop(); if (!u) { say('This is the last shell of the playground: nothing to leave.\n'); return 0; } [this.user, this.umask] = u; return 0; },
    sudo(a, say, fail) { fail('[sudo] password for ' + this.user + ': \n' + this.user + ' is not in the sudoers file.\n'); return 1; }
  };
  function cut(name, a, say, fail, io, f) {
    let n = 10; const files = [];
    for (let i = 0; i < a.length; i++) { const m = /^-n?(\d+)$/.exec(a[i]); if (m) n = +m[1]; else if (a[i] === '-n' && name !== 'sort') n = +a[++i]; else if (a[i][0] !== '-') files.push(a[i]); }
    const go = t => { const l = f(t.replace(/\n$/, '').split('\n'), n); if (t) say(l.join('\n') + '\n'); };
    if (!files.length) { go(io.in || ''); return 0; }
    let code = 0; for (const p of files) { const x = this.open(p); if (x.err) { fail(name + ': cannot open ' + p + ': ' + x.err + '\n'); code = 1; } else go(x.node.t); }
    return code;
  }

  PermSim.letters = letters; PermSim.oct = oct; PermSim.parseMode = parseMode; PermSim.commands = Object.keys(COMMANDS).sort();
  root.PermSim = PermSim;
})(typeof window !== 'undefined' ? window : globalThis);
