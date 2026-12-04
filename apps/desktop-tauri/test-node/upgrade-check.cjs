'use strict';
/* K3-09 M6c-1 — upgrading an install laid down by Koda 0.2.2 over the SHRUNK stage.
   Koda no longer ships the daemon, harness and Pi package trees (86 files in 7 directories: M6a/M6b removed every
   spawn), so a real 0.2.x prefix holds 88 files this release does not stage. This check freezes such a prefix and runs
   the REAL packaging/install.sh over it (temp HOME and prefix only):
     (a) the layout check tolerates it, before anything else;
     (b) the update retires the 86 package files and KEEPS the seven now-empty directories (they are only tolerated on
         update; --uninstall is the one place that takes them away);
     (c) a second run is a no-op;
     (d) an extra file inside a retired directory is never deleted: --uninstall keeps the directory and warns;
     (e) a retired directory that is a symlink is never followed (function-level, and the run refuses before touching);
     (f) a symlink or a directory sitting at a retired FILE path is not removed;
     (g) an undeclared file elsewhere still fails the layout check;
     (h) a partially retired prefix (half the files already gone) upgrades cleanly.
   Run: node apps/desktop-tauri/test-node/upgrade-check.cjs — Linux only (install.sh is the Linux installer). */
if (process.platform === 'win32') {
  console.log('upgrade-check: 0 passed — SKIPPED on Windows: install.sh is the Linux installer (its twin is windows-runtime-check.cjs)');
  process.exit(0);
}
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const T = require('./tmpdirs.cjs');
const L = require('../packaging/lib.cjs');

const crate = path.resolve(__dirname, '..');
const SCRIPT = path.join(crate, 'packaging', 'install.sh');
const ARCHIVE = L.RUNTIME_ARCHIVE;
const FLAT = L.STAGED.filter(n => n !== ARCHIVE); // the six flat files a stage has now (the archive becomes PREFIX/runtime)
const RETIRED = L.RETIRED_LEGACY_FILES;
const RETIRED_DIRS = L.RETIRED_LEGACY_DIRS;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let passed = 0;
const test = (_name, fn) => { fn(); passed += 1; };

/* A real (small) runtime archive shaped like packaging/runtime/build-runtime.cjs output: `./…` members at the runtime
   root and a `node` that execs THIS process' node, so the extracted node really is the one that verifies the stage. */
function runtimeArchive(dir) {
  const root = path.join(T.make('koda-m6c-rt-'), 'rt');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'node'), `#!/bin/sh\necho koda-runtime-node-ran >&2\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
  const out = path.join(dir, ARCHIVE);
  const r = cp.spawnSync('tar', ['-czf', out, '-C', root, '.'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `tar failed: ${r.stderr}`);
  fs.chmodSync(out, 0o644); // tar follows the umask; build.cjs stages the archive 0644
  return out;
}
function stage() {
  const dir = T.make('koda-m6c-stage-');
  fs.writeFileSync(path.join(dir, 'koda'), '#!/bin/sh\necho toy binary\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, L.TRANSCRIBE_BIN), '#!/bin/sh\necho toy transcriber\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'koda-launcher'), L.launcherText(), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'koda.png'), 'png-bytes', { mode: 0o644 });
  fs.writeFileSync(path.join(dir, `${L.IDENTIFIER}.desktop`), L.desktopText(), { mode: 0o644 });
  runtimeArchive(dir);
  const files = {};
  for (const n of L.STAGED) files[n] = sha(fs.readFileSync(path.join(dir, n)));
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ identifier: L.IDENTIFIER, version: '0.2.3-toy', r6_sha256: L.checkR6(crate),
    provenance: { head: 'a'.repeat(40), clean: true, dirty_entries: 0 }, files }, null, 2) + '\n', { mode: 0o644 });
  return dir;
}
function env() {
  const home = T.make('koda-m6c-inst-'); const root = path.join(home, 'project'); fs.mkdirSync(root);
  return { home, root, prefix: path.join(home, 'share', 'koda'), apps: path.join(home, 'share', 'applications') };
}
/* Writes a file inside `root`, parents included, with the modes a real install has (0755 / 0644): this shell runs with
   umask 002, and a 0775 directory is (rightly) refused by the layout check. */
function rooted(root, rel, body, mode = 0o644) {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  for (let d = path.dirname(file); d.startsWith(`${root}/`); d = path.dirname(d)) fs.chmodSync(d, 0o755);
  fs.writeFileSync(file, body, { mode });
  fs.chmodSync(file, mode);
  return file;
}
/* An installed prefix exactly as Koda 0.2.2 left it: the six flat files, the extracted runtime, receipt.json and the 86
   package files inside the seven directories. Only the temp prefix is ever written. */
function oldPrefix(e) {
  for (const n of FLAT) rooted(e.prefix, n, `0.2.2 ${n}\n`, 0o755);
  for (const rel of RETIRED) rooted(e.prefix, rel, `// 0.2.2: still shipped then\n`);
  rooted(e.prefix, 'runtime/node', '#!/bin/sh\nexit 0\n', 0o755);
  const files = {};
  for (const n of FLAT) files[n] = sha(fs.readFileSync(path.join(e.prefix, n)));
  fs.writeFileSync(path.join(e.prefix, 'receipt.json'), JSON.stringify({ identifier: L.IDENTIFIER, version: '0.2.2', r6_sha256: L.checkR6(crate),
    provenance: { head: 'b'.repeat(40), clean: true, dirty_entries: 0 }, files }, null, 2) + '\n', { mode: 0o644 });
  return e;
}
const run = (args, e) => cp.spawnSync('sh', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: e.home } });
const install = (st, e) => run([st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root], e);
const uninstall = e => run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
/* Every path under `dir` with its type, bytes and link target: «nothing changed» and «exactly this tree» both compare it. */
function treeBytes(dir) {
  const out = [];
  const walk = (d, rel) => { for (const n of fs.readdirSync(d).sort()) {
    const f = path.join(d, n), r = `${rel}/${n}`, st = fs.lstatSync(f);
    if (st.isSymbolicLink()) out.push(`${r} -> ${fs.readlinkSync(f)}`);
    else if (st.isDirectory()) { out.push(`${r}/`); if (rel !== '/runtime') walk(f, r); }
    else out.push(`${r} ${sha(fs.readFileSync(f))}`);
  } };
  walk(dir, '');
  return out.join('\n');
}
const exists = (e, rel) => fs.existsSync(path.join(e.prefix, ...rel.split('/')));
// What a retired directory may still hold once the package files are gone: only the retired directories below it.
const childDirs = d => RETIRED_DIRS.filter(o => path.posix.dirname(o) === d).map(o => path.posix.basename(o)).sort();
const tempsLeft = e => (fs.existsSync(path.dirname(e.prefix)) ? fs.readdirSync(path.dirname(e.prefix)).filter(n => n.startsWith('.runtime.')) : []);

