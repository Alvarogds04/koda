'use strict';
/* N9 — packaging/install.sh behaviour, against a toy stage in temp dirs (never
   the real ~/.local/share). Run: node apps/desktop-tauri/test-node/install-check.cjs
   (also by cargo test via tests/install_script.rs).
   K2-02 T2 (S1): the Linux installer ships the bundled runtime as ONE verified
   archive (koda-runtime-linux-x64.tar.gz), needs NO Node on the machine, verifies
   the archive members before extracting, installs the extracted tree as
   PREFIX/runtime, and refuses symlink/absolute/.. members. */
const assert = require('node:assert/strict');
const cp = require('node:child_process');
// install.sh is the LINUX installer (POSIX sh, absolute POSIX paths, ~/.local/share): it never runs on Windows, where
// paths are C:\... and the installer is NSIS. Its Windows twin is test-node/windows-runtime-check.cjs (the NSIS
// payload/runtime macros) plus ci/public/smoke-windows*.ps1 (the installed app). macOS ships a .app (macos-runtime-check).
if (process.platform === 'win32') {
  console.log('install-check: 0 passed — SKIPPED on Windows: install.sh is the Linux installer; its Windows twin is windows-runtime-check.cjs + the installed smokes');
  process.exit(0);
}
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../packaging/lib.cjs');
const SCRIPT = path.join(__dirname, '..', 'packaging', 'install.sh');
const ARCHIVE = 'koda-runtime-linux-x64.tar.gz';
let passed = 0;
const test = (_name, fn) => { fn(); passed += 1; };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const zlib = require('node:zlib');
const T = require('./tmpdirs.cjs'); // self-cleaning: removed at exit, dead runs swept
const tmp = () => T.make('abito-inst-');
function receipt(st) {
  try { return JSON.parse(fs.readFileSync(path.join(st, 'receipt.json'), 'utf8')); }
  catch (error) { throw new Error(`invalid test receipt: ${error.message}`); }
}

/* A real (small) runtime archive, packed the way packaging/runtime/build-runtime.cjs
   packs it: members `./...` at the runtime root, `node` executable, no links. The
   extracted `node` is a sh shim that execs THIS test's Node and marks stderr, so a
   test can prove the bundled node (never a system Node) ran the verification. */
function runtimeArchive(outDir) {
  const root = path.join(T.make('koda-rt-src-'), 'rt');
  fs.mkdirSync(path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'gentle-pi', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node'), `#!/bin/sh\necho koda-runtime-node-ran >&2\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'pi'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'))} "$@"\n`, { mode: 0o755 });
  // K2-05 T1: the runtime also carries gentle-pi and a gentle-shell launcher of the same shape as pi's.
  fs.writeFileSync(path.join(root, 'gentle-shell'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(root, 'node_modules/gentle-pi/bin/gentle-shell.mjs'))} "$@"\n`, { mode: 0o755 });
  // K2-05 T1b: the runtime also carries the pinned Engram binary at bin/engram, named in koda-runtime.json.
  fs.writeFileSync(path.join(root, 'bin', 'engram'), `#!/bin/sh\necho engram 3.4.0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'LICENSE.node'), 'Node licence\n');
  fs.writeFileSync(path.join(root, 'koda-runtime.json'), JSON.stringify({ target: 'linux-x64', node: '22.23.4', pi: '1.4.0', piCli: 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js', gentlePi: '4.3.0', gentleShell: 'node_modules/gentle-pi/bin/gentle-shell.mjs', engram: '3.4.0', engramBin: 'bin/engram' }));
  fs.writeFileSync(path.join(root, 'node_modules/@earendil-works/pi-coding-agent/package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.4.0', bin: { pi: 'dist/bundle/cli.js' } }));
  fs.writeFileSync(path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'), "console.log('1.4.0');\n");
  fs.writeFileSync(path.join(root, 'node_modules/gentle-pi/package.json'), JSON.stringify({ name: 'gentle-pi', version: '4.3.0', bin: { 'gentle-shell': 'bin/gentle-shell.mjs' } }));
  fs.writeFileSync(path.join(root, 'node_modules/gentle-pi/bin/gentle-shell.mjs'), 'process.stdout.write(JSON.stringify({type:"response",command:"get_state",success:true}) + "\\n");\n');
  const out = path.join(outDir, ARCHIVE);
  let r = cp.spawnSync('tar', ['-czf', out, '--owner=0', '--group=0', '--numeric-owner', '--sort=name', '-C', root, '.'], { encoding: 'utf8' });
  if (r.status !== 0) r = cp.spawnSync('tar', ['-czf', out, '-C', root, '.'], { encoding: 'utf8' }); // bsdtar has no --sort
  assert.equal(r.status, 0, `tar failed: ${r.stderr}`);
  fs.chmodSync(out, 0o644); // tar follows the umask; the staged archive is 0644 like build.cjs stages it
  return out;
}

/* A minimal ustar writer for adversarial archives: members the real packer would
   never produce (symlinks, hardlinks, absolute paths, .. components). */
function craftedTarGz(out, members) {
  const blocks = [];
  for (const m of members) {
    const h = Buffer.alloc(512);
    h.write(m.name, 0, Math.min(m.name.length, 100), 'utf8');
    h.write(m.mode || '0000644', 100, 7, 'ascii');
    h.write('0000000', 108, 7, 'ascii'); // uid
    h.write('0000000', 116, 7, 'ascii'); // gid
    const size = m.data ? m.data.length : 0;
    h.write(size.toString(8).padStart(11, '0'), 124, 11, 'ascii');
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0'), 136, 11, 'ascii');
    h.write(m.type, 156);
    if (m.linkname) h.write(m.linkname, 157, Math.min(m.linkname.length, 100), 'utf8');
    h.write('ustar\0', 257); h.write('00', 263);
    for (let i = 148; i < 156; i++) h[i] = 0x20;
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h);
    if (m.data) {
      blocks.push(m.data);
      const pad = (512 - (m.data.length % 512)) % 512;
      if (pad) blocks.push(Buffer.alloc(pad));
    }
  }
  blocks.push(Buffer.alloc(1024));
  fs.writeFileSync(out, zlib.gzipSync(Buffer.concat(blocks)));
}

function stage() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'koda'), '#!/bin/sh\necho toy binary\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'koda-transcribe'), '#!/bin/sh\necho toy transcriber\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'koda-launcher'), L.launcherText(), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'koda.png'), 'png-bytes', { mode: 0o644 });
  fs.writeFileSync(path.join(dir, `${L.IDENTIFIER}.desktop`), L.desktopText(), { mode: 0o644 });
  for (const n of L.DAEMON_FILES) {
    const file = path.join(dir, 'desktop-daemon', n);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
    fs.copyFileSync(path.join(__dirname, '..', '..', 'desktop-daemon', n), file);
    fs.chmodSync(file, 0o644);
  }
  for (const n of L.HARNESS_FILES) {
    const file = path.join(dir, 'desktop-harness', n);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
    fs.copyFileSync(path.join(__dirname, '..', '..', 'desktop-harness', n), file);
    fs.chmodSync(file, 0o644);
  }
  for (const name of L.PI_FILES) {
    const file = path.join(dir, 'desktop-pi', name); fs.mkdirSync(path.dirname(file), {recursive:true,mode:0o755});
    fs.copyFileSync(path.join(__dirname, '..', '..', 'desktop-pi', name), file); fs.chmodSync(file, 0o644);
  }
  runtimeArchive(dir); // the bundled runtime archive is a staged file like any other (K2-02 T2)
  const files = {};
  for (const n of new Set([...L.STAGED, ARCHIVE])) files[n] = sha(fs.readFileSync(path.join(dir, n)));
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ identifier: L.IDENTIFIER, version: '0.1.0', r6_sha256: L.checkR6(path.join(__dirname, '..')),
    provenance: { head: 'a'.repeat(40), clean: true, dirty_entries: 0 }, files }, null, 2) + '\n', { mode: 0o644 });
  return dir;
}
function env() {
  const home = tmp(); const root = path.join(home, 'project'); fs.mkdirSync(root);
  return { home, root, prefix: path.join(home, 'share', 'koda'), apps: path.join(home, 'share', 'applications') };
}
const run = (args, e) => cp.spawnSync('sh', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: e.home } });
const install = (st, e, extra = []) => run([st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root, ...extra], e);
const tree = d => (fs.existsSync(d) ? fs.readdirSync(d).sort() : null);
const snapshot = e => JSON.stringify([tree(e.prefix), tree(e.apps)]);
/* The installer extracts into a private temp dir on the PREFIX filesystem
   (<prefix parent>/.runtime.*): a failed run must sweep them. */
const runtimeTempLeftovers = e => (fs.existsSync(path.dirname(e.prefix))
  ? fs.readdirSync(path.dirname(e.prefix)).filter(n => n.startsWith('.runtime.')) : []);
/* A PATH with exactly the tools install.sh needs and NO node anywhere (the Linux
   no-system-Node mechanism; the macOS/Windows installers have their own twins). */
function noNodeBin() {
  const bin = tmp();
  for (const t of ['tar', 'gzip', 'gunzip', 'sha256sum', 'shasum', 'cut', 'grep', 'sed', 'awk', 'wc', 'cp', 'mv', 'chmod', 'mkdir', 'rmdir', 'rm', 'dirname', 'basename', 'cat', 'ls', 'tr', 'head', 'env', 'id', 'od', 'expr']) {
    const p = fs.existsSync(`/usr/bin/${t}`) ? `/usr/bin/${t}` : `/bin/${t}`;
    if (fs.existsSync(p)) fs.symlinkSync(p, path.join(bin, t));
  }
  return bin;
}
const runNoNode = (args, e) => cp.spawnSync('/bin/sh', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: noNodeBin(), HOME: e.home } });
const installNoNode = (st, e) => runNoNode([st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root], e);

test('syntax: POSIX sh parses (sh -n) and has no bashisms in the shebang', () => {
  assert.equal(cp.spawnSync('sh', ['-n', SCRIPT]).status, 0);
  assert.match(fs.readFileSync(SCRIPT, 'utf8'), /^#!\/bin\/sh\n/);
});

test('happy path: installs binary+launcher+png(+template+receipt), executable, hashes printed, .desktop resolved with KODA_PROJECT_ROOT', () => {
  const st = stage(), e = env();
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const n of ['koda', 'koda-launcher', 'koda-transcribe']) assert.ok(fs.statSync(path.join(e.prefix, n)).mode & 0o100, `${n} executable`);
  assert.ok(L.STAGED.includes('koda-transcribe'), 'K2-13: the transcription helper ships beside the island');
  for (const n of [...L.STAGED, 'receipt.json']) if (n !== ARCHIVE) assert.ok(fs.existsSync(path.join(e.prefix, n)), n);
  assert.equal(fs.existsSync(path.join(e.prefix, ARCHIVE)), false, 'the runtime archive itself is not installed');
  // the bundled runtime: exactly the archive's tree, extracted at PREFIX/runtime
  for (const n of ['node', 'pi', 'gentle-shell', 'LICENSE.node', 'koda-runtime.json', 'bin/engram', 'node_modules/@earendil-works/pi-coding-agent/package.json', 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js', 'node_modules/gentle-pi/package.json', 'node_modules/gentle-pi/bin/gentle-shell.mjs']) {
    assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', n)), `runtime/${n}`);
  }
  assert.ok(fs.statSync(path.join(e.prefix, 'runtime', 'node')).mode & 0o100, 'runtime/node executable');
  assert.ok(fs.statSync(path.join(e.prefix, 'runtime', 'gentle-shell')).mode & 0o100, 'runtime/gentle-shell executable (K2-05)');
  assert.ok(fs.statSync(path.join(e.prefix, 'runtime', 'bin/engram')).mode & 0o100, 'runtime/bin/engram executable (K2-05 T1b)');
  assert.ok(fs.statSync(path.join(e.prefix, 'runtime')).isDirectory() && !fs.lstatSync(path.join(e.prefix, 'runtime')).isSymbolicLink(), 'runtime is a real dir');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), [], 'the installed layout accepts exactly runtime/ as the unenumerated dir');
  assert.match(r.stderr, /koda-runtime-node-ran/, 'the extracted runtime node ran the verification');
  const desk = fs.readFileSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`), 'utf8');
  assert.doesNotMatch(desk, /@INSTALL_DIR@/);
  assert.ok(desk.split('\n').includes(`Exec=env KODA_PROJECT_ROOT=${e.root} "${e.prefix}/koda-launcher"`), desk);
  assert.ok(desk.split('\n').includes(`Icon=${e.prefix}/koda.png`), desk);
  assert.match(desk, /^StartupWMClass=Koda$/m);
  assert.match(r.stdout, new RegExp(sha(fs.readFileSync(path.join(st, 'koda')))));
  assert.match(r.stdout, /koda-launcher/); assert.match(r.stdout, /from the app menu: Koda/); assert.doesNotMatch(r.stdout.replace(/\S*(abito-inst|com\.abitog\.Koda)\S*/g, ''), /Abito/i, 'the 0.2 installer never says Abito in a sentence (the test temp dir and the com.abitog.Koda identifier are not sentences)');
  // and the toy binary runs through the launcher
  const run2 = cp.spawnSync(path.join(e.prefix, 'koda-launcher'), [], { encoding: 'utf8', env: { PATH: process.env.PATH, KODA_PROJECT_ROOT: e.root } });
  assert.match(run2.stdout, /toy binary/);
});

