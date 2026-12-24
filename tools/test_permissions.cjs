// The permission playground and lesson: the little Linux of permission-sim.js against the real one, and the nine
// missions of the page against the ones of the class room.
//   node tools/test_permissions.cjs          (as root it also compares other users; the rest needs only bash and python3)
// 1. chmod: 3000 random modes and umasks, the same result as the real chmod
// 2. the kernel: for random trees, three real accounts may read, write, enter, list and delete exactly what can() says (root only)
// 3. the shell: the same lines typed into bash and into the simulator print the same text (root only: they run as a plain user)
// 4. the missions: every one starts unsolved, its hints solve it, nothing else does; the page and the server agree on
//    the folder, the checks and the answers
// 5. the lesson: every step of permissions-lesson.html draws, and its terminals show the errors the captions speak of
const path = require('path'), fs = require('fs'), os = require('os'), { spawnSync } = require('child_process');
const VIZ = path.join(__dirname, '../lectures/visualizations/'), PRAC = path.join(__dirname, '../server/practice');
require(VIZ + 'permission-sim.js'); require(VIZ + 'permission-missions.js');
const { PermSim, PermMissions: M } = globalThis;
let n = 0, fails = 0;
const ok = (c, m) => { n++; if (!c) { fails++; if (fails < 25) console.log('FAIL', m); } };
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, one = l => l[Math.floor(rnd() * l.length)];
const isRoot = process.getuid && process.getuid() === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-')); fs.chmodSync(tmp, 0o755);
process.on('exit', () => spawnSync('bash', ['-c', 'chmod -R u+rwx "$0"; rm -rf "$0"', tmp]));
const py = (code, input) => { const r = spawnSync('python3', ['-c', code], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 1 << 28, cwd: tmp }); if (r.status !== 0) throw new Error(r.stderr); return JSON.parse(r.stdout); };

/* ---- 1. chmod ---- */
{
  const part = () => one(['', 'u', 'g', 'o', 'a', 'ug', 'go', 'uo', 'ugo']) + Array.from({ length: one([1, 1, 1, 2]) }, () => one(['+', '-', '=']) + one(['r', 'w', 'x', 'rw', 'rx', 'wx', 'rwx', 'X', 'rX', '', 'u', 'g', 'o', 's', 't'])).join('');
  const jobs = [];
  for (let i = 0; i < 3000; i++) jobs.push({ mode: Math.floor(rnd() * 512) | (rnd() < .1 ? one([0o4000, 0o2000, 0o1000]) : 0), umask: one([0o022, 0o002, 0o077, 0o027, 0]), dir: rnd() < .4,
    spec: rnd() < .25 ? PermSim.oct(Math.floor(rnd() * 512)) : Array.from({ length: one([1, 1, 2]) }, part).join(',') });
  const real = py(`
import json,os,sys,subprocess
jobs=json.load(sys.stdin); out=[]
os.mkdir('cm'); open('cm/f','w').close(); os.mkdir('cm/d')
for j in jobs:
    p='cm/d' if j['dir'] else 'cm/f'; os.chmod(p,j['mode']); os.umask(j['umask'])
    r=subprocess.run(['chmod','--',j['spec'],p],capture_output=True,text=True)
    # GNU chmod reports (code 1) when the umask kept something from "chmod -w": the mode is what counts
    out.append([os.stat(p).st_mode&0o7777, 'invalid mode' in r.stderr])
print(json.dumps(out))`, jobs);
  jobs.forEach((j, i) => { const m = PermSim.parseMode(j.spec, j.mode, j.dir, j.umask); ok(real[i][1] ? m === null : m === real[i][0], 'chmod ' + j.spec + ' on ' + PermSim.oct(j.mode) + (j.dir ? ' folder' : '') + ' umask ' + PermSim.oct(j.umask) + ': real ' + (real[i][1] ? 'invalid' : real[i][0].toString(8)) + ', sim ' + (m == null ? 'invalid' : m.toString(8))); });
}