test('(a) the layout check tolerates a full 0.2.2 prefix: its 86 package files and 7 directories, nothing else', () => {
  const e = oldPrefix(env());
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  for (const rel of RETIRED) assert.ok(exists(e, rel), rel);
  for (const d of RETIRED_DIRS) assert.ok(fs.lstatSync(path.join(e.prefix, d)).isDirectory(), d);
  // and it is still not a free-for-all: a link or a special file inside a retired directory is refused
  const link = path.join(e.prefix, 'desktop-pi', 'extra-link.cjs');
  fs.symlinkSync('/etc/passwd', link);
  assert.match(L.checkInstalledLayout(e.prefix).join(), /desktop-pi\/extra-link\.cjs is a symlink/);
});

test('(b) the real install.sh update retires all 86 package files and keeps the seven now-empty directories', () => {
  const st = stage(), e = oldPrefix(env());
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stderr, /koda-runtime-node-ran/, 'the extracted runtime node ran the verification');
  for (const rel of RETIRED) assert.equal(exists(e, rel), false, `${rel} retired`);
  for (const d of RETIRED_DIRS) {
    const abs = path.join(e.prefix, d);
    const stat = fs.lstatSync(abs);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), `${d} is still a real directory`);
    assert.deepEqual(fs.readdirSync(abs).sort(), childDirs(d), `${d} holds no package file any more`);
  }
  // exactly the new stage, the receipt, the runtime and those seven tolerated (empty) directories
  const all = treeBytes(e.prefix).split('\n').map(l => l.replace(/ [0-9a-f]{64}$/, ''));
  const top = all.filter(l => /^\/[^/]+\/?$/.test(l) && l !== '/runtime/' && !RETIRED_DIRS.some(d => l === `/${d}/`)).map(l => l.replace(/^\//, '').replace(/\/$/, ''));
  assert.deepEqual(top.sort(), [...FLAT, 'receipt.json'].sort(), 'the tree is the new stage plus the receipt');
  assert.deepEqual(all.filter(l => l.startsWith('/runtime/')).sort(), ['/runtime/', '/runtime/node'], 'and the runtime the archive holds');
  for (const d of RETIRED_DIRS) assert.ok(all.includes(`/${d}/`), `${d} is tolerated`);
  assert.deepEqual(L.checkInstalledLayout(e.prefix), [], 'and the layout verifies');
});

test('(c) a second run over the upgraded prefix is a no-op', () => {
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const before = treeBytes(e.prefix);
  const again = install(st, e);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.equal(treeBytes(e.prefix), before, 'nothing changed, byte for byte');
  assert.deepEqual(tempsLeft(e), [], 'no temp leftovers');
});