const RUNTIME_FILES = ['node', 'pi', 'gentle-shell', 'bin/engram', 'LICENSE.node', 'koda-runtime.json', 'node_modules/@earendil-works/pi-coding-agent/package.json', 'node_modules/gentle-pi/package.json', 'node_modules/gentle-pi/bin/gentle-shell.mjs'];

test('S1 (Linux mechanism): with NO Node anywhere on PATH (env -i, sparse PATH of tool symlinks), install.sh installs; the bundled runtime node is what ran', () => {
  if (process.platform === 'win32') return; // Windows ships its own runtime installer twin
  const st = stage(), e = env();
  const r = installNoNode(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(r.stderr.includes('koda-runtime-node-ran'), 'the extracted runtime node ran the lib.cjs verification (its marker is on stderr)');
  for (const n of [...L.STAGED, 'receipt.json']) if (n !== ARCHIVE) assert.ok(fs.existsSync(path.join(e.prefix, n)), n);
  for (const n of RUNTIME_FILES) assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', n)), `runtime/${n}`);
  assert.ok(fs.statSync(path.join(e.prefix, 'runtime', 'node')).mode & 0o100, 'runtime/node executable');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  // the bundled Pi runs through the runtime's own node, no system Pi involved
  const pv = cp.spawnSync(path.join(e.prefix, 'runtime', 'pi'), ['--version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: e.home } });
  assert.equal(pv.status, 0, pv.stderr);
  assert.equal(pv.stdout, '1.4.0\n');
  // K2-05 T1: the installed gentle-shell launcher runs too, through the runtime's own node
  const gs = cp.spawnSync(path.join(e.prefix, 'runtime', 'gentle-shell'), [], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: e.home } });
  assert.equal(gs.status, 0, gs.stderr);
  assert.equal(gs.stdout, '{"type":"response","command":"get_state","success":true}\n');
  // K2-05 T1b: the installed engram binary runs too (the fixture fake prints its version)
  const eg = cp.spawnSync(path.join(e.prefix, 'runtime', 'bin/engram'), ['version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: e.home } });
  assert.equal(eg.status, 0, eg.stderr);
  assert.match(eg.stdout, /3\.4\.0/);
});

test('a tampered runtime archive (one byte) is refused with the exact hash line — even with NO Node on PATH — and the prefix is untouched', () => {
  const line = st => {
    const arc = path.join(st, ARCHIVE);
    const bytes = fs.readFileSync(arc); bytes[100] ^= 0xff; fs.writeFileSync(arc, bytes);
    const want = receipt(st).files[ARCHIVE];
    const got = sha(fs.readFileSync(arc));
    return `install.sh: HASH MISMATCH for ${ARCHIVE} (receipt ${want}, file ${got}): nothing was installed\n`;
  };
  for (const [label, runIt] of [
    ['with node on PATH', install],
    ...(process.platform === 'win32' ? [] : [['with NO node on PATH', installNoNode]]),
  ]) {
    const st = stage(), e = env(); fs.mkdirSync(e.apps, { recursive: true });
    const before = snapshot(e);
    const expected = line(st);
    const r = runIt(st, e);
    assert.equal(r.status, 1, `${label}: must be refused`);
    assert.equal(r.stderr, expected, label);
    assert.equal(snapshot(e), before, `${label}: nothing created`);
    assert.equal(fs.existsSync(e.prefix), false, label);
    assert.deepEqual(runtimeTempLeftovers(e), [], `${label}: no runtime temp left`);
  }
});

test('adversarial runtime archives: symlink, absolute, «..» and hardlink members are each refused BEFORE extraction, with the hash check passing', () => {
  const cases = {
    // The refusal is on the member TYPE; the name is tar -tzf's, the same on GNU tar and bsdtar (no «-> target» suffix).
    'symlink member': { members: [{ name: './evil', type: '2', mode: '0000777', linkname: '/etc/passwd' }], die: 'install.sh: refusing runtime archive member «./evil»: not a regular file or directory (symlink/hardlink/device/fifo)\n' },
    'absolute member': { members: [{ name: '/absolute/evil', type: '0', data: Buffer.from('x') }], die: 'install.sh: refusing runtime archive member «/absolute/evil»: absolute member paths are not allowed\n' },
    '.. member': { members: [{ name: '../evil', type: '0', data: Buffer.from('x') }], die: 'install.sh: refusing runtime archive member «../evil»: «..» components are not allowed\n' },
    'hardlink member': { members: [{ name: './node', type: '0', data: Buffer.from('x') }, { name: './dup', type: '1', mode: '0000755', linkname: './node' }], die: 'install.sh: refusing runtime archive member «./dup»: not a regular file or directory (symlink/hardlink/device/fifo)\n' },
  };
  for (const [name, { members, die }] of Object.entries(cases)) {
    const st = stage(), e = env(); fs.mkdirSync(e.apps, { recursive: true });
    const arc = path.join(st, ARCHIVE);
    craftedTarGz(arc, members);
    const r0 = receipt(st); r0.files[ARCHIVE] = sha(fs.readFileSync(arc)); // the hash check passes; the member check must refuse
    fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r0, null, 2) + '\n');
    const before = snapshot(e);
    const r = install(st, e);
    assert.equal(r.status, 1, `${name}: must be refused`);
    assert.equal(r.stderr, die, name);
    assert.equal(snapshot(e), before, `${name}: nothing installed`);
    assert.equal(fs.existsSync(e.prefix), false, name);
    assert.deepEqual(runtimeTempLeftovers(e), [], `${name}: nothing extracted`);
  }
});

/* macOS bsdtar (CI 41733396427, macos-26): `tar -tv` prints EIGHT columns before the name (perms, links, owner, group,
   size, month, day, time), GNU tar five. A `tar` shim that rewrites GNU's -tv listing into bsdtar's shape (and passes
   every other call straight to the real tar) proves the member audit does not depend on one tar's column layout. */
function bsdtarShapedBin() {
  const bin = noNodeBin();
  const realTar = fs.existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar';
  fs.rmSync(path.join(bin, 'tar'), { force: true });
  fs.writeFileSync(path.join(bin, 'tar'), `#!/bin/sh
case "$1" in
  -tvzf|-tvf) "${realTar}" "$@" | awk '{ t = substr($1, 1, 1); n = $0; sub(/^[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +/, "", n); split($2, o, "/");
      printf "%s  0 %s %s %8s Nov  3 23:24 %s\\n", $1, (o[1] == "" ? "root" : o[1]), (o[2] == "" ? "root" : o[2]), $3, n }' ;;
  *) exec "${realTar}" "$@" ;;
esac
`, { mode: 0o755 });
  return bin;
}
test('the runtime member audit works with bsdtar\'s -tv columns too (macOS tar), not only GNU tar\'s', () => {
  const st = stage(), e = env();
  const r = cp.spawnSync('/bin/sh', [SCRIPT, st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root],
    { encoding: 'utf8', env: { PATH: bsdtarShapedBin(), HOME: e.home } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', 'node')), 'the runtime was installed');
  // and the refusals still hold under that layout
  const bad = stage(), e2 = env(); fs.mkdirSync(e2.apps, { recursive: true });
  craftedTarGz(path.join(bad, ARCHIVE), [{ name: './evil', type: '2', mode: '0000777', linkname: '/etc/passwd' }]);
  const r0 = receipt(bad); r0.files[ARCHIVE] = sha(fs.readFileSync(path.join(bad, ARCHIVE)));
  fs.writeFileSync(path.join(bad, 'receipt.json'), JSON.stringify(r0, null, 2) + '\n');
  const refused = cp.spawnSync('/bin/sh', [SCRIPT, bad, '--prefix', e2.prefix, '--applications-dir', e2.apps, '--project-root', e2.root],
    { encoding: 'utf8', env: { PATH: bsdtarShapedBin(), HOME: e2.home } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^install\.sh: refusing runtime archive member «\.\/evil»: not a regular file or directory \(symlink\/hardlink\/device\/fifo\)\n$/);
  assert.equal(fs.existsSync(e2.prefix), false);
});

test('the member audit is linear: one tar listing walked once, never a per-member rescan of the type list (RDD advisory: quadratic)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const audit = src.slice(src.indexOf('# ---- 2. runtime archive members'), src.indexOf('# ---- 3. extract into a private temp dir'));
  assert.ok(audit.length > 0, 'audit section found');
  assert.doesNotMatch(audit, /sed -n "\$\{i\}p"/, 'no per-member sed over the whole listing (16 585 members took 16.6 s)');
  assert.doesNotMatch(audit, /\$\(\(i \+ 1\)\)/, 'no per-member counter used to index into a list');
});
test('the member audit passes no member-derived list on a command line (Linux caps ONE argument at 128 KiB: ~131 000 members broke it)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const audit = src.slice(src.indexOf('# ---- 2. runtime archive members'), src.indexOf('# ---- 3. extract into a private temp dir'));
  assert.doesNotMatch(audit, /awk[^\n|]*-v [a-z_]+="\$(types|names|types_list|names_list)"/, 'no list handed to awk with -v');
  assert.doesNotMatch(audit, /\$\{?(types|names)_?list\}?"? *[|]? *xargs/, 'no list expanded into argv');
});
test('the pairing refuses an empty member name and a names/types count mismatch (RDD advisory)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const pairing = src.slice(src.indexOf('pairs="$('), src.indexOf('while IFS= read -r pair; do'));
  const awkProg = /awk '([\s\S]*?)'\)"/.exec(pairing)[1];
  const run = (input) => cp.spawnSync('awk', [awkProg], { input, encoding: 'utf8' });
  assert.equal(run('2\n-\nd\n./a\n./b\n').status, 0, 'a well-formed listing pairs');
  assert.notEqual(run('3\n-\nd\n-\n./a\n./b\n').status, 0, 'fewer names than types is refused');
  assert.notEqual(run('1\n-\n./a\n./b\n').status, 0, 'more names than types is refused');
  assert.notEqual(run('2\n-\n-\n./a\n\n').status, 0, 'an empty name line is refused, never audited as a member');
});
test('the member audit of a 16 000-member archive stays well below the quadratic 16 s (linear in the member count)', () => {
  const dir = tmp();
  const root = path.join(dir, 'runtime');
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  for (let d = 0; d < 160; d += 1) {
    const sub = path.join(root, 'node_modules', `p${d}`);
    fs.mkdirSync(sub);
    for (let f = 0; f < 100; f += 1) fs.writeFileSync(path.join(sub, `f${f}.js`), '');
  }
  const archive = path.join(dir, 'many.tar.gz');
  assert.equal(cp.spawnSync('tar', ['-czf', archive, '-C', root, '.']).status, 0);
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const audit = src.slice(src.indexOf('# ---- 2. runtime archive members'), src.indexOf('# ---- 3. extract into a private temp dir'));
  const harness = path.join(dir, 'audit.sh');
  fs.writeFileSync(harness, `set -eu\ndie() { printf 'install.sh: %s\\n' "$*" >&2; exit 1; }\nSTAGE=${JSON.stringify(dir)}\nRUNTIME_ARCHIVE=many.tar.gz\n${audit}\necho audited\n`);
  const started = Date.now();
  const r = cp.spawnSync('/bin/sh', [harness], { encoding: 'utf8', timeout: 60_000 });
  const secs = (Date.now() - started) / 1000;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'audited\n');
  // A loose bound (slow CI runners vary): the quadratic version took 16.6 s for 16 585 members; linear is ~1-2 s.
  assert.ok(secs < 12, `16 161 members audited in ${secs.toFixed(1)} s (must be < 12 s)`);
});