/* ---- 2. the kernel, with three real uids: ana (owner, group lab), ben (group lab), eve (others) ---- */
const USERS = { ana: ['ana', 'lab'], ben: ['ben', 'lab'], eve: ['eve'] };
const IDS = { ana: 42001, ben: 42002, eve: 42003, lab: 42010, root: 0 };
const asUser = `
import json,os,sys,subprocess,shutil
IDS=${JSON.stringify(IDS)}; USERS=${JSON.stringify(USERS)}
def build(base,tree,u,g):
    for k,n in tree.items():
        p=os.path.join(base,k)
        if 'd' in n: os.mkdir(p); build(p,n['d'],n.get('u',u),n.get('g',g))
        else: open(p,'w').write(n.get('t',''))
        os.chown(p,IDS[n.get('u',u)],IDS[n.get('g',g)]); os.chmod(p,n['m'])
def become(user):
    os.setgroups([IDS[g] for g in USERS[user]]); os.setgid(IDS[user]); os.setuid(IDS[user])
`;
if (isRoot) {
  const mode = () => one([0o755, 0o750, 0o700, 0o711, 0o740, 0o444, 0o111, 0o070, 0o007, 0o770, 0o775, 0o777, 0o1777, 0o555, 0o300, Math.floor(rnd() * 512)]);
  const fmode = () => one([0o644, 0o640, 0o600, 0o604, 0o044, 0o444, 0o666, Math.floor(rnd() * 512)]);
  const jobs = Array.from({ length: 120 }, () => ({ a: { u: 'ana', g: 'lab', m: mode(), d: { 'f.txt': { u: one(['ana', 'ben']), g: 'lab', m: fmode(), t: 'x' }, b: { u: one(['ana', 'eve']), g: 'lab', m: mode(), d: { 'g.txt': { u: 'ana', g: one(['lab', 'eve']), m: fmode(), t: 'y' } } } } } }));
  const real = py(asUser + `
jobs=json.load(sys.stdin); out=[]
def t(f):
    try: f(); return True
    except PermissionError: return False
def rd(p): os.close(os.open(p,os.O_RDONLY))
def wr(p): os.close(os.open(p,os.O_WRONLY))
def rm(p): os.rename(p,p+'~'); os.rename(p+'~',p)      # the same rights as deleting it
for i,tree in enumerate(jobs):
    top='k%d'%i; os.mkdir(top); os.chmod(top,0o755); build(top,tree,'root','root'); row={}
    for user in USERS:
        r,w=os.pipe(); pid=os.fork()
        if not pid:
            become(user); res=[]
            for p in ('a','a/f.txt','a/b','a/b/g.txt'):
                q=top+'/'+p; d=p in('a','a/b')
                res.append([t(lambda: os.listdir(q)) if d else t(lambda: rd(q)), None if d else t(lambda: wr(q)), t(lambda: os.chdir(os.getcwd()+'/'+q) or os.chdir('/'+'../'*0+here)) if d else None, None if p=='a' else t(lambda: rm(q))])
            os.write(w,json.dumps(res).encode()); os._exit(0)
        os.close(w); row[user]=json.loads(os.read(r,65536)); os.close(r); os.waitpid(pid,0)
    out.append(row)
print(json.dumps(out))`.replace('jobs=json', 'here=os.getcwd(); jobs=json'), jobs);
  jobs.forEach((tree, i) => {
    const s = new PermSim({ users: USERS, user: 'ana', tree });
    for (const u in USERS) ['a', 'a/f.txt', 'a/b', 'a/b/g.txt'].forEach((p, k) => {
      const r = real[i][u][k], c = w => s.can(u, '/' + p, w).ok;
      ok(c('r') === r[0], u + ' reads ' + p + ': real ' + r[0] + ' ' + JSON.stringify(tree)); if (r[1] !== null) ok(c('w') === r[1], u + ' writes ' + p + ': real ' + r[1]);
      if (r[2] !== null) ok(c('x') === r[2], u + ' enters ' + p + ': real ' + r[2]); if (r[3] !== null) ok(c('d') === r[3], u + ' deletes ' + p + ': real ' + r[3] + ' ' + JSON.stringify(tree));
    });
  });
} else console.log('not root: parts 2 and 3 are skipped');