test('(d) an extra file inside a retired directory is never deleted: --uninstall keeps the directory and warns', () => {
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const note = path.join(e.prefix, 'desktop-pi', 'user-note.txt');
  fs.writeFileSync(note, 'not ours', { mode: 0o644 });
  const r = uninstall(e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(fs.readFileSync(note, 'utf8'), 'not ours', 'the user file survives');
  assert.ok(fs.lstatSync(path.join(e.prefix, 'desktop-pi')).isDirectory(), 'the directory holding it stays');
  assert.match(r.stdout, /Kept .*desktop-pi: it still holds files that are not ours/, 'and the run says so');
  for (const n of [...FLAT, 'receipt.json']) assert.equal(exists(e, n), false, `${n} removed`);
  assert.equal(exists(e, 'runtime'), false, 'the runtime is gone');
});

test('(e) a retired directory that is a symlink is never followed', () => {
  // the removal primitive on its own, the way install.sh defines it (rmdir, never rm -r)
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const fn = /^remove_retired_dirs\(\) \{\n[\s\S]*?^\}\n/m.exec(src);
  assert.ok(fn, 'remove_retired_dirs is defined at the top level of install.sh');
  const base = T.make('koda-m6c-dirs-'); const prefix = path.join(base, 'p'); const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(prefix, 'real-empty'), { recursive: true });
  fs.mkdirSync(path.join(outside), { recursive: true }); fs.writeFileSync(path.join(outside, 'precious'), 'keep');
  fs.symlinkSync(outside, path.join(prefix, 'legacy-link'));
  const script = `set -eu\nPREFIX=${JSON.stringify(prefix)}\nRETIRED_DIRS="legacy-link real-empty absent"\nnote() { printf '%s\\n' "$*" >&2; }\npath_crosses_link() { rel="$1"; walk="$PREFIX"; while :; do case "$rel" in */*) ;; *) return 1 ;; esac; walk="$walk/\${rel%%/*}"; rel="\${rel#*/}"; if [ -L "$walk" ]; then return 0; fi; done; }\n${fn[0]}\nremove_retired_dirs\n`;
  const r = cp.spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.lstatSync(path.join(prefix, 'legacy-link')).isSymbolicLink(), 'the symlink is not a directory to remove');
  assert.equal(fs.readFileSync(path.join(outside, 'precious'), 'utf8'), 'keep', 'and its target is untouched');
  assert.equal(fs.existsSync(path.join(prefix, 'real-empty')), false, 'a real empty directory goes');
  // and the real run refuses the same prefix before removing anything
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const outsideRun = T.make('koda-m6c-out-'); fs.writeFileSync(path.join(outsideRun, 'precious'), 'keep');
  fs.rmSync(path.join(e.prefix, 'desktop-harness'), { recursive: true }); // the (empty) tolerated directory, replaced by a link
  fs.symlinkSync(outsideRun, path.join(e.prefix, 'desktop-harness'));
  const before = treeBytes(e.prefix);
  const refused = uninstall(e);
  assert.equal(refused.status, 1, refused.stderr + refused.stdout);
  assert.match(refused.stderr, /unsafe installed layout/);
  assert.equal(treeBytes(e.prefix), before, 'nothing inside the prefix was removed');
  assert.equal(fs.readFileSync(path.join(outsideRun, 'precious'), 'utf8'), 'keep', 'and nothing outside either');
});

test('(f) a symlink or a directory at a retired FILE path is left alone, and the run finishes', () => {
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const outside = path.join(T.make('koda-m6c-file-'), 'external.txt'); fs.writeFileSync(outside, 'precious');
  const linkAt = path.join(e.prefix, 'desktop-daemon', 'src', 'cli.cjs');
  fs.symlinkSync(outside, linkAt);
  const dirAt = path.join(e.prefix, 'desktop-pi', 'adapter.cjs');
  fs.mkdirSync(dirAt); fs.writeFileSync(path.join(dirAt, 'keep.txt'), 'user data');
  const r = uninstall(e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.lstatSync(linkAt).isSymbolicLink(), 'the symlink at a retired path is kept');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'precious', 'and its target is untouched');
  assert.equal(fs.readFileSync(path.join(dirAt, 'keep.txt'), 'utf8'), 'user data', 'the directory at a retired path is kept');
  assert.match(r.stdout, /Kept .*desktop-daemon\/src: it still holds files that are not ours/, 'with a warning per kept directory');
  for (const n of [...FLAT, 'receipt.json']) assert.equal(exists(e, n), false, `${n} removed`);
});