test('uninstall removes PREFIX/runtime when it is a real directory inside PREFIX, and leaves a PREFIX/runtime symlink alone', () => {
  const st = stage(), e = env();
  assert.equal(install(st, e).status, 0);
  const u = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.equal(u.status, 0, u.stderr);
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime')), false, 'runtime removed');
  assert.equal(fs.existsSync(path.join(e.prefix, ARCHIVE)), false);
  // a symlinked runtime is not ours to remove: leave it, never follow it
  const external = tmp(); // T.make already creates the directory
  assert.equal(install(st, e).status, 0);
  fs.rmSync(path.join(e.prefix, 'runtime'), { recursive: true });
  fs.symlinkSync(external, path.join(e.prefix, 'runtime'));
  const u2 = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.equal(u2.status, 0, u2.stderr);
  assert.equal(fs.lstatSync(path.join(e.prefix, 'runtime')).isSymbolicLink(), true, 'the symlink was left alone');
  assert.deepEqual(fs.readdirSync(external), [], 'the symlink target was not touched');
});

test('reinstall refuses to replace a PREFIX/runtime that is a symlink or not a real directory', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  fs.rmSync(path.join(e.prefix, 'runtime'), { recursive: true });
  fs.symlinkSync(tmp(), path.join(e.prefix, 'runtime'));
  const link = fs.readlinkSync(path.join(e.prefix, 'runtime'));
  const r = install(st, e);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /runtime/);
  assert.equal(fs.readlinkSync(path.join(e.prefix, 'runtime')), link, 'the symlink survived');
  fs.rmSync(path.join(e.prefix, 'runtime'));
  fs.writeFileSync(path.join(e.prefix, 'runtime'), 'not a directory');
  const r2 = install(st, e);
  assert.equal(r2.status, 1, r2.stderr);
  assert.match(r2.stderr, /runtime/);
  assert.equal(fs.readFileSync(path.join(e.prefix, 'runtime'), 'utf8'), 'not a directory', 'the file survived');
});

test('the generated .desktop is valid for desktop-file-validate (when available)', () => {
  if (cp.spawnSync('sh', ['-c', 'command -v desktop-file-validate']).status !== 0) return;
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const v = cp.spawnSync('desktop-file-validate', [path.join(e.apps, `${L.IDENTIFIER}.desktop`)], { encoding: 'utf8' });
  assert.equal(v.status, 0, v.stdout + v.stderr);
});

test('VERIFY FIRST: any mismatch / missing / extra / bad receipt aborts and touches NOTHING', () => {
  const mutations = {
    'tampered daemon': st => fs.appendFileSync(path.join(st, 'desktop-daemon/src/cli.cjs'), '\n// tamper'),
    'extra daemon file': st => fs.writeFileSync(path.join(st, 'desktop-daemon/src/extra.cjs'), 'x'),
    'missing daemon file': st => fs.rmSync(path.join(st, 'desktop-daemon/src/cli.cjs')),
    'symlink daemon file': st => { fs.rmSync(path.join(st, 'desktop-daemon/src/cli.cjs')); fs.symlinkSync('/bin/true', path.join(st, 'desktop-daemon/src/cli.cjs')); },
    'symlink daemon directory': st => { fs.renameSync(path.join(st, 'desktop-daemon/src'), path.join(st, 'moved')); fs.symlinkSync('../moved', path.join(st, 'desktop-daemon/src')); },
    'extra empty directory': st => fs.mkdirSync(path.join(st, 'desktop-daemon/extra')),
    'extra receipt key': st => { const r = receipt(st); r.files['desktop-daemon/extra'] = 'a'.repeat(64); fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r, null, 2)); },
    'tampered binary': st => fs.appendFileSync(path.join(st, 'koda'), 'x'),
    'tampered launcher': st => fs.writeFileSync(path.join(st, 'koda-launcher'), '#!/bin/sh\nexec "$@"\n'),
    'tampered png': st => fs.writeFileSync(path.join(st, 'koda.png'), 'other'),
    'tampered desktop template': st => fs.appendFileSync(path.join(st, `${L.IDENTIFIER}.desktop`), 'Exec=evil\n'),
    'missing file': st => fs.rmSync(path.join(st, 'koda.png')),
    'extra file': st => fs.writeFileSync(path.join(st, 'surprise'), 'x'),
    'no receipt': st => fs.rmSync(path.join(st, 'receipt.json')),
    'receipt not clean': st => { const r = receipt(st); r.provenance.clean = false; fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r, null, 2)); },
    'receipt no head': st => { const r = receipt(st); delete r.provenance; fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r, null, 2)); },
    'foreign identifier': st => { const r = receipt(st); r.identifier = 'com.abitog.Abito.Preview'; fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r, null, 2)); },
    'hash of another file listed': st => { const r = receipt(st); r.files['koda'] = r.files['koda.png']; fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r, null, 2)); },
    'binary is a symlink': st => { fs.rmSync(path.join(st, 'koda')); fs.symlinkSync('/bin/true', path.join(st, 'koda')); },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const st = stage(), e = env(); fs.mkdirSync(e.apps, { recursive: true });
    const before = snapshot(e); mutate(st);
    const r = install(st, e);
    assert.notEqual(r.status, 0, `${name} must abort`);
    assert.equal(snapshot(e), before, `${name}: nothing created`);
    assert.equal(fs.existsSync(e.prefix), false, `${name}: no install dir`);
    assert.deepEqual(runtimeTempLeftovers(e), [], `${name}: no runtime temp left`);
  }
});

test('installed directory symlink and extra files are refused without writing through them', () => {
  const st = stage(), e = env();
  assert.equal(install(st, e).status, 0);
  const external = tmp();
  fs.rmSync(path.join(e.prefix, 'desktop-daemon/src'), { recursive: true });
  fs.symlinkSync(external, path.join(e.prefix, 'desktop-daemon/src'));
  const r = install(st, e);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(fs.readdirSync(external), []);
  assert.equal(r.stdout, 'Stage verified against receipt.json (' + st + ').\n');
  assert.match(r.stderr, /symlink/);
  const other = env(); assert.equal(install(st, other).status, 0);
  fs.writeFileSync(path.join(other.prefix, 'desktop-daemon/extra'), 'keep');
  const before = fs.readFileSync(path.join(other.prefix, 'receipt.json'));
  const extra = install(st, other);
  assert.equal(extra.status, 1); assert.match(extra.stderr, /unexpected/);
  assert.deepEqual(fs.readFileSync(path.join(other.prefix, 'receipt.json')), before);
});

test('a failed verification on a REINSTALL leaves the previous install untouched', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const before = sha(fs.readFileSync(path.join(e.prefix, 'koda')));
  fs.appendFileSync(path.join(st, 'koda'), 'tamper');
  assert.notEqual(install(st, e).status, 0);
  assert.equal(sha(fs.readFileSync(path.join(e.prefix, 'koda'))), before);
});

test('idempotent: reinstall over itself gives identical files, a fresh runtime/, and no temp leftovers', () => {
  const st = stage(), e = env();
  assert.equal(install(st, e).status, 0);
  const a = JSON.stringify(Object.fromEntries([...L.STAGED, 'receipt.json'].filter(n => n !== ARCHIVE).map(n => [n, sha(fs.readFileSync(path.join(e.prefix, n)))])));
  const deskA = fs.readFileSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`), 'utf8');
  const rtA = fs.readFileSync(path.join(e.prefix, 'runtime', 'node'));
  const r = install(st, e); assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.stringify(Object.fromEntries([...L.STAGED, 'receipt.json'].filter(n => n !== ARCHIVE).map(n => [n, sha(fs.readFileSync(path.join(e.prefix, n)))]))), a);
  assert.equal(fs.readFileSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`), 'utf8'), deskA);
  assert.equal(fs.readFileSync(path.join(e.prefix, 'runtime', 'node')).equals(rtA), true, 'runtime replaced with the same bytes');
  assert.deepEqual(runtimeTempLeftovers(e), [], 'no .runtime.new/.runtime.old left behind');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  // an installed prefix is no longer a stage (runtime/ replaced the archive): installing FROM it is refused
  const fromInstalled = install(e.prefix, e);
  assert.notEqual(fromInstalled.status, 0, 'the installed dir has no runtime archive to verify');
});