/* ---- 3. the same lines in bash and in the simulator ---- */
const TREE = () => ({ w: { u: 'ana', g: 'lab', m: 0o755, d: { 'notes.txt': { m: 0o640, t: 'one\ntwo\nthree\n' }, 'pub.txt': { m: 0o666, t: 'open\n' }, 'none.txt': { m: 0o044, t: 'no\n' }, 'hello.sh': { m: 0o644, t: '#!/bin/bash\necho "Hello"\necho "word" > "$(dirname "$0")/ran.txt"\n' },
  window: { m: 0o444, d: { 'bird.txt': { m: 0o644, t: 'bird\n' } } }, tunnel: { m: 0o111, d: { 'mole.txt': { m: 0o644, t: 'mole\n' } } }, shelf: { m: 0o555, d: { 'old.txt': { m: 0o444, t: 'old\n' }, 'keep.txt': { m: 0o444, t: 'keep\n' } } },
  other: { u: 'ben', m: 0o775, d: { 'b.txt': { u: 'ben', m: 0o644, t: 'b\n' }, 'c.txt': { u: 'ben', m: 0o600, t: 'c\n' } } }, sub: { m: 0o755, d: { deep: { m: 0o757, d: { 'z.txt': { m: 0o646, t: 'z\n' } } } } } } } });
