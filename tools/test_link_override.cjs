// A sign-in may go only to the course server, or between two addresses on one's own computer.
//   node tools/test_link_override.cjs [folder of the site]
// 1. the rule: which ?api= and ?gw= app/js/link-override.js accepts, on which page address
// 2. the site: no other script or page reads `api` or `gw` from the link, and every page that uses the rule loads it first
const path = require('path'), fs = require('fs'), vm = require('vm');
const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..')), HELPER = 'app/js/link-override.js';
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };

/* ---- 1. the rule ---- */
if (fs.existsSync(path.join(ROOT, HELPER))) {
  const code = fs.readFileSync(path.join(ROOT, HELPER), 'utf8');
  const on = (hostname, name, value) => {
    const box = { window: {}, URLSearchParams, location: { hostname, search: value == null ? '' : '?room=x&' + name + '=' + encodeURIComponent(value) } };
    vm.runInNewContext(code, box); return box.window.LinkOverride[name];
  };
  const SITE = 'rathpiseyalpha.github.io';
  const local = { api: ['http://localhost:5001', 'http://127.0.0.1:5001', 'https://localhost', 'http://localhost'],
    gw: ['ws://localhost:5011/term', 'ws://127.0.0.1:5011', 'wss://localhost/term'] };
  const other = { api: ['https://other.example', '//other.example', 'other.example', 'http://localhost.other.example', 'http://localhost:80@other.example',
      'http://localhost@other.example', 'http://localhost\\@other.example', 'http://other.example/http://localhost:5001', 'http://other.example#http://localhost', 'http://other.example\nhttp://localhost',
      'http://127.0.0.10:5001', 'http://localhost:5001/path', 'http://localhost:5001?x', 'javascript:alert(1)', ' '],
    gw: ['wss://other.example/term', 'ws://localhost.other.example/term', 'ws://localhost:80@other.example/term', 'ws://localhost@other.example', 'ws://localhost\\@other.example',
      'ws://localhost?@other.example', 'http://localhost:5011/term', 'ws://127.0.0.10:5011/term'] };
  for (const name of ['api', 'gw']) {
    for (const host of ['localhost', '127.0.0.1']) {
      for (const v of local[name]) ok(on(host, name, v) === v, name + ' ' + v + ' must work on ' + host);
      for (const v of other[name]) ok(on(host, name, v) === '', name + ' ' + JSON.stringify(v) + ' must be refused on ' + host);
      ok(on(host, name, null) === '', 'no ' + name + ' in the link: nothing on ' + host);
    }
    for (const host of [SITE, 'localhost.other.example', 'os.localhost', '127.0.0.10', ''])
      for (const v of local[name].concat(other[name])) ok(on(host, name, v) === '', name + ' ' + JSON.stringify(v) + ' must be refused on the page host ' + JSON.stringify(host));
  }
  ok(on('localhost', 'api', 'http://localhost:5001//') === 'http://localhost:5001', 'the slashes at the end of ?api= are taken off');
} else ok(false, HELPER + ' is missing');

/* ---- 2. the site (new files too, not only the committed ones) ---- */
const SKIP = new Set(['.git', '.claude', 'node_modules', 'vendor']), files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const f = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(f); } else if (/\.(js|mjs|html?)$/.test(e.name)) files.push(f);
  }
})('');
const text = Object.fromEntries(files.map(f => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]));
// q.get('api'), searchParams.get("gw"), getAll(...), { api } or .api taken from Object.fromEntries(new URLSearchParams), /[?&]api=/ on the address
const READS = [/\.get(All)?\(\s*(['"`])(api|gw)\2\s*\)/, /fromEntries\(\s*new URLSearchParams\([^)]*\)\s*\)/, /\[\?&\](api|gw)=|[(|](api|gw)=\(/];
for (const f of files) if (f !== HELPER) text[f].split('\n').forEach((line, i) => {
  if (READS.some(r => r.test(line))) ok(false, f + ':' + (i + 1) + ' reads the server address from the link itself; use window.LinkOverride (' + HELPER + ')');
});
const uses = new Set(files.filter(f => f !== HELPER && /\bLinkOverride\b/.test(text[f])));
let pages = 0;
for (const f of files.filter(f => /\.html?$/.test(f))) {
  const src = [...text[f].matchAll(/<script\b[^>]*\bsrc=(['"])([^'"?#]+)[^'"]*\1/g)].map(m => ({ at: m.index, file: path.posix.normalize(path.posix.join(path.posix.dirname(f), m[2])) }));
  const first = Math.min(...src.filter(s => uses.has(s.file)).map(s => s.at), uses.has(f) ? text[f].indexOf('LinkOverride') : Infinity);
  if (first === Infinity) continue;
  pages++;
  const helper = src.find(s => s.file === HELPER);
  ok(helper && helper.at < first, f + ' must load ' + HELPER + ' before the script that uses it');
}
ok(files.length > 50 && pages >= 14, 'the search found ' + files.length + ' files and ' + pages + ' pages that use the rule (14 or more expected)');

console.log(n - fails + ' of ' + n + ' checks passed; ' + files.length + ' files, ' + pages + ' pages use the rule');
process.exit(fails ? 1 : 0);