test('replaces a RUNNING binary (rename, not overwrite → no «text file busy»)', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  fs.writeFileSync(path.join(st, 'koda'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
  const r0 = receipt(st); r0.files['koda'] = sha(fs.readFileSync(path.join(st, 'koda')));
  fs.writeFileSync(path.join(st, 'receipt.json'), JSON.stringify(r0, null, 2));
  const child = cp.spawn(path.join(e.prefix, 'koda'), { stdio: 'ignore' });
  try { assert.equal(install(st, e).status, 0); } finally { child.kill(); }
});

test('--uninstall removes exactly our files and the .desktop; foreign files and dirs stay', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  fs.writeFileSync(path.join(e.prefix, 'user-notes.txt'), 'keep');
  fs.writeFileSync(path.join(e.apps, 'other.desktop'), 'keep');
  const r = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.equal(r.status, 0, r.stderr);
  for (const n of [...L.STAGED, 'receipt.json']) assert.equal(fs.existsSync(path.join(e.prefix, n)), false, n);
  assert.equal(fs.existsSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`)), false);
  assert.equal(fs.readFileSync(path.join(e.prefix, 'user-notes.txt'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(e.apps, 'other.desktop'), 'utf8'), 'keep');
  // clean uninstall removes the (now empty) install dir; and uninstalling again is a no-op success
  fs.rmSync(path.join(e.prefix, 'user-notes.txt'));
  const again = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e); assert.equal(again.status, 0);
  assert.equal(fs.existsSync(e.prefix), false);
  assert.equal(run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e).status, 0);
});

test('Koda 0.1: the launcher entry shows «Koda»; file, binary and icon names stay internal', () => {
  // Human 30-oct («Vamosa a cerrar esta version cambiar el nombre del repo por Koda y apartir de aqui empezaremos esta sera la version 0.1» → «Todo se llama Koda, repo nuevo desde 0.1» + «Solo lo visible»)
  const text = L.desktopText();
  assert.match(text, /^Name=Koda$/m); assert.match(text, /^Comment=Koda$/m);
  assert.match(text, /koda-launcher/); assert.match(text, /koda\.png/);
});

test('upgrading over a 0.1.2 install that holds its private audit/ log keeps the log and installs (29-oct, human Linux)', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const audit = path.join(e.prefix, 'audit');
  fs.mkdirSync(audit, { mode: 0o700 });
  const log = '{"ts":1,"event":"refused","code":"not_island","plan_hash":"x"}\n';
  fs.writeFileSync(path.join(audit, 'hook-installs.jsonl'), log, { mode: 0o600 });
  const r = install(st, e); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(audit, 'hook-installs.jsonl'), 'utf8'), log, 'the user audit record is kept byte for byte');
  assert.deepEqual(L.checkInstalledLayout(e.prefix).filter(p => !/audit/.test(p)), []);
  // uninstall leaves the user's audit records (and so the prefix) in place
  const u = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e); assert.equal(u.status, 0, u.stderr);
  assert.equal(fs.readFileSync(path.join(audit, 'hook-installs.jsonl'), 'utf8'), log);
  assert.match(u.stdout, /Kept/);
});

test('an audit/ that is not a plain private folder of regular files is still refused', () => {
  const cases = {
    'audit is a symlink': p => fs.symlinkSync(tmp(), path.join(p, 'audit')),
    'audit holds a symlink': p => { fs.mkdirSync(path.join(p, 'audit'), { mode: 0o700 }); fs.symlinkSync('/etc/passwd', path.join(p, 'audit', 'x.jsonl')); },
    'audit holds a subfolder': p => { fs.mkdirSync(path.join(p, 'audit', 'sub'), { recursive: true, mode: 0o700 }); },
    'audit is world-readable': p => { fs.mkdirSync(path.join(p, 'audit'), { mode: 0o755 }); fs.chmodSync(path.join(p, 'audit'), 0o755); },
    'another unexpected dir': p => { fs.mkdirSync(path.join(p, 'logs'), { mode: 0o700 }); },
  };
  for (const [name, plant] of Object.entries(cases)) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    plant(e.prefix);
    const before = fs.readFileSync(path.join(e.prefix, 'receipt.json'));
    const r = install(st, e);
    assert.equal(r.status, 1, `${name}: ${r.stderr}`); assert.match(r.stderr, /unsafe installed layout/, name);
    assert.deepEqual(fs.readFileSync(path.join(e.prefix, 'receipt.json')), before, name);
  }
});

// K3-09 M-INST: an install laid down by Koda 0.2.0-0.2.2 still holds files that later releases retired
// (`desktop-daemon/src/agents-direct.cjs`, `desktop-pi/ask-tool.cjs`). Updating over it used to abort with
// «unsafe installed layout: nothing was installed». The installer now removes exactly the closed list `L.RETIRED_FILES`.
const planted = (e, rel, body = '// retired by an earlier release\n') => {
  const file = path.join(e.prefix, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o644 });
  return file;
};
test('M-INST: the retired files are a closed, relative, regular-file list that the current release no longer stages', () => {
  assert.deepEqual([...L.RETIRED_FILES].sort(), ['desktop-daemon/src/agents-direct.cjs', 'desktop-pi/ask-tool.cjs']);
  for (const rel of L.RETIRED_FILES) assert.ok(!path.isAbsolute(rel) && !rel.split('/').includes('..') && !L.STAGED.includes(rel), rel);
});
test('M-INST: updating over a real 0.2.x install (retired files present) succeeds, removes exactly them and leaves a verifying layout', () => {
  const st = stage(), e = env();
  assert.equal(install(st, e).status, 0);
  const files = L.RETIRED_FILES.map(rel => planted(e, rel));
  const keep = path.join(e.prefix, 'desktop-daemon', 'src', 'cli.cjs');
  const keepBytes = fs.readFileSync(keep);
  for (const f of files) assert.ok(fs.statSync(f).isFile(), 'precondition: the retired file is on disk before the update');
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const f of files) assert.equal(fs.existsSync(f), false, `${f} removed`);
  assert.deepEqual(fs.readFileSync(keep), keepBytes, 'the current files are untouched by the cleanup');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  assert.match(r.stdout + r.stderr, /agents-direct\.cjs/, 'the update says what it removed');
});
test('M-INST: a retired path that is a symlink or a directory is refused, nothing is installed and the link target is never touched', () => {
  const outside = tmp(); const target = path.join(outside, 'precious'); fs.writeFileSync(target, 'keep');
  const cases = {
    'symlink': p => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.symlinkSync(target, p); },
    'directory': p => { fs.mkdirSync(p, { recursive: true }); },
  };
  for (const [name, plant] of Object.entries(cases)) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    plant(path.join(e.prefix, 'desktop-pi', 'ask-tool.cjs'));
    const before = fs.readFileSync(path.join(e.prefix, 'receipt.json'));
    const r = install(st, e);
    assert.equal(r.status, 1, `${name}: ${r.stderr}`); assert.match(r.stderr, /unsafe installed layout/, name);
    assert.deepEqual(fs.readFileSync(path.join(e.prefix, 'receipt.json')), before, name);
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep', `${name}: the link target is never touched`);
  }
});
test('M-INST: only the closed list is tolerated — a lookalike or an unknown file is still an unsafe layout and stays', () => {
  for (const rel of ['desktop-daemon/src/agents-direct.cjs.bak', 'desktop-daemon/src/other.cjs', 'desktop-pi/ask-tool.js']) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    const f = planted(e, rel);
    const r = install(st, e);
    assert.equal(r.status, 1, `${rel}: ${r.stderr}`); assert.match(r.stderr, /unsafe installed layout/, rel);
    assert.equal(fs.existsSync(f), true, `${rel} is never deleted generically`);
  }
});
test('M-INST: --uninstall also takes the retired files away', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const files = L.RETIRED_FILES.map(rel => planted(e, rel));
  assert.equal(run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e).status, 0);
  for (const f of files) assert.equal(fs.existsSync(f), false, `${f} removed on uninstall`);
});

// K3-09 M-INST2 (verifier FAIL on de5b4d7): --uninstall used to look only at the LAST path component, so a directory INSIDE
// the prefix that is a symlink to an outside folder (desktop-pi -> /elsewhere) made it delete the OUTSIDE file. Now every
// directory component between the prefix and each file it would remove is lstat-checked first, and a link anywhere aborts
// before anything is touched (both the retired and the STAGED loops).
const treeBytes = d => { // every path + bytes + link target under d, sorted: «byte-identical» means this string is equal
  const out = [];
  const walk = (dir, rel) => { for (const n of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, n), r = rel + '/' + n, st = fs.lstatSync(f);
    if (st.isSymbolicLink()) out.push(`${r} -> ${fs.readlinkSync(f)}`);
    else if (st.isDirectory()) { out.push(r + '/'); walk(f, r); }
    else out.push(`${r} ${sha(fs.readFileSync(f))}`);
  } };
  walk(d, ''); return out.join('\n');
};
test('M-INST2: --uninstall refuses a symlinked directory inside the prefix: the outside file is NOT touched and nothing is deleted', () => {
  for (const dirName of ['desktop-pi', 'desktop-daemon/src']) {   // a STAGED-only dir and a dir that holds a retired file
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    for (const rel of L.RETIRED_FILES) planted(e, rel);
    const outside = tmp();
    const real = path.join(e.prefix, ...dirName.split('/'));
    fs.cpSync(real, outside, { recursive: true });              // the outside folder holds the same file names
    fs.rmSync(real, { recursive: true }); fs.symlinkSync(outside, real);
    const beforeOutside = treeBytes(outside), beforePrefix = treeBytes(e.prefix), beforeApps = treeBytes(e.apps);
    const r = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
    assert.equal(r.status, 1, `${dirName}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /unsafe installed layout/, dirName);
    assert.equal(treeBytes(outside), beforeOutside, `${dirName}: the outside files are untouched`);
    assert.equal(treeBytes(e.prefix), beforePrefix, `${dirName}: nothing inside the prefix was deleted`);
    assert.equal(treeBytes(e.apps), beforeApps, `${dirName}: the menu entry stays`);
  }
});
test('M-INST2: an unreadable retired list refuses the update and leaves prefix and applications byte-identical', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  planted(e, L.RETIRED_FILES[0]);
  // a copy of the installer whose lib.cjs does not export RETIRED_FILES (the list «cannot be read»)
  const pk = tmp();
  fs.copyFileSync(SCRIPT, path.join(pk, 'install.sh'));
  fs.writeFileSync(path.join(pk, 'lib.cjs'), fs.readFileSync(path.join(path.dirname(SCRIPT), 'lib.cjs'), 'utf8').replace('checkInstalledLayout, RETIRED_FILES,', 'checkInstalledLayout,'));
  const before = [treeBytes(e.prefix), treeBytes(e.apps)];
  const r = cp.spawnSync('sh', [path.join(pk, 'install.sh'), st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: e.home } });
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr, /cannot read the retired file list/);
  assert.deepEqual([treeBytes(e.prefix), treeBytes(e.apps)], before, 'nothing was touched');
  assert.deepEqual(runtimeTempLeftovers(e), [], 'no temp leftovers');
});
test('M-INST2: a failing rm of a retired file warns and the update still completes (no mixed state)', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const files = L.RETIRED_FILES.map(rel => planted(e, rel));
  // a PATH shim whose rm fails for the retired files only (the real rm for everything else)
  const bin = tmp(); const realRm = fs.existsSync('/usr/bin/rm') ? '/usr/bin/rm' : '/bin/rm';
  fs.writeFileSync(path.join(bin, 'rm'), `#!/bin/sh\ncase "$*" in *agents-direct.cjs*|*ask-tool.cjs*) echo "rm: cannot remove: Permission denied" >&2; exit 1;; esac\nexec ${realRm} "$@"\n`, { mode: 0o755 });
  const r = cp.spawnSync('sh', [SCRIPT, st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: e.home } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout + r.stderr, /could not remove the retired file/, 'the failure is reported');
  for (const f of files) assert.ok(fs.existsSync(f), 'the file that could not be removed is still there (tolerated by the layout check)');
  assert.ok(fs.existsSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`)), 'the menu entry was installed: the update ran to its end');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  // and the next update (a working rm) removes them
  assert.equal(install(st, e).status, 0);
  for (const f of files) assert.equal(fs.existsSync(f), false);
});
test('M-INST2: remove_retired itself only unlinks plain regular files (the layout check cannot mask a mutation of its guard)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const m = /^remove_retired\(\) \{\n[\s\S]*?^\}\n/m.exec(src);
  assert.ok(m, 'remove_retired is defined at the top level of install.sh');
  const base = tmp(); const prefix = path.join(base, 'p'); const outside = path.join(base, 'outside.txt');
  fs.mkdirSync(path.join(prefix, 'd'), { recursive: true });
  fs.writeFileSync(outside, 'keep');
  fs.symlinkSync(outside, path.join(prefix, 'd', 'link.cjs'));      // a symlink at a retired path
  fs.mkdirSync(path.join(prefix, 'd', 'dir.cjs'));                  // a directory at a retired path
  fs.writeFileSync(path.join(prefix, 'd', 'plain.cjs'), 'x');       // a plain file
  const script = `set -eu\nPREFIX=${JSON.stringify(prefix)}\nRETIRED="d/link.cjs d/dir.cjs d/plain.cjs d/absent.cjs"\nnote() { printf '%s\\n' "$*"; }\n${m[0]}\nremove_retired\n`;
  const r = cp.spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.lstatSync(path.join(prefix, 'd', 'link.cjs')).isSymbolicLink(), 'the symlink is left alone (guard `[ ! -L ]`)');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.ok(fs.statSync(path.join(prefix, 'd', 'dir.cjs')).isDirectory(), 'the directory is left alone (guard `[ -f ]`)');
  assert.equal(fs.existsSync(path.join(prefix, 'd', 'plain.cjs')), false, 'the plain file is removed');
});

// K3-09 M-INST3 (verifier: three guard mutants survived the 40 tests). They pin the three guards that delete files.
test('M-INST3: a tampered receipt.json naming «..» paths aborts --uninstall and the file OUTSIDE the prefix survives', () => {
  for (const evil of ['../victim.txt', 'desktop-pi/../../victim.txt']) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    fs.rmSync(path.join(e.prefix, 'runtime'), { recursive: true }); // no runtime: the list comes from the RECEIPT
    const victim = path.join(path.dirname(e.prefix), 'victim.txt');   // what `<prefix>/<evil>` resolves to
    fs.writeFileSync(victim, 'precious');
    const rp = path.join(e.prefix, 'receipt.json');
    const rec = JSON.parse(fs.readFileSync(rp, 'utf8'));
    rec.files[evil] = 'a'.repeat(64);
    fs.writeFileSync(rp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o644 });
    const beforePrefix = treeBytes(e.prefix), beforeApps = treeBytes(e.apps);
    const r = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
    assert.equal(r.status, 1, `${evil}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /unsafe installed layout/, evil);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'precious', `${evil}: the file outside the prefix is untouched`);
    assert.equal(treeBytes(e.prefix), beforePrefix, `${evil}: nothing inside the prefix was deleted`);
    assert.equal(treeBytes(e.apps), beforeApps, `${evil}: the menu entry stays`);
  }
});
test('M-INST3: --uninstall leaves a symlink and a non-empty directory sitting at retired paths, and never touches what the link points to', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const outside = path.join(tmp(), 'external.txt'); fs.writeFileSync(outside, 'precious');
  const linkAt = path.join(e.prefix, 'desktop-pi', 'ask-tool.cjs');           // a retired path that is a symlink to an external FILE
  fs.symlinkSync(outside, linkAt);
  const dirAt = path.join(e.prefix, 'desktop-daemon', 'src', 'agents-direct.cjs'); // a retired path that is a directory WITH content
  fs.mkdirSync(dirAt, { recursive: true }); fs.writeFileSync(path.join(dirAt, 'keep.txt'), 'user data');
  const r = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.equal(r.status, 0, `the uninstall finishes (it removes what is ours and leaves the rest): ${r.stderr}${r.stdout}`);
  assert.ok(fs.lstatSync(linkAt).isSymbolicLink(), 'the symlink at a retired path is kept (guard «! -L»)');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'precious', 'the external file is untouched');
  assert.equal(fs.readFileSync(path.join(dirAt, 'keep.txt'), 'utf8'), 'user data', 'the directory with content is kept (guard «-f», never rm on a directory)');
  assert.equal(fs.existsSync(path.join(e.prefix, 'koda')), false, 'what IS ours is gone');
  assert.equal(fs.existsSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`)), false, 'and so is the menu entry');
  assert.match(r.stdout, /Kept .* it still holds files that are not ours/);
});

// K3-09 M-INST4 (human «dale»): --uninstall refuses the SAME ancestor chain the install refuses (checkInstalledLayout /
// the install-time walk): a PREFIX that is a symlink, or any parent of it, is never followed. Before any removal.
test('M-INST4: --uninstall refuses a PREFIX that is a symlink, or whose parent is one, and the target is byte-identical', () => {
  for (const mode of ['prefix', 'parent', 'apps', 'apps-parent']) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    const real = path.join(e.home, 'elsewhere'); fs.mkdirSync(real);
    let prefix = e.prefix, apps = e.apps, moved;
    if (mode === 'prefix') { moved = path.join(real, 'koda'); fs.renameSync(e.prefix, moved); fs.symlinkSync(moved, e.prefix); }
    if (mode === 'parent') { moved = path.join(real, 'share'); fs.renameSync(path.dirname(e.prefix), moved); fs.symlinkSync(moved, path.dirname(e.prefix)); apps = path.join(path.dirname(e.prefix), 'applications'); }
    if (mode === 'apps') { moved = path.join(real, 'applications'); fs.renameSync(e.apps, moved); fs.symlinkSync(moved, e.apps); }
    if (mode === 'apps-parent') { moved = path.join(real, 'sharedapps'); fs.mkdirSync(path.join(moved, 'applications'), { recursive: true });
      fs.renameSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`), path.join(moved, 'applications', `${L.IDENTIFIER}.desktop`));
      fs.rmSync(e.apps, { recursive: true }); fs.symlinkSync(moved, path.join(e.home, 'appslink')); apps = path.join(e.home, 'appslink', 'applications'); }
    const before = treeBytes(real);
    const r = run(['--uninstall', '--prefix', prefix, '--applications-dir', apps], e);
    assert.equal(r.status, 1, `${mode}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /unsafe installed layout.*nothing was removed/, mode);
    assert.equal(treeBytes(real), before, `${mode}: the external destination is byte-identical`);
  }
});
test('M-INST4: a plain --uninstall (no link anywhere in the chain) still removes the install', () => {
  const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
  const r = run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
  assert.equal(fs.existsSync(e.prefix), false);
  assert.equal(fs.existsSync(path.join(e.apps, `${L.IDENTIFIER}.desktop`)), false);
});

// K3-09 M-INST5 (verifier F1 on M-INST4): install.sh arms its EXIT/INT/TERM trap long BEFORE the layout checks run, so a
// run that the symlink chain refuses still had its pid-named temp files unlinked THROUGH the link — receipt.json.new.$$,
// .new.$$.com.abitog.Koda.desktop and <staged>.new.$$ — inside the very folder the run just refused to touch: «nothing was
// removed» / «nothing was installed» were not strictly true. The cleanup is now armed only once the chain has passed.
const probePid = () => Number(cp.spawnSync('sh', ['-c', 'printf "%s\\n" $$'], { encoding: 'utf8' }).stdout.trim());
/* The staged-file temp names, planted for a few pids after a probe (insurance: at either refusal INSTALL_FILES is still
   empty, so the trap names only receipt.json and the .desktop — and those two use the EXACT pid, planted by the wrapper). */
function plantStagedTempDecoys(dir, base) {
  const names = [];
  for (let n = base; n <= base + 2; n += 1) for (const f of L.STAGED) if (f !== ARCHIVE) names.push(`${f}.new.${n}`);
  for (const name of names) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `decoy ${name}\n`, { mode: 0o644 });
  }
  return names.length;
}
/* `sh -c 'printf %s $$ > pidfile; plant the two temp names the trap uses for $$; exec sh install.sh …'`: exec keeps the
   pid, so the decoys carry the exact name the refused run will reach for (no pid window, nothing planted is guessed). */
function runWithPid(args, e, plantDirs = []) {
  const pidFile = path.join(e.home, 'installer.pid');
  const script = 'pidfile=$1; dirs=$2; shift 2\n'
    + 'printf "%s\\n" $$ > "$pidfile" || exit 1\n'
    + 'IFS=,\n'
    + 'for d in $dirs; do\n'
    + `  for n in receipt.json.new.$$ .new.$$.${L.IDENTIFIER}.desktop; do\n`
    + '    printf "decoy %s\\n" "$n" > "$d/$n" || exit 1\n'
    + '  done\n'
    + 'done\n'
    + 'unset IFS\n'
    + 'exec sh "$@"\n';
  const r = cp.spawnSync('sh', ['-c', script, 'sh', pidFile, plantDirs.join(','), SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: e.home } });
  let pid = null;
  try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); } catch { pid = null; }
  const planted = pid === null ? [] : [`/.new.${pid}.${L.IDENTIFIER}.desktop`, `/receipt.json.new.${pid}`]
    .map(line => `${line} ${sha(Buffer.from(`decoy ${line.slice(1)}\n`))}`);
  return { r, pid, planted };
}
/* treeBytes before/after reported as the lines that changed: the run may only ADD the decoys the wrapper planted. */
function assertOnlyPlanted(before, after, planted, msg) {
  const a = new Set(before.split('\n')), b = new Set(after.split('\n'));
  const removed = [...a].filter(x => !b.has(x)), added = [...b].filter(x => !a.has(x));
  assert.deepEqual({ removed, added: added.sort() }, { removed: [], added: [...planted].sort() }, msg);
}
const tempsLeftIn = d => { // every «<name>.new.<pid>» still sitting under d (runtime/ skipped: it never holds temps)
  const out = [];
  const walk = dir => { for (const n of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, n), st = fs.lstatSync(f);
    if (st.isDirectory() && !st.isSymbolicLink()) { if (n !== 'runtime') walk(f); } else if (/\.new\.\d+(\.|$)/.test(n)) out.push(path.relative(d, f));
  } };
  if (fs.existsSync(d)) walk(d);
  return out;
};

test('M-INST5: a --uninstall refused by the symlink chain unlinks no temp name through the link (or anywhere else)', () => {
  for (const mode of ['prefix', 'apps']) {
    const st = stage(), e = env(); assert.equal(install(st, e).status, 0);
    const real = path.join(e.home, 'elsewhere'); fs.mkdirSync(real);
    let prefix = e.prefix, apps = e.apps;
    if (mode === 'prefix') { fs.renameSync(e.prefix, path.join(real, 'koda')); fs.symlinkSync(path.join(real, 'koda'), e.prefix); }
    else { fs.renameSync(e.apps, path.join(real, 'applications')); fs.symlinkSync(path.join(real, 'applications'), e.apps); }
    const realPrefix = mode === 'prefix' ? path.join(real, 'koda') : e.prefix;
    const realApps = mode === 'apps' ? path.join(real, 'applications') : e.apps;
    const base = probePid();
    plantStagedTempDecoys(realPrefix, base); plantStagedTempDecoys(realApps, base); // both sides of the refused chain
    const before = [treeBytes(realPrefix), treeBytes(realApps)];
    const { r, pid, planted } = runWithPid(['--uninstall', '--prefix', prefix, '--applications-dir', apps], e, [realPrefix, realApps]);
    assert.equal(r.status, 1, `${mode}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /unsafe installed layout.*nothing was removed/, mode);
    assert.equal(planted.length, 2, `${mode}: the wrapper planted both temp names for pid ${pid}`);
    assertOnlyPlanted(before[0], treeBytes(realPrefix), planted, `${mode}: no temp name under the prefix was unlinked (pid ${pid})`);
    assertOnlyPlanted(before[1], treeBytes(realApps), planted, `${mode}: no temp name under the applications dir was unlinked (pid ${pid})`);
  }
});