const LINES = [
  ['cat notes.txt', 'cat none.txt', 'cat nofile', 'cat window/bird.txt', 'cat tunnel/mole.txt', 'cat other/c.txt', 'cat window', 'head -n 2 notes.txt', 'tail -1 notes.txt', 'wc -l notes.txt', 'cat notes.txt | grep -c o', 'sort notes.txt | head -1'],
  ['ls', 'ls window', 'ls tunnel', 'ls -l window', 'ls nofile', 'ls -ld window tunnel shelf other', 'ls -l notes.txt none.txt', 'ls -l shelf | tail -n 2', 'ls sub shelf', 'ls -R sub', 'ls *.txt', 'ls */*.txt'],
  ['./hello.sh', 'bash hello.sh; cat ran.txt', 'chmod u+x hello.sh; ./hello.sh && ls -l hello.sh', 'chmod +x hello.sh; stat -c "%a %A %U %G %n" hello.sh', './nofile', './sub'],
  ['chmod 600 notes.txt; stat -c %a notes.txt', 'chmod 999 notes.txt 2>/dev/null; echo $?', 'chmod u+r none.txt && cat none.txt > word.txt; cat word.txt', 'chmod 644 other/b.txt', 'chmod 644 nofile', 'chmod g-w,o=r pub.txt; ls -l pub.txt', 'chmod -R go-w sub; find sub -perm -o=w'],
  ['rm -f shelf/old.txt', 'chmod u+w shelf; rm -f shelf/old.txt; chmod u-w shelf; ls shelf; stat -c %a shelf', 'rm -f other/b.txt; ls other', 'rmdir sub', 'rm sub', 'rm nofile', 'rm -r sub; ls sub', 'rm -rf shelf'],
  ['umask', 'umask 077; mkdir v; echo s > v/k; stat -c "%a %n" v v/k', 'umask 027; umask; umask -S', 'touch t; stat -c %a t', 'umask 022; mkdir -p a/b/c; stat -c %a a a/b a/b/c', 'mkdir -m 700 p; stat -c %a p', 'mkdir v', 'mkdir shelf/x', 'touch shelf/x', 'echo hi > shelf/x', 'echo hi > none.txt; echo $?'],
  ['find . -perm -o=w', 'find . -type f -perm -o+w 2>/dev/null | sort', 'find . -perm /022 2>/dev/null | sort', 'find sub -type d', 'find . -name "*.sh"', 'find sub -perm -o=w -exec chmod o-w {} +; ls -ld sub/deep sub/deep/z.txt', 'chmod o-r $(find sub -type f); stat -c %a sub/deep/z.txt', 'find sub -type f | xargs chmod 600; stat -c %a sub/deep/z.txt', 'find sub ! -perm 757'],
  ['cd window', 'cd tunnel && pwd | grep -c tunnel', 'cd tunnel; cat mole.txt; ls', 'cd nofile', 'cd notes.txt', 'cp notes.txt copy.txt; stat -c %a copy.txt', 'cp other/c.txt x', 'cp notes.txt shelf/', 'mv notes.txt n2.txt; ls n2.txt', 'mv shelf/old.txt .', 'mv notes.txt shelf/', 'cp hello.sh sub/; ls sub'],
  ['chown ben notes.txt', 'chgrp lab notes.txt; ls -l notes.txt', 'chown root notes.txt', 'chown ana:lab other/b.txt', 'echo "$(cat notes.txt | wc -l) lines" > "a file.txt"; cat "a file.txt"', "echo 'it is $HOME' \"and $(echo x)\"", 'false || echo no; true && echo yes', 'cat < notes.txt | tail -1', 'echo a >> pub.txt; cat pub.txt', 'id -un', 'whoami; echo done', 'ls -a sub', 'cat other/b.txt other/c.txt', 'grep two notes.txt none.txt', 'echo x; # a comment', 'cat -n notes.txt']
];
if (isRoot) {
  // names for the uids, only inside a private copy of /etc/passwd and /etc/group (unshare), never in the real ones
  const names = Object.keys(USERS).map(u => u + ':x:' + IDS[u] + ':' + IDS[u] + '::/w:/bin/bash').join('\n') + '\n', groups = ['ana', 'ben', 'eve', 'lab'].map(g => g + ':x:' + IDS[g] + ':' + (g === 'lab' ? 'ana,ben' : '')).join('\n') + '\n';
  const jobs = LINES.flat().map(line => ({ line, tree: TREE() }));
  const code = asUser + `
import tempfile
jobs=json.load(sys.stdin); out=[]
def bind(name,extra):
    f=tempfile.NamedTemporaryFile('w',delete=False,dir='.'); f.write(open(name).read()+extra); f.close(); os.chmod(f.name,0o644)
    if subprocess.run(['mount','--bind',f.name,name],capture_output=True).returncode: print('null'); sys.exit()
bind('/etc/passwd',${JSON.stringify(names)}); bind('/etc/group',${JSON.stringify(groups)})
for i,j in enumerate(jobs):
    top='s%d'%i; os.mkdir(top); os.chmod(top,0o755); build(top,j['tree'],'root','root')
    r=subprocess.run(['bash','--norc','-c','umask 022; cd "$1/w"; eval "$2"','bash',os.path.abspath(top),j['line']],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,
        preexec_fn=lambda: become('ana'),env={'PATH':'/usr/bin:/bin','LC_ALL':'C.UTF-8','HOME':'/w','USER':'ana'})
    out.append([r.stdout,r.returncode])
print(json.dumps(out))`;
  const r = spawnSync('unshare', ['-m', 'python3', '-c', code], { input: JSON.stringify(jobs), encoding: 'utf8', cwd: tmp, maxBuffer: 1 << 28 });
  const real = r.status === 0 ? JSON.parse(r.stdout) : null;
  if (!real) console.log('part 3 skipped: no private mounts here (' + (r.stderr || '').trim().split('\n').pop() + ')');
  else jobs.forEach((j, i) => {
    const s = new PermSim({ users: USERS, user: 'ana', cwd: '/w', home: { ana: '/w' }, tree: j.tree }), got = s.run(j.line);
    // not compared: dates, sizes of folders, block totals, curly quotes, column padding, names in columns or lines, and the order of what find and rm -r walk through
    const same = (t, dir) => t.replace(/bash: line \d+: /g, 'bash: ').replace(/[\u2018\u2019]/g, "'").replace(/^total \d+\n/gm, '').replace(/[A-Z][a-z]{2} +\d+ +\d\d:\d\d/g, 'DATE').replace(/^(d\S+ \d+ \S+ +\S+) +\d+/gm, '$1 SIZE').replace(/^(d\S+) +\d+/gm, '$1 N').replace(/^Try '.*\n/gm, '').split('\n').sort((a, b) => /^(find|rm -r)/.test(j.line) ? (a < b ? -1 : 1) : 0).join('\n').replace(/[ \n]+/g, ' ').trim();
    ok(same(real[i][0]) === same(got.out), j.line + '\n   real: ' + JSON.stringify(real[i][0]) + '\n   sim:  ' + JSON.stringify(got.out));
    ok((real[i][1] === 0) === (got.code === 0), j.line + ': exit ' + real[i][1] + ', sim ' + got.code);
  });
}

/* ---- 4. the missions ---- */
const { TOP, room } = M;
const SOLVE = {
  numbers: v => ['cd 2-numbers', ...v.numbers.map(([f, m]) => 'chmod ' + M.oct(m) + ' ' + f)],
  run: () => ['cd 3-run', 'chmod u+x hello.sh', './hello.sh'], owner: () => ['cd 4-owner', 'chmod u+r locked.txt', 'cat locked.txt > word.txt'],
  doors: v => ['cd 5-doors', 'cat tunnel/' + v.doors.tunnel[0] + '.txt > tunnel.txt', 'chmod u+x window', 'cat window/' + v.doors.window[0] + '.txt > window.txt'],
  delete: v => ['cd 7-delete', 'chmod u+w shelf', 'rm shelf/' + v.delete.old + '.txt', 'y', 'chmod u-w shelf'],
  umask: v => ['cd 8-umask', 'umask ' + M.oct(v.umask), 'mkdir vault', 'echo secret > vault/key.txt'],
  audit: () => ['cd 9-audit', 'find . -perm -o=w -exec chmod o-w {} +']
};
const WRONG = {   // tempting ways that must not pass
  numbers: ['chmod 777 2-numbers/*'], run: ['chmod +x 3-run/hello.sh', './3-run/hello.sh'], owner: ['chmod 644 4-owner/locked.txt', 'cat 4-owner/locked.txt > 4-owner/word.txt'],
  doors: ['chmod 755 5-doors/window 5-doors/tunnel'], delete: v => ['chmod u+w 7-delete/shelf/' + v.delete.old + '.txt', 'rm -f 7-delete/shelf/' + v.delete.old + '.txt'],
  umask: ['mkdir 8-umask/vault', 'echo s > 8-umask/vault/key.txt'], audit: ['chmod -R 755 9-audit']
};
const cases = [];
for (let i = 0; i < 60; i++) {
  const v = M.values(rnd), snap = s => { s.collect = true; return s.snapshot(TOP); }, by = (l, id) => l.filter(c => c.id.split('-')[0] === id);
  const s0 = snap(room(v)), c0 = M.checks(s0, v); cases.push({ v, tree: s0, checks: c0 });
  for (const m of M.LIST) {
    ok(m.hints(M.pub(v)).length === 3 && m.steps(M.pub(v)).length > 1, m.id + ' has its texts');
    if (m.kind === 'answer') continue;
    ok(by(c0, m.id).length > 1 && by(c0, m.id).some(c => !c.ok), m.id + ' starts solved');
    const s = room(v); let out = ''; for (const l of SOLVE[m.id](v)) out += s.run(l).out;
    const c = M.checks(snap(s), v); cases.push({ v, tree: snap(s), checks: c });
    ok(by(c, m.id).every(x => x.ok), m.id + ' is not solved by its hint: ' + JSON.stringify(by(c, m.id).filter(x => !x.ok)) + out);
    const w = room(v); for (const l of typeof WRONG[m.id] === 'function' ? WRONG[m.id](v) : WRONG[m.id]) w.run(l);
    const cw = M.checks(snap(w), v); cases.push({ v, tree: snap(w), checks: cw });
    ok(by(cw, m.id).some(x => !x.ok), m.id + ' is solved by a wrong way');
  }
  const s = room(v); for (const m in SOLVE) { s.run('cd ' + TOP); SOLVE[m](v).forEach(l => s.run(l)); s.run('umask 022'); }
  const all = M.checks(snap(s), v); cases.push({ v, tree: snap(s), checks: all }); ok(all.every(c => c.ok), 'all missions together: ' + JSON.stringify(all.filter(c => !c.ok)));
  // mission 6: the rule in words is the kernel's rule of the simulator
  const k = v.kernel, ks = new PermSim({ users: { u: ['u', 'c'], g: ['g', 'c'], o: ['o'] }, user: 'u', tree: { class: { u: 'u', g: 'c', m: k.class, d: { 'plan.txt': { m: k.plan }, 'quiz.txt': { m: k.quiz }, 'start.sh': { m: k.start }, vault: { m: k.vault, d: { 'key.txt': { m: k.key } } } } } } });
  for (const who of 'ugo') for (const [act, what] of [['read', 'plan'], ['write', 'quiz'], ['read', 'quiz'], ['run', 'start'], ['read', 'key'], ['write', 'key'], ['delete', 'key'], ['delete', 'plan'], ['list', 'vault']])
    ok(M.may(k, who, act, what) === ks.can(who, '/' + M.PATH[what], { read: 'r', list: 'r', write: 'w', run: 'x', delete: 'd' }[act]).ok, 'kernel: ' + who + ' ' + act + ' ' + what);
  k.ask.forEach(q => ok(M.why(k, q).length > 20, 'why ' + q));
}
{
  const out = py(`
import importlib.util,json,sys
sys.path.insert(0,${JSON.stringify(PRAC)})
sp=importlib.util.spec_from_file_location('p',${JSON.stringify(PRAC + '/playgrounds/permissions.py')}); P=importlib.util.module_from_spec(sp); sp.loader.exec_module(P)
cases=json.load(sys.stdin); import random
own=[]
for i in range(60):
    r=random.Random(i); own.append(P.values(lambda label,n: r.randrange(n)))
def ans(v): return [['%03o'%m for _f,m in v['read']], ['yes' if P.may(v['kernel'],*q) else 'no' for q in v['kernel']['ask']]]
print(json.dumps({'missions':P.MISSIONS,'folder':P.FOLDER,'fix':[P.fixture(c['v']) for c in cases[:20]],'checks':[P.checks({'tree':c['tree']},c['v'],None,{}) for c in cases],
 'own':[{'v':v,'fix':P.fixture(v),'pub':P.public(v),'ans':ans(v)} for v in own],
 'say':[[P.check_answer('read',v,['640','0755','1']),P.check_answer('kernel',v,['yes']*6)] for v in own]}))`, cases);
  const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + '\n   ' + JSON.stringify(a).slice(0, 400) + '\n   ' + JSON.stringify(b).slice(0, 400));
  const sorted = o => o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().reduce((r, k) => (r[k] = sorted(o[k]), r), {}) : Array.isArray(o) ? o.map(sorted) : o;
  eq(out.missions, M.LIST.map(m => ({ id: m.id, n: m.n, title: m.title, xp: m.xp, kind: m.kind })), 'the mission lists'); ok(out.folder === M.FOLDER, 'the folder name');
  out.fix.forEach((f, i) => eq(sorted(f), sorted(M.fixture(cases[i].v)), 'fixture ' + i));
  out.checks.forEach((c, i) => eq(c.map(x => [x.id, x.label, x.ok, x.why]), cases[i].checks.map(x => [x.id, x.label, x.ok, x.why]), 'checks ' + i));
  out.own.forEach((o, i) => {
    eq(sorted(o.fix), sorted(M.fixture(o.v)), 'server fixture ' + i); eq(sorted(o.pub), sorted(M.pub(o.v)), 'public values ' + i);
    ok(M.checkAnswer('read', o.v, o.ans[0]).ok && M.checkAnswer('kernel', o.v, o.ans[1]).ok, 'server answers ' + i);
    const a = M.checkAnswer('read', o.v, ['640', '0755', '1']), b = M.checkAnswer('kernel', o.v, Array(6).fill('yes'));
    eq(out.say[i], [[a.ok, a.msg, a.marks], [b.ok, b.msg, b.marks]], 'answer messages ' + i);
  });
}

