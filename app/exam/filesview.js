/* The Files view of one student's exam folder: the tree (nothing followed, hidden files listed, inode and link count, what
   a symbolic link stores) and one file, read-only. Used by the instructor's board (any student, /api/admin/exam/files)
   and by the result page of a mock (the student's own folder, /api/exam/my/files).

   new FilesView({api, url(user), tree, head, body, src?, sources?, reload?, wrap?, hint?, label?(r)})
     .show(user)              load the folder of `user` (a new user starts with every folder open)
     .clear()                 forget it (answers still on the way are dropped)
     .showTask(id, note, want) open the file a task asks for (from the paper's text), with its reason */
(function () {
    'use strict';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function fsize(n) { n = n || 0; return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
    function clock(ts) { return new Date(ts * 1000).toLocaleTimeString('en-GB', { timeZone: 'Asia/Phnom_Penh', hour12: false }); }
    function reason(note, want) {
        return (note ? '<br><span class="st-bad">' + esc(note) + '</span>' : '') + (want ? '<br><span class="want">expected: ' + esc(want) + '</span>' : '');
    }

    function FilesView(o) {
        var self = this;
        this.o = o;
        this.user = null; this.source = ''; this.r = null; this.byPath = {}; this.closed = {}; this.open = null; this.gen = 0;
        o.tree.addEventListener('click', function (e) {
            var tr = e.target.closest('tr[data-fpath]');
            if (!tr || !self.r) return;
            var p = tr.getAttribute('data-fpath'), n = self.byPath[p];
            if (!n) return;
            if (n.type === 'dir') { self.closed[p] = !self.closed[p]; self.drawTree(); }
            else self.openFile(p);
        });
        if (o.sources) o.sources.addEventListener('click', function (e) {
            var b = e.target.closest('[data-src]');
            if (b && self.user !== null) self.load(b.getAttribute('data-src'));
        });
        if (o.reload) o.reload.addEventListener('click', function () { if (self.user !== null) self.load(self.source); });
    }

    FilesView.prototype.url = function (path) {
        var u = this.o.url(this.user), q = [];
        if (this.source) q.push('source=' + encodeURIComponent(this.source));
        if (path) q.push('path=' + encodeURIComponent(path));
        return q.length ? u + (u.indexOf('?') < 0 ? '?' : '&') + q.join('&') : u;
    };

    FilesView.prototype.show = function (user) {
        if (user !== this.user) { this.closed = {}; this.open = null; }
        this.user = user;
        this.load('');
    };

    FilesView.prototype.clear = function () {
        this.gen++;
        this.user = null; this.r = null; this.byPath = {}; this.open = null;
    };

    FilesView.prototype.load = function (source) {
        var self = this, o = this.o, gen = ++this.gen, keep = this.open;
        this.source = source || ''; this.r = null; this.byPath = {}; this.open = null;
        o.tree.innerHTML = '<p class="f-note"># reading the folder…</p>';
        o.head.innerHTML = '<span class="muted">' + esc(o.hint || '# click a file') + '</span>';
        o.body.innerHTML = '';
        o.api(this.url('')).then(function (r) {
            if (gen !== self.gen) return;
            self.r = r;
            (function index(ns) { ns.forEach(function (n) { self.byPath[n.path] = n; if (n.children) index(n.children); }); })(r.tree || []);
            self.drawSources();
            self.drawTree();
            if (keep && self.byPath[keep]) self.openFile(keep);
        }).catch(function (err) {
            if (gen !== self.gen) return;
            self.drawSources();
            o.tree.innerHTML = '<p class="f-note"># ' + esc(err.message) + '</p>';
        });
    };

    FilesView.prototype.drawSources = function () {
        var r = this.r, o = this.o;
        if (o.src) o.src.textContent = r ? (o.label ? o.label(r) : '~' + r.user + '/' + r.root + ' · ' + r.source) : '';
        if (o.sources) o.sources.innerHTML = r && r.snapshot ?
            '<button class="chip" type="button" data-src="" aria-pressed="' + (this.source !== 'live') + '">marked copy</button>' +
            '<button class="chip" type="button" data-src="live" aria-pressed="' + (this.source === 'live') + '">live folder</button>' : '';
    };

    FilesView.prototype.drawTree = function () {
        var self = this, r = this.r, rows = '';
        (function walk(ns, depth) {
            ns.forEach(function (n) {
                var cls = (n.name.charAt(0) === '.' ? 'f-hidden' : '') + (self.open === n.path ? ' sel' : '');
                var icon = n.type === 'dir' ? (self.closed[n.path] ? '▸ ' : '▾ ') + '<i class="ico">📁</i>' : '<i class="ico">' + (n.type === 'link' ? '🔗' : '📄') + '</i>';
                var name = esc(n.name) + (n.type === 'dir' ? '/' : '');
                if (n.type === 'link') name += ' <span class="' + (n.broken ? 'st-bad' : 'muted') + '">→ ' + esc(n.target) + (n.broken ? ' (broken)' : '') + '</span>';
                var hard = n.type === 'file' && n.links > 1;
                rows += '<tr class="' + cls + '" data-fpath="' + esc(n.path) + '"><td style="padding-left:' + (10 + depth * 18) + 'px">' + icon + ' ' + name + '</td>' +
                    '<td class="num">' + (n.type === 'dir' ? '' : fsize(n.size)) + '</td>' +
                    '<td class="num">' + esc(n.inode) + '</td>' +
                    '<td class="num' + (hard ? ' st-partial' : '') + '"' + (hard ? ' title="a hard link: ' + n.links + ' names share this inode"' : '') + '>' + (n.type === 'dir' ? '' : esc(n.links)) + '</td>' +
                    '<td class="num">' + esc(clock(n.mtime)) + '</td><td><code>' + esc(n.mode) + '</code></td></tr>';
                if (n.children && !self.closed[n.path]) walk(n.children, depth + 1);
            });
        })(r.tree || [], 0);
        this.o.tree.innerHTML = '<table class="tbl tbl-files"><thead><tr><th>Name</th><th class="num">Size</th><th class="num">Inode</th><th class="num">Links</th>' +
            '<th class="num">Modified</th><th>Mode</th></tr></thead><tbody>' + (rows || '<tr><td colspan="6" class="muted"># the folder is empty.</td></tr>') + '</tbody></table>' +
            (r.truncated ? '<p class="f-note"># only the first 3000 entries are listed.</p>' : '');
    };

    FilesView.prototype.openFile = function (path, note, want) {
        var self = this, o = this.o, gen = this.gen;
        this.open = path;
        this.drawTree();
        var where = esc(this.r.root + '/' + path), why = reason(note, want);
        o.head.innerHTML = where + why;
        o.body.innerHTML = '<p class="f-note"># reading…</p>';
        o.api(this.url(path)).then(function (d) {
            if (gen !== self.gen || self.open !== path) return;
            o.head.innerHTML = where + (d.via ? ' <span class="muted">→ ' + esc(d.via) + '</span>' : '') +
                ' <span class="muted">' + fsize(d.size) + (d.truncated ? ', first 200 KB shown' : '') + '</span>' + why;
            if (d.kind === 'text') {
                var lines = d.content.split('\n');
                if (lines.length && lines[lines.length - 1] === '') lines.pop();
                o.body.innerHTML = lines.length ? lines.map(function (l) { return '<span class="ln">' + esc(l) + '</span>'; }).join('') :
                    '<p class="f-note"># the file is empty.</p>';
            } else if (d.kind === 'image') {
                o.body.innerHTML = '<img alt="' + esc(path) + '" src="' + esc(d.dataUrl) + '">';
            } else {
                o.body.innerHTML = '<p class="f-note"># a binary file: not shown.</p>';
            }
        }).catch(function (err) {
            if (gen === self.gen && self.open === path) o.body.innerHTML = '<p class="f-note"># ' + esc(err.message) + '</p>';
        });
    };

    FilesView.prototype.showTask = function (id, note, want) {
        var self = this, o = this.o;
        if (!this.r) return;
        var paths = (this.r.tasks || {})[id] || [];
        var file = paths.filter(function (p) { var n = self.byPath[p]; return n && n.type !== 'dir'; })[0];
        var dir = paths.filter(function (p) { var n = self.byPath[p]; return n && n.type === 'dir'; }).pop();
        if (file || dir) (file || dir).split('/').reduce(function (acc, seg) { self.closed[acc] = false; return acc ? acc + '/' + seg : seg; }, '');
        if (file) this.openFile(file, id + ': ' + (note || 'right'), want);
        else {
            this.open = dir || null;
            this.drawTree();
            o.head.innerHTML = esc(id) + ': ' + (dir ? 'no file of this task is there; its folder is ' + esc(this.r.root + '/' + dir) : 'none of the files this task names is there.') +
                reason(note, want);
            o.body.innerHTML = '';
        }
        if (o.wrap) o.wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    window.FilesView = FilesView;
})();