test('M-INST5: an INSTALL refused by the layout check unlinks no temp name through the link either', () => {
  for (const mode of ['prefix', 'apps']) {   // the two dies that refuse the chain: checkInstalledLayout and the applications walk
    const st = stage(), e = env();
    const real = path.join(e.home, 'elsewhere'); fs.mkdirSync(real);
    fs.mkdirSync(path.dirname(e.apps), { recursive: true }); // nothing is installed yet: the share dir must exist for the link
    let prefix = e.prefix, apps = e.apps;
    if (mode === 'prefix') { fs.mkdirSync(path.join(real, 'koda')); fs.symlinkSync(path.join(real, 'koda'), e.prefix); }
    else { fs.mkdirSync(path.join(real, 'applications')); fs.symlinkSync(path.join(real, 'applications'), e.apps); }
    const dest = path.join(real, mode === 'prefix' ? 'koda' : 'applications');
    // only the link target (and, for a linked prefix, the real applications dir): decoys inside a REAL prefix would trip
    // the «unexpected installed file» complaint instead of the symlink refusal this test is about
    const dirs = mode === 'prefix' ? [dest, e.apps] : [dest];
    if (mode === 'prefix') fs.mkdirSync(e.apps, { recursive: true });
    const base = probePid();
    for (const d of dirs) plantStagedTempDecoys(d, base);
    const before = dirs.map(treeBytes);
    const { r, pid, planted } = runWithPid([st, '--prefix', prefix, '--applications-dir', apps, '--project-root', e.root], e, dirs);
    assert.equal(r.status, 1, `${mode}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /unsafe installed layout: nothing was installed/, mode);
    dirs.forEach((d, i) => assertOnlyPlanted(before[i], treeBytes(d), planted, `${mode}: no temp name under ${d} was unlinked (pid ${pid})`));
    // the temp dir the run made BESIDE the prefix (never through it) is still swept: no litter, no half-run
    assert.deepEqual(runtimeTempLeftovers({ prefix }), [], `${mode}: the private runtime temp dir is swept`);
  }
});

test('M-INST5: a legitimate mid-install failure, after the chain passed, still sweeps its own temp files', () => {
  const st = stage(), e = env();
  // a PATH shim whose mv fails on ONE staged rename: every temp copy already exists when the script aborts (set -eu)
  const bin = tmp(); const realMv = fs.existsSync('/usr/bin/mv') ? '/usr/bin/mv' : '/bin/mv';
  fs.writeFileSync(path.join(bin, 'mv'), `#!/bin/sh\ncase "$*" in *koda-launcher.new.*) echo "mv: cannot move: Permission denied" >&2; exit 1;; esac\nexec ${realMv} "$@"\n`, { mode: 0o755 });
  const r = cp.spawnSync('sh', [SCRIPT, st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: e.home } });
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr, /Permission denied/, 'the run aborted inside the staging loop');
  assert.deepEqual(tempsLeftIn(e.prefix), [], 'no <file>.new.<pid> is left under the prefix');
  assert.deepEqual(tempsLeftIn(e.apps), [], 'the generated .desktop temp is swept too');
  assert.deepEqual(runtimeTempLeftovers(e), [], 'and the private runtime temp dir');
  // what was already renamed stays (a real failed install, not a rollback), and the install is still installable
  assert.ok(fs.existsSync(path.join(e.prefix, 'koda')), 'the file renamed before the failure stays');
  assert.equal(install(st, e).status, 0, 'a plain run afterwards succeeds');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
});