/* ---- 5. the lesson ---- */
{
  const html = fs.readFileSync(VIZ + 'permissions-lesson.html', 'utf8'), src = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>')), SC = [];
  const item = t => (k, ...a) => ({ k, t }), names = ['box', 'circ', 'slot', 'txt', 'code', 'pill', 'arr', 'btn', 'link', 'raw', 'note', 'letter', 'proc', 'line', 'tok', 'sem'];
  new Function('$', 'scene', 'goTo', 'startLesson', 'PermSim', ...names, src)(() => ({}), (o, init, beats, view) => SC.push({ ...o, init, beats, view }), () => {}, () => {}, PermSim, ...names.map(item));
  const shown = {};   // chapter:step -> the text of its terminal
  for (const sc of SC) {
    const m = sc.init();
    sc.beats.forEach((b, i) => {
      const at = sc.id + ':' + (i + 1); ok(b.cap && b.do.length && b.do.every(f => typeof f === 'function'), 'lesson step ' + at);
      b.do.forEach(f => { f(m); const items = sc.view(m).filter(Boolean), keys = items.map(x => x.k); ok(new Set(keys).size === keys.length, 'lesson ' + at + ': two items with one name'); });
      shown[at] = (m.log || []).map(l => l[0].replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')).join('\n');
      ok(!/command not found|No such file|not supported|missing operand|invalid/.test(shown[at]), 'lesson ' + at + ': ' + shown[at]);
    });
  }
  const has = (at, re, not) => ok(re.test(shown[at]) !== !!not, 'lesson ' + at + (not ? ' must not show ' : ' must show ') + re + '\n' + shown[at]);
  has('1who:6', /sokha class .*notes\.txt/); has('4chmod:1', /-rw-r--r--[^]*-rw-r-----/); has('4chmod:3', /Operation not permitted/); has('4chmod:4', /changing ownership.*not permitted/); has('4chmod:5', /Permission denied/); has('4chmod:7', /\nHello$/);
  has('5rule:2', /Friday/); has('5rule:3', /Friday/); has('5rule:4', /denied/); has('5rule:6', /vanna\$ cat quiz\.txt\nten questions\ndara\$ cat quiz\.txt\ncat: .*denied/); has('5rule:8', /ten questions/);
  has('6dirs:3', /beach\.txt  party\.txt\n.*\ncat: .*denied/); has('6dirs:4', /ls: .*denied\n.*\nsun and sand/); has('7delete:3', /denied|not permitted/, true); has('7delete:3', /ls shelf\nkeep\.txt$/); has('7delete:5', /rm: .*denied/); has('7delete:7', /drwxrwxrwt[^]*rm: .*not permitted/);
  has('8umask:1', /drwxr-xr-x .* new\n-rw-r--r-- .* new\.txt/); has('8umask:5', /drwxr-x--- .* a\n-rw-r----- .* a\.txt/); has('8umask:6', /-rw-r--r-- .* b\.txt/); has('8umask:7', /-rw------- .* key\.txt/);
  has('9audit:3', /find \. -perm -o=w\n\.\/data\n\.\/web\/style\.css$/); has('9audit:5', /find \. -perm -o=w$/); has('9audit:6', /-rw------- .* marks\.csv[^]*-rwxr-xr-x .* marks\.csv/);
}
console.log(n + ' checks, ' + fails + ' failed'); process.exitCode = fails ? 1 : 0;