test('(g) an undeclared file elsewhere is still an unsafe layout: the update aborts and touches nothing', () => {
  const st = stage(), e = oldPrefix(env());
  rooted(e.prefix, 'notes-from-the-user.txt', 'keep');
  const before = treeBytes(e.prefix);
  const r = install(st, e);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr, /unexpected installed file: notes-from-the-user\.txt/);
  assert.equal(treeBytes(e.prefix), before, 'nothing was installed or removed');
  assert.deepEqual(tempsLeft(e), [], 'no temp leftovers');
});

test('(h) a partial 0.2.2 install (half the package files already gone) upgrades cleanly', () => {
  const st = stage(), e = oldPrefix(env());
  const gone = RETIRED.filter((_, i) => i % 2 === 0);
  for (const rel of gone) fs.rmSync(path.join(e.prefix, ...rel.split('/')));
  assert.deepEqual(L.checkInstalledLayout(e.prefix), [], 'a half-retired prefix is tolerated too');
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const rel of RETIRED) assert.equal(exists(e, rel), false, `${rel} is gone`);
  for (const d of RETIRED_DIRS) assert.deepEqual(fs.readdirSync(path.join(e.prefix, d)).sort(), childDirs(d), `${d} holds no package file any more`);
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
});

/* (i)-(l) review-4e54cc3a315a07e6 R1-001/R1-002: the removal of the empty package directories must not depend on the
   installed runtime (it is already gone by the retry after a kept directory) and must be as silent as the baseline. */
test('(i) the install.sh fallback list of package directories cannot drift from lib.cjs RETIRED_LEGACY_DIRS', () => {
  const m = /^LEGACY_DIRS_FALLBACK="([^"]*)"$/m.exec(fs.readFileSync(SCRIPT, 'utf8'));
  assert.ok(m, 'install.sh carries the literal fallback list of package directories');
  assert.deepEqual(m[1].split(' '), [...L.RETIRED_LEGACY_DIRS], 'same 7 paths, same deepest-first order');
});

test('(j) a directory kept by the first --uninstall is removed by the retry, after the runtime is gone', () => {
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const note = path.join(e.prefix, 'desktop-pi', 'user-note.txt');
  fs.writeFileSync(note, 'not ours', { mode: 0o644 });
  const first = uninstall(e);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.equal(fs.readFileSync(note, 'utf8'), 'not ours', 'the user file survives, and so does its directory');
  assert.equal(exists(e, 'runtime'), false, 'and the runtime is already gone: the retry cannot ask it anything');
  fs.rmSync(note); // the human moves the file out of the way
  const again = uninstall(e);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  for (const d of RETIRED_DIRS) assert.equal(exists(e, d), false, `${d} removed by the retry`);
  assert.equal(fs.existsSync(e.prefix), false, 'the prefix is fully gone once nothing of the user is left in it');
  assert.doesNotMatch(again.stdout + again.stderr, /still holds files that are not ours/, 'and it does not claim to keep it');
});

test('(k) --uninstall with no usable runtime still rmdirs the empty package directories', () => {
  for (const sabotage of ['gone', 'unusable']) {
    const st = stage(), e = oldPrefix(env());
    assert.equal(install(st, e).status, 0);
    if (sabotage === 'gone') fs.rmSync(path.join(e.prefix, 'runtime'), { recursive: true });
    else fs.writeFileSync(path.join(e.prefix, 'runtime', 'node'), 'not a node\n', { mode: 0o644 });
    const r = uninstall(e);
    assert.equal(r.status, 0, `${sabotage}: ${r.stderr}${r.stdout}`);
    for (const d of RETIRED_DIRS) assert.equal(exists(e, d), false, `${sabotage}: ${d} removed`);
    // with no runtime AT ALL the receipt still names the flat files, so the prefix goes; with an UNUSABLE one only
    // «what is surely ours» is removed (pre-existing rule) and the empty package dirs are not left behind either way.
    if (sabotage === 'gone') assert.equal(fs.existsSync(e.prefix), false, 'the prefix is gone');
    else assert.ok(!fs.readdirSync(e.prefix).some(n => RETIRED_DIRS.some(d => d.split('/')[0] === n)), 'no package directory is left');
  }
});

test('(l) a clean --uninstall says nothing about the empty package directories it removes', () => {
  const st = stage(), e = oldPrefix(env());
  assert.equal(install(st, e).status, 0);
  const r = uninstall(e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const lines = `${r.stdout}${r.stderr}`.split('\n').filter(Boolean);
  for (const d of RETIRED_DIRS) assert.ok(!lines.some(l => l.includes(d)), `no line mentions ${d}: ${lines.join(' | ')}`);
  assert.ok(lines.some(l => l.startsWith('Removed:')), 'the summary is still printed');
  assert.ok(!lines.some(l => l.startsWith('Kept ')), 'nothing was kept, so there is no note');
});

console.log(`upgrade-check: ${passed} passed`);