// K3-09 M-INST6 (verifier finding 1 on M-INST5, L41): install.sh armed `trap cleanup EXIT INT TERM` in ONE shot. Under
// dash (this host's /bin/sh), bash and busybox ash a trap installed for INT/TERM runs its handler and the script then
// CONTINUES after the interrupted command — so a Ctrl-C/SIGTERM landing between «the old runtime is moved aside» and
// «the new one is renamed into place» let the run go on, re-creating PREFIX/runtime from the restored old one and then
// nesting the new runtime INSIDE it (runtime/runtime), still exiting 0. The INT/TERM handlers now clean up AND exit
// non-zero (cleanup runs exactly once, the old runtime goes back as it was). The signal is delivered the way a user
// does it: a PATH `mv` shim whose ONLY matching call does its rename and then signals the installer (kill -INT/-TERM
// $PPID) — the interrupt lands on the command boundary install.sh is stuck on, not inside the rename.
const realMv = fs.existsSync('/usr/bin/mv') ? '/usr/bin/mv' : '/bin/mv';
/* A PATH `mv` shim: every other call goes to the real mv untouched, and the ONE call whose arguments match `match` runs
   `body` with $@ still the original arguments (so a body performs the rename itself or deliberately does not). */
function mvShim(match, body) {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'mv'), `#!/bin/sh\ncase "$*" in\n  ${match})\n${body}\n    ;;\nesac\nexec ${realMv} "$@"\n`, { mode: 0o755 });
  return bin;
}
const shq = s => `'${s.split("'").join(`'\\''`)}'`;
/* K3-09 M-INST7: a glob over "$*" cannot tell the two moves apart that both carry a «.runtime.old.<pid>» argument —
   `mv $PREFIX/runtime <about>/.runtime.old.<pid>` (the move-aside) and cleanup's `mv <about>/.runtime.old.<pid>
   $PREFIX/runtime` (the restore). keying on "$*" also hit cleanup's own restore, so the «aside» case was ambiguous.
   This shim matches the exact source install.sh passes for the move-aside plus a .runtime.old.<pid> destination, nothing
   else. */
function asideShim(prefix, body) {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'mv'), `#!/bin/sh\nisold=0\ncase "$2" in\n  */.runtime.old.*) isold=1 ;;\nesac\n` +
    `if [ "$1" = ${shq(`${prefix}/runtime`)} ] && [ "$isold" = 1 ]; then\n${body}\nfi\nexec ${realMv} "$@"\n`, { mode: 0o755 });
  return bin;
}
/* The generated menu entry is renamed with `mv -f <apps>/.new.<pid>.com.abitog.Koda.desktop
   <apps>/com.abitog.Koda.desktop`. That basename ALSO travels through the install-files loop as
   `<prefix>/com.abitog.Koda.desktop.new.<pid>` (the staged template), so a bare glob on "$*" hits the wrong move: this
   shim keys on the source argument living in the applications dir. */
function desktopRenameShim(apps, body) {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'mv'), `#!/bin/sh\ncase "$2" in\n  ${shq(`${apps}/.new.`)}*${shq('.com.abitog.Koda.desktop')})\n${body}\n    ;;\nesac\nexec ${realMv} "$@"\n`, { mode: 0o755 });
  return bin;
}
/* The user's Ctrl-C/SIGTERM arrives on the command boundary install.sh is stuck on: the rename is already done when the
   trap runs, so the state under test does not depend on the moment dash/bash choose to run a deferred handler, and no
   child of the shim can touch the tree after the installer has exited. */
const signAfterRename = signo => `    ${realMv} "$@"; rc=$?\n    kill -${signo} "$PPID" 2>/dev/null\n    sleep 0.3\n    exit $rc`;
// The swap can stop in two places: the rename does not happen, or it happens and the shell is told it failed (the new
// runtime is then already in place and the restore has to REPLACE it instead of nesting itself inside it).
const FAIL_BEFORE_RENAME = '    echo "mv: cannot move: Permission denied" >&2\n    exit 1';
const FAIL_AFTER_RENAME = `    ${realMv} "$@"\n    echo "mv: cannot move: Permission denied" >&2\n    exit 1`;
const runSh = (sh, st, e, bin) => cp.spawnSync(sh, [SCRIPT, st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root],
  { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: e.home } });
/* Every case needs an install whose PREFIX/runtime is the OLD runtime that must come back. One real install seeds them
   all (a full run per case would cost ~1.5 s each and this check has a wall-clock cap in run-node-checks.cjs) and the
   marker makes «the old runtime» distinguishable from the new one, which comes from the same stage and would otherwise
   be byte-identical (runtime/ is the one unenumerated dir). */
let SEED = null;
function seededInstall() {
  if (!SEED) {
    const st = stage(), e = env();
    assert.equal(install(st, e).status, 0);
    fs.writeFileSync(path.join(e.prefix, 'runtime', 'OLD-RUNTIME-MARKER'), 'the previous runtime\n', { mode: 0o600 });
    SEED = { st, prefix: e.prefix, apps: e.apps };
  }
  return SEED;
}
function copyInstall(seed) {
  const e = env();
  fs.mkdirSync(path.dirname(e.prefix), { recursive: true });
  for (const [from, to] of [[seed.prefix, e.prefix], [seed.apps, e.apps]]) {
    fs.cpSync(from, to, { recursive: true });
    // cpSync creates the directories with the PROCESS umask, not the source mode (this host: 0002 -> group writable),
    // so the copy would fail checkInstalledLayout. Give every copied path the mode its source has.
    const sameModes = (a, b) => {
      const st = fs.statSync(a);
      fs.chmodSync(b, st.mode & 0o777);
      if (!st.isDirectory()) return;
      for (const n of fs.readdirSync(a)) sameModes(path.join(a, n), path.join(b, n));
    };
    sameModes(from, to);
  }
  return e;
}
function assertRuntimeRolledBack(e, before, label) {
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'runtime')), false, `${label}: the new runtime is never nested inside runtime/`);
  assert.deepEqual(runtimeTempLeftovers(e), [], `${label}: no .runtime.new.<pid>/.runtime.old.<pid> left beside the prefix`);
  assert.equal(treeBytes(path.join(e.prefix, 'runtime')), before, `${label}: the OLD runtime/ is back byte-identical (marker and all)`);
}

// K3-09 M-INST6 finding 2 (verifier L41): the restore path of cleanup had no test at all. A failure AFTER the
// old runtime was moved aside and BEFORE the new one is in place must put the OLD runtime back (not leave runtime/
// missing, not leave the dotted temp dirs behind), and the prefix must stay installable. It comes first because it
// exercises the primitive the signal test below builds on.
test('M-INST6: a failure after the old runtime was moved aside and before the new one was in place puts the OLD runtime back', () => {
  const seed = seededInstall();
  const e = copyInstall(seed);
  const before = treeBytes(path.join(e.prefix, 'runtime'));
  for (const [variant, body] of Object.entries({ 'the rename never happens': FAIL_BEFORE_RENAME, 'the rename happens and the shell is told it failed': FAIL_AFTER_RENAME })) {
    const env = variant === 'the rename never happens' ? e : copyInstall(seed);
    const bytes = variant === 'the rename never happens' ? before : treeBytes(path.join(env.prefix, 'runtime'));
    const r = runSh('sh', seed.st, env, mvShim('*.runtime.new.*', body));
    assert.equal(r.status, 1, `${variant}: ${r.stderr}${r.stdout}`);
    assert.match(r.stderr, /cannot move the extracted runtime into/, `${variant}: the run aborted at exactly that rename`);
    assertRuntimeRolledBack(env, bytes, variant);
    assert.deepEqual(L.checkInstalledLayout(env.prefix), [], `${variant}: the restored install still verifies`);
  }
  // and a plain install afterwards still works, replacing the restored old runtime with the new one
  const again = install(seed.st, e);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', 'node')), 'the new runtime is installed');
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'OLD-RUNTIME-MARKER')), false, 'the old runtime was replaced, not merged');
  assert.deepEqual(runtimeTempLeftovers(e), []);
});

// K3-09 M-INST6 finding 1: under dash the handler runs and the script CONTINUES; the run must abort and leave the old
// runtime untouched instead.
test('M-INST6: a SIGINT/SIGTERM delivered mid-install (sh = dash) aborts non-zero and never nests the new runtime inside runtime/', () => {
  const seed = seededInstall();
  const probe = cp.spawnSync('sh', ['-c', 'command -v dash'], { encoding: 'utf8' });
  const dashPresent = probe.status === 0 && probe.stdout.trim() !== '';
  // K3-09 M-INST7: the exit code is part of the contract (128+signal), not just «non-zero»: a trap that cleans up and
  // then lets the script go on can still end non-zero for an unrelated reason.
  const runs = [
    { sh: 'sh', signo: 'INT', phase: 'aside', code: 130 },    // the documented window: right after the old runtime was moved aside
    { sh: 'sh', signo: 'TERM', phase: 'move-in', code: 143 },  // the new runtime already in place: the restore must replace it
  ];
  // and the `dash` binary invoked by name, explicitly (on macOS /bin/sh is bash and there is no dash: the two runs above
  // are then bash's own semantics). One case each, not the full matrix: every case is a full install run and this check
  // has a wall-clock cap in run-node-checks.cjs.
  if (dashPresent) runs.push({ sh: 'dash', signo: 'INT', phase: 'move-in', code: 130 });
  for (const { sh, signo, phase, code } of runs) {
    const label = `${sh}: SIG${signo} on the ${phase} rename`;
    const e = copyInstall(seed);
    const before = treeBytes(path.join(e.prefix, 'runtime'));
    const bin = phase === 'aside' ? asideShim(e.prefix, signAfterRename(signo)) : mvShim('*.runtime.new.*', signAfterRename(signo));
    const r = runSh(sh, seed.st, e, bin);
    assert.equal(r.status, code, `${label}: the interrupted install must clean up and exit ${code} = 128+SIG${signo}, not go on installing: ${r.stdout}${r.stderr}`);
    assertRuntimeRolledBack(e, before, label);
    assert.deepEqual(L.checkInstalledLayout(e.prefix), [], `${label}: the prefix is still a verifying layout`);
  }
});

// K3-09 M-INST7 (verifier FAIL on M-INST6): cleanup restored with `if [ -d "$RUNTIME_OLD" ]`, so ANY directory named
// «.runtime.old.<pid>» counted as the one THIS run had moved aside. A run killed by SIGHUP/SIGQUIT/SIGKILL (there was no
// trap for HUP/QUIT, so closing the terminal killed it without cleanup) leaves that name behind; a later run that gets the
// SAME pid (pid reuse) and then fails BETWEEN «the chain passed» and the swap — here the .desktop rename fails — deleted
// the WORKING PREFIX/runtime and put the stale directory in its place. The other, older half of the same defect: the
// move-aside `mv "$PREFIX/runtime" "$RUNTIME_OLD"` also NESTS when that name already exists, so an interrupt on the
// move-in left runtime/{STALE, runtime/}. Ownership is now explicit (only the mv this run performed arms the restore) and
// the swap refuses to start when the name a killed run left behind is already there.
const STALE_BODY = 'stale from a killed run\n';
/* What a stale «.runtime.old.<pid>» holds when nothing touched it: its one file and no nested runtime/. */
const STALE_TREE = `/STALE ${sha(Buffer.from(STALE_BODY))}`;
/* Runs install.sh with the stale directory ALREADY in place under the pid the installer is about to have: the wrapper
   creates it under $$ and then `exec`s the installer, so the pid never changes (this is what pid reuse reaches). */
function runWithStaleOld(sh, st, e, bin) {
  const dir = `${path.dirname(e.prefix)}/.runtime.old.$$`;
  const wrapper = `mkdir -p "${dir}" || exit 9\nprintf '%s' ${shq(STALE_BODY)} > "${dir}/STALE" || exit 9\nexec "$0" "$@"`;
  return cp.spawnSync('sh', ['-c', wrapper, sh, SCRIPT, st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root],
    { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: e.home } });
}
/* The stale directory is not ours: it must come out exactly as the killed run left it (never restored into the prefix,
   never nested into, never removed). It is also the only dotted temp name allowed to stay beside the prefix here. */
function assertStaleLeftAlone(e, label) {
  const left = runtimeTempLeftovers(e);
  assert.equal(left.length, 1, `${label}: only the stale dir a killed run left is beside the prefix (got ${left.join(', ') || 'nothing'})`);
  assert.match(left[0], /^\.runtime\.old\.\d+$/, `${label}: the stale name is still the stale one (${left[0]})`);
  assert.equal(treeBytes(path.join(path.dirname(e.prefix), left[0])), STALE_TREE, `${label}: the stale dir is untouched (no nested runtime/)`);
}

// M-INST7 case (a): exactly the verifier's repro (stale same-pid name + a failing .desktop rename, i.e. a failure after
// CLEAN_OK=1 and before the swap). The ownership flag alone decides this one: the swap is never reached.
test('M-INST7: a failure after the chain passed but before the swap never replaces the WORKING runtime with a stale «.runtime.old.<pid>» left by a killed run', () => {
  const seed = seededInstall();
  const e = copyInstall(seed);
  const before = treeBytes(path.join(e.prefix, 'runtime'));
  const r = runWithStaleOld('sh', seed.st, e, desktopRenameShim(e.apps, FAIL_BEFORE_RENAME));
  assert.equal(r.status, 1, `the run aborted at the .desktop rename: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /cannot move: Permission denied/, 'it is the .desktop rename that failed, after the chain passed and before the swap');
  assert.equal(treeBytes(path.join(e.prefix, 'runtime')), before, 'the working runtime/ is byte-identical: not deleted, not replaced by the stale dir');
  assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', 'OLD-RUNTIME-MARKER')), 'the marker of the old runtime is still there');
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'STALE')), false, 'the stale dir did not land inside runtime/');
  assertStaleLeftAlone(e, 'stale + .desktop failure');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), [], 'the prefix still holds a verifying install');
  // a stale name carrying ANOTHER pid is never ours: a plain run installs normally and leaves it exactly where it is
  const again = install(seed.st, e);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'OLD-RUNTIME-MARKER')), false, 'the new runtime is installed');
  assertStaleLeftAlone(e, 'stale (another pid) + a plain run');
});

// M-INST7 case (b): the nesting half. Before the fix this run moved PREFIX/runtime INTO the existing stale dir and, with
// the interrupt on the move-in, restored the two of them over the prefix (runtime/{STALE, runtime/}).
test('M-INST7: with the stale name in place the swap refuses to start, so an interrupt on the move-in rename can never nest a runtime inside runtime/', () => {
  const seed = seededInstall();
  const e = copyInstall(seed);
  const before = treeBytes(path.join(e.prefix, 'runtime'));
  const r = runWithStaleOld('sh', seed.st, e, mvShim('*.runtime.new.*', signAfterRename('INT')));
  assert.equal(r.status, 1, `refused before anything was moved: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /already exists/, 'the refusal names the stale directory');
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'runtime')), false, 'no runtime nested inside runtime/');
  assert.equal(fs.existsSync(path.join(e.prefix, 'runtime', 'STALE')), false, 'the stale dir was not restored over the working runtime');
  assert.equal(treeBytes(path.join(e.prefix, 'runtime')), before, 'the working runtime/ is byte-identical');
  assertStaleLeftAlone(e, 'stale + SIGINT on the move-in');
  assert.deepEqual(L.checkInstalledLayout(e.prefix), [], 'the prefix still holds a verifying install');
});

// M-INST7 case (c): closing the terminal (SIGHUP) or SIGHUP's cousin SIGQUIT killed the installer without cleanup — that
// is exactly how a stale «.runtime.old.<pid>» appears. Both signals now clean up and exit 128+signal.
test('M-INST7: SIGHUP and SIGQUIT mid-swap (dash) clean up and exit 129/131, putting the old runtime back', () => {
  const seed = seededInstall();
  const probe = cp.spawnSync('sh', ['-c', 'command -v dash'], { encoding: 'utf8' });
  const dashPresent = probe.status === 0 && probe.stdout.trim() !== '';
  const sh = dashPresent ? 'dash' : 'sh'; // on macOS /bin/sh is bash and there is no dash: bash's own semantics then
  const runs = [
    { signo: 'HUP', phase: 'aside', code: 129 },
    { signo: 'QUIT', phase: 'move-in', code: 131 },
  ];
  for (const { signo, phase, code } of runs) {
    const label = `${sh}: SIG${signo} on the ${phase} rename`;
    const e = copyInstall(seed);
    const before = treeBytes(path.join(e.prefix, 'runtime'));
    const bin = phase === 'aside' ? asideShim(e.prefix, signAfterRename(signo)) : mvShim('*.runtime.new.*', signAfterRename(signo));
    const r = runSh(sh, seed.st, e, bin);
    assert.equal(r.status, code, `${label}: must clean up and exit ${code} = 128+SIG${signo}: ${r.stdout}${r.stderr}`);
    assertRuntimeRolledBack(e, before, label);
    assert.deepEqual(L.checkInstalledLayout(e.prefix), [], `${label}: the prefix is still a verifying layout`);
  }
});

test('uninstall → install round trip restores a verifying install', () => {
  const st = stage(), e = env();
  assert.equal(install(st, e).status, 0);
  assert.equal(run(['--uninstall', '--prefix', e.prefix, '--applications-dir', e.apps], e).status, 0);
  assert.equal(install(st, e).status, 0);
  assert.deepEqual(L.checkInstalledLayout(e.prefix), []);
  assert.ok(fs.existsSync(path.join(e.prefix, 'runtime', 'node')));
});

test('unsafe or colliding inputs are refused before anything is touched', () => {
  const st = stage();
  const bad = [
    ['relative prefix', () => ['--prefix', 'relative/dir']],
    ['prefix with space', e => ['--prefix', path.join(e.home, 'a b')]],
    ['prefix with quote', e => ['--prefix', path.join(e.home, 'a"b')]],
    ['prefix with percent', e => ['--prefix', path.join(e.home, 'a%b')]],
    ['prefix with dotdot', e => ['--prefix', `${e.home}/x/../y`]],
    ['prefix is /', () => ['--prefix', '/']],
    ['prefix is the Preview root', e => ['--prefix', path.join(e.home, 'share', 'com.abitog.Abito.Preview')]],
    ['prefix is the stage itself while a stranger lives there', e => ['--prefix', e.home, '--project-root', '/nonexistent/dir']],
    ['project root missing', e => ['--project-root', path.join(e.home, 'nope')]],
    ['project root relative', () => ['--project-root', 'rel']],
    ['project root with space', e => ['--project-root', path.join(e.home, 'x y')]],
    ['unknown flag', () => ['--bogus']],
  ];
  for (const [name, mk] of bad) {
    const e = env(); fs.mkdirSync(path.join(e.home, 'x y'), { recursive: true });
    const before = snapshot(e);
    const r = run([st, '--prefix', e.prefix, '--applications-dir', e.apps, '--project-root', e.root, ...mk(e)], e);
    assert.notEqual(r.status, 0, name);
    assert.equal(snapshot(e), before, `${name}: nothing touched`);
  }
});

test('defaults are documented: --help names the default prefix and says the project root is required; usage on no stage', () => {
  const e = env();
  const help = run(['--help'], e); assert.equal(help.status, 0);
  assert.match(help.stdout, /\.local\/share\/koda/);
  // public release (abito-release): no one else's checkout is a default — the project root is asked for
  assert.match(help.stdout, /--project-root DIR\s+\(required\)/); assert.doesNotMatch(help.stdout, /sb-second-brain/);
  assert.match(help.stdout, /--uninstall/); assert.match(help.stdout, /--prefix/); assert.match(help.stdout, /--project-root/);
  assert.notEqual(run([], e).status, 0);
});

test('public release: without --project-root nothing is installed and the error names the flag', () => {
  const e = env(); const st = stage();
  const before = snapshot(e);
  const r = run([st, '--prefix', e.prefix, '--applications-dir', e.apps], e);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--project-root/);
  assert.equal(snapshot(e), before, 'nothing touched');
});

// ---- K2-04 T6: the Koda 0.1 menu entry ---------------------------------------------------------------
// The 0.1 wrote ~/.local/share/applications/com.abitog.AbitoTauri.desktop and its binary stays installed. After updating the user
// would see two «Koda» in the menu. install.sh removes THAT exact file, only when it is the 0.1 entry (a regular file whose Exec
// names an `abito-island` launcher); it never removes the 0.1 install itself, and never touches any other file.
const LEGACY_DESKTOP = 'com.abitog.AbitoTauri.desktop';
// EXACTLY what the 0.1 install.sh produced: desktopText() with @INSTALL_DIR@ resolved and the Exec line rewritten.
const OLD_PREFIX = '/home/u/.local/share/abito-island';
const legacyEntry = (prefix = OLD_PREFIX, root = '/home/u/p') =>
  `[Desktop Entry]\nType=Application\nName=Koda\nComment=Koda\nExec=env ABITO_PROJECT_ROOT=${root} "${prefix}/abito-island-launcher"\nIcon=${prefix}/abito-island.png\nTerminal=false\nCategories=Utility;\nStartupWMClass=Abito-island\n`;

test('K2-04 T6: an update removes the 0.1 menu entry and leaves the 0.1 install and everything else alone', () => {
  const st = stage(), e = env();
  fs.mkdirSync(e.apps, { recursive: true });
  fs.writeFileSync(path.join(e.apps, LEGACY_DESKTOP), legacyEntry());
  fs.writeFileSync(path.join(e.apps, 'other-app.desktop'), '[Desktop Entry]\nName=Other\n');
  const old01 = path.join(e.home, 'share', 'abito-island'); fs.mkdirSync(old01, { recursive: true });
  fs.writeFileSync(path.join(old01, 'abito-island'), 'old binary');
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(fs.existsSync(path.join(e.apps, LEGACY_DESKTOP)), false, 'the 0.1 menu entry is gone');
  assert.ok(fs.existsSync(path.join(e.apps, 'com.abitog.Koda.desktop')), 'the new entry is there');
  assert.ok(fs.existsSync(path.join(e.apps, 'other-app.desktop')), 'other entries are untouched');
  assert.equal(fs.readFileSync(path.join(old01, 'abito-island'), 'utf8'), 'old binary', 'the 0.1 install itself is never removed');
  assert.match(r.stdout, /Removed the Koda 0\.1 menu entry/);
});

// The decision itself is one shell function in install.sh. The cases below run THAT function (extracted from the shipped script, not a
// copy) against each file: a full install per case would cost ~0.7 s each and this check has a wall-clock cap (240 s on macOS).
// Three full installs elsewhere in this block prove the wiring (removed on update, kept when edited, nothing on a clean machine).
function legacyDecision(files) {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const start = src.indexOf('legacy_menu_entry_is_01() {');
  assert.ok(start > 0, 'the function is in install.sh');
  const end = src.indexOf('\n}\n', start);
  assert.ok(end > start, 'the end of the function is found');
  const fn = src.slice(start, end + 3);
  assert.ok(fn.split('\n').length > 15 && fn.trimEnd().endsWith('}'), 'the WHOLE function was extracted, not a prefix');
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'fn.sh'), fn);
  const out = {};
  for (const [name, make] of Object.entries(files)) {
    const apps = path.join(dir, name.replace(/\W+/g, '_')); fs.mkdirSync(apps);
    make(apps);
    const target = path.join(apps, LEGACY_DESKTOP);
    const r = cp.spawnSync('sh', ['-c', 'set -eu; . "$1"; if legacy_menu_entry_is_01 "$2"; then echo yes; else echo no; fi', 'sh', path.join(dir, 'fn.sh'), target], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${name}: the function never aborts the installer (set -eu): ${r.stderr}`);
    out[name] = r.stdout.trim();
  }
  return out;
}

test('K2-04 T6: the 0.1 menu entry check keeps every file that is not exactly the 0.1 one (links, directories, every realistic user edit)', () => {
  const ours = legacyEntry();
  const write = text => apps => fs.writeFileSync(path.join(apps, LEGACY_DESKTOP), text);
  const keep = {
    'another program': write(ours.replace(`"${OLD_PREFIX}/abito-island-launcher"`, '"/usr/bin/other-app"')),
    'a look-alike launcher': write(ours.replace('/abito-island-launcher"', '/my-abito-island-launcher"')),
    'a foreign program with our launcher as an argument': write(ours.replace('Exec=env', 'Exec=/usr/bin/other env')),
    'a comment added': write('# my note\n' + ours),
    'a blank line added': write(ours.replace('Type=Application\n', 'Type=Application\n\n')),
    'Name changed': write(ours.replace('Name=Koda', 'Name=My Koda')),
    'Icon elsewhere': write(ours.replace(`Icon=${OLD_PREFIX}/abito-island.png`, 'Icon=/usr/share/icons/x.png')),
    'an extra key': write(ours + 'Hidden=true\n'),
    'a duplicated Exec': write(ours.replace('Terminal=false\n', 'Terminal=false\nExec=/usr/bin/evil\n')),
    'CRLF line endings': write(ours.replace(/\n/g, '\r\n')),
    'an extra Exec argument': write(ours.replace('abito-island-launcher"', 'abito-island-launcher" --debug')),
    'a command substitution as the project root': write(ours.replace('/home/u/p', '$(touch /tmp/koda-pwn)')),
    'a project root with a space (the 0.1 refused it)': write(ours.replace('/home/u/p', '/srv/my project')),
    'a prefix with a quote (the 0.1 refused it)': write(legacyEntry('/opt/we"ird/abito-island')),
    'a relative project root': write(ours.replace('/home/u/p', 'relative/p')),
    'a project root the 0.1 safe_path refused (// . .. trailing /)': write(ours.replace('/home/u/p', '/home//u/../p/')),
    'a prefix the 0.1 safe_path refused (a . segment)': write(legacyEntry('/home/u/./abito-island')),
    'the filesystem root as the project root': write(ours.replace('/home/u/p', '/')),
    'a symlink': apps => { fs.writeFileSync(path.join(apps, 'real.desktop'), ours); fs.symlinkSync(path.join(apps, 'real.desktop'), path.join(apps, LEGACY_DESKTOP)); },
    'a directory': apps => fs.mkdirSync(path.join(apps, LEGACY_DESKTOP)),
    'a missing file': () => {},
  };
  const got = legacyDecision(keep);
  for (const name of Object.keys(keep)) assert.equal(got[name], 'no', `${name}: kept`);
  assert.equal(fs.existsSync('/tmp/koda-pwn'), false, 'the Exec line is never executed');
});

test('K2-04 T6: the 0.1 menu entry check recognises the exact 0.1 file for any prefix and project root the 0.1 install used', () => {
  const yes = {};
  for (const [prefix, root] of [['/home/u/.local/share/abito-island', '/home/u/p'], ['/opt/Koda_old-1.2/abito-island', '/srv/my-project_2/sub.dir'], ['/data/ab/abito-island', '/r']]) {
    yes[`${prefix} ${root}`] = apps => fs.writeFileSync(path.join(apps, LEGACY_DESKTOP), legacyEntry(prefix, root));
  }
  const got = legacyDecision(yes);
  for (const name of Object.keys(yes)) assert.equal(got[name], 'yes', `${name}: recognised`);
});

test('K2-04 T6: an edited 0.1 menu entry survives a real update (wiring of the check into the install)', () => {
  const st = stage(), e = env();
  fs.mkdirSync(e.apps, { recursive: true });
  const edited = legacyEntry().replace('Name=Koda', 'Name=My Koda');
  fs.writeFileSync(path.join(e.apps, LEGACY_DESKTOP), edited);
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(fs.readFileSync(path.join(e.apps, LEGACY_DESKTOP), 'utf8'), edited, 'byte-identical');
  assert.doesNotMatch(r.stdout, /Removed the Koda 0\.1 menu entry/);
});

test('K2-04 T6: a clean machine (no 0.1 entry) installs exactly as before and prints no removal line', () => {
  const st = stage(), e = env();
  const r = install(st, e);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.doesNotMatch(r.stdout, /Removed the Koda 0\.1 menu entry/);
});

console.log(`install-check: ${passed} passed`);
