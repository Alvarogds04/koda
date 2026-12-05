'use strict';
/* K2-02 T5 (S1, S3): the no-Node/no-Pi installer smokes exist, are wired into CI AFTER the existing smokes in the same
   job, refuse to run anywhere but a disposable GitHub-hosted runner, really remove every node/npm/npx/pi/corepack
   before installing, and assert what the parent decided (daemon running on <install>/runtime/node, installed
   status ok; Linux also records connect() with strace). Structural only: the scripts run for real on CI.
   Run: node apps/desktop-tauri/test-node/no-node-smoke-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const crate = path.resolve(__dirname, '..');
const repo = path.resolve(crate, '..', '..');
// A Windows checkout may convert these text files to CRLF (core.autocrlf); the rules are about content, not line endings.
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; } catch (e) { e.message = `${name}: ${e.message}`; throw e; }
};
const ci = read(path.join(repo, '.github/workflows/ci.yml'));
const job = (name) => {
  const start = ci.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const next = ci.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/);
  return next < 0 ? ci.slice(start) : ci.slice(start, start + 1 + next);
};
const GUARD = /GITHUB_ACTIONS.*true.*RUNNER_ENVIRONMENT.*github-hosted|RUNNER_ENVIRONMENT.*github-hosted.*GITHUB_ACTIONS.*true/;

/* ---------------- Linux ---------------- */
const linuxScript = path.join(crate, 'ci/public/smoke-linux-no-node.sh');
test('Linux: smoke-linux-no-node.sh exists', () => assert.ok(fs.existsSync(linuxScript)));
const linux = fs.existsSync(linuxScript) ? read(linuxScript) : '';
test('Linux: refuses to run outside a disposable GitHub-hosted runner, before touching anything', () => {
  const guard = linux.search(GUARD);
  assert.ok(guard >= 0, 'hosted-runner guard');
  // the commands themselves (the header comment may name them before the guard)
  for (const action of ['sudo mv "$hit"', 'sh "$APP/packaging/install.sh"', 'mkdir -p "$WORK"']) {
    const at = linux.indexOf(action);
    assert.ok(at > 0, `the script runs «${action}»`);
    assert.ok(guard < at, `guard comes before «${action}»`);
  }
});
test('Linux: quarantines every node/npm/npx/pi/corepack (all PATH hits) and the toolcache, then proves none is left', () => {
  assert.match(linux, /for tool in node npm npx pi corepack/);
  assert.match(linux, /which -a "\$tool"/);
  assert.match(linux, /RUNNER_TOOL_CACHE/);
  assert.match(linux, /sudo mv /);
  assert.match(linux, /if command -v node >\/dev\/null 2>&1; then .*still/);
  assert.match(linux, /if command -v pi >\/dev\/null 2>&1; then .*still/);
  assert.ok(linux.indexOf('which -a "$tool"') < linux.indexOf('sh "$APP/packaging/install.sh"'), 'quarantine happens before installing');
});
test('Linux: installs the shipped stage with install.sh and runs on the bundled runtime with the system node hidden (K3-09 M6c-2: the daemon proof is REMOVED)', () => {
  assert.match(linux, /sh "\$APP\/packaging\/install\.sh" "\$STAGE"/);
  assert.match(linux, /\[ -x "\$PREFIX\/runtime\/node" \]/, 'the bundled runtime is what install.sh leaves in place');
  // K3-09 M6c-2: «koda-daemon: running (pid …)» and its /proc/<pid>/exe proof are gone with the retired daemon tree; the
  // smoke must say so (not drop it silently) and must prove the island stays up instead.
  assert.match(linux, /island_alive\(\) \{ kill -0 "\$ISLAND_PID"/);
  assert.match(linux, /wait_for 45 island_alive/);
  assert.match(linux, /REMOVED — DEUDA-0\.3/);
  assert.match(linux, /\(t\) installed daemon status: REMOVED with the retired daemon tree/);
  // No installed legacy file may be executed any more: only comments may name the retired trees.
  const installed = linux.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(installed, /\$PREFIX\/(desktop-daemon|desktop-harness|desktop-pi)\//, 'the no-node smoke runs no installed legacy file');
  assert.doesNotMatch(installed, /koda-daemon: running/, 'and waits on no retired daemon line');
});
test('Linux: records every connect() of the launched tree with strace and refuses any non-loopback address', () => {
  assert.match(linux, /strace -f -qq (-s \d+ )?-e trace=connect(,execve)? -o "\$WORK\/connect\.trace"/);
  assert.match(linux, /sin_addr=inet_addr\("127\.|inet_pton\(AF_INET6, "::1"/);
  assert.match(linux, /pi\.dev/);
});
test('ci.yml installer-smoke-linux: installs strace, then runs the no-node smoke AFTER the existing smoke', () => {
  const j = job('installer-smoke-linux');
  assert.match(j, /strace/);
  const existing = j.indexOf('ci/public/smoke-linux.sh');
  const noNode = j.indexOf('ci/public/smoke-linux-no-node.sh');
  assert.ok(existing > 0 && noNode > existing, 'no-node smoke after the existing smoke');
  const step = j.slice(j.lastIndexOf('      - name:', noNode), j.indexOf('      - name:', noNode));
  assert.match(step, /if: \$\{\{ !cancelled\(\) \}\}/, 'runs even if a later part of the existing smoke failed');
  assert.match(step, /STAGE=\$\(find "\$RUNNER_TEMP\/koda-smoke\/stage\/koda" -mindepth 1 -maxdepth 1 -type d/, 'the stage the existing smoke built');
  assert.match(step, /--stage "\$STAGE" --work "\$RUNNER_TEMP\/koda-no-node"/);
  assert.match(j, /koda-no-node\/\*\.log/, 'its logs are uploaded');
});

test('Linux S3 window (RDD advisory 8 / K3-09 M6c-2 F3): every connect() is recorded inside a named window and the island must still be alive when it closes; an execve of Pi is no longer required because nothing spawns it', () => {
  assert.match(linux, /strace -f -qq -s 4096 -e trace=connect,execve -o "\$WORK\/connect\.trace"/);
  // F3: nothing spawns Pi's CLI at start-up any more (the app-owned daemon is gone), so requiring that execve could never
  // pass; the comment must say so instead of dropping the guarantee silently.
  assert.doesNotMatch(linux, /pi-coding-agent\/dist\/bundle\/cli\.js/, 'no dead expectation on Pi being exec-ed');
  assert.match(linux, /DEUDA-0\.3/, 'and the gap it leaves is named');
  assert.doesNotMatch(linux, /\nsleep 5 #/, 'no blind fixed sleep');
  assert.match(linux, /PI_CHECK_WINDOW=\d+/, 'a named, bounded observation window');
  assert.match(linux, /sleep "\$PI_CHECK_WINDOW"/, 'and the window is a real wait');
});
test('K3-09 M6c-2 F1/F4: the installed island is proven up by a stay-up window plus a panic check, never by a first poll', () => {
  // Linux no-node (s): the wait_for above it is only a first poll; the smoke must sleep and re-check, and fail on a panic.
  assert.match(linux, /sleep 5\nisland_alive \|\| failx "\(s\) start — the island exited inside the 5 s stay-up window/);
  assert.match(linux, /grep -qiE "thread 'main' panicked\|panicked at" "\$WORK\/island\.log" && failx/);
  const codeOnly = linux.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(codeOnly, /koda-daemon: running/, 'no wait on the retired ready line (comments may explain it)');
});
test('K3-09 M6c-2 F1: no ci/public script waits on, or positively asserts, the retired «koda-daemon: running» line', () => {
  // The line is printed by nothing since M6a (only apps/desktop-daemon/src/cli.cjs ever wrote it, and that CLI is not
  // installed), so any wait on it is a guaranteed timeout that starves the parts after it. Every remaining mention must be
  // a comment explaining the removal.
  const dir = path.join(crate, 'ci/public');
  const offenders = fs.readdirSync(dir).filter((f) => /\.(sh|py|ps1)$/.test(f)).filter((f) => {
    const text = read(path.join(dir, f));
    const body = f.endsWith('.py') ? text.replace(/"""[\s\S]*?"""/g, '') : text;
    return /koda-daemon: running/.test(body.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'));
  });
  assert.deepEqual(offenders, [], 'a ci/public script asserts the retired daemon ready line in code');
});
test('Linux: a failed part exits non-zero even though the EXIT trap runs cleanup (the trap never resets the status)', () => {
  const cleanup = linux.slice(linux.indexOf('cleanup() {'), linux.indexOf('trap cleanup EXIT INT TERM'));
  assert.match(cleanup, /trap - EXIT INT TERM/);
  assert.doesNotMatch(cleanup, /\bexit 0\b/, 'cleanup never forces a success status');
  assert.match(linux, /failx\(\) \{ printf 'FAIL %s\\n' "\$\*"; diag; exit 1; \}/);
});

/* ---------------- macOS ---------------- */
const macScript = path.join(crate, 'ci/public/smoke-macos-no-node.py');
test('macOS: smoke-macos-no-node.py exists', () => assert.ok(fs.existsSync(macScript)));
const mac = fs.existsSync(macScript) ? read(macScript) : '';
test('macOS: refuses outside a disposable GitHub-hosted runner before touching anything', () => {
  const guard = mac.search(/os\.environ\.get\("GITHUB_ACTIONS"\) != "true" or os\.environ\.get\("RUNNER_ENVIRONMENT"\) != "github-hosted"/);
  assert.ok(guard > 0);
  for (const action of ['["sudo", "mv"', '"/usr/bin/hdiutil", "attach"', 'd.mkdir(']) assert.ok(guard < mac.indexOf(action), `guard before «${action}»`);
});
test('macOS: quarantines node/npm/npx/pi/corepack (which -a), the toolcache and Homebrew//usr/local, then proves none is left', () => {
  assert.match(mac, /for tool in \("node", "npm", "npx", "pi", "corepack"\)/);
  assert.match(mac, /"\/usr\/bin\/which", "-a", tool/);
  assert.match(mac, /RUNNER_TOOL_CACHE/);
  assert.match(mac, /"\/opt\/homebrew\/bin\/node", "\/usr\/local\/bin\/node"/);
  assert.match(mac, /command -v node; command -v pi/);
  assert.ok(mac.indexOf('"/usr/bin/which", "-a", tool') < mac.indexOf('"/usr/bin/hdiutil", "attach"'), 'quarantine before install');
});
test('macOS: installs from the dmg and runs the installed binary with a Finder-minimal env; K3-09 M6c-2 REMOVED the daemon-status proof', () => {
  assert.match(mac, /"PATH": "\/usr\/bin:\/bin:\/usr\/sbin:\/sbin"/);
  assert.match(mac, /app \/ "Contents\/Resources\/runtime\/node"/, 'the bundled runtime inside the .app is what it starts from');
  assert.match(mac, /"the installed app ran for 20 s with no Node and no Pi on the machine /, 'the surviving proof: it runs with everything quarantined');
  assert.match(mac, /not \(app \/ "Contents\/Resources\/desktop-daemon\/src\/cli\.cjs"\)\.exists\(\)/, 'the retired daemon CLI is asserted ABSENT instead');
  assert.match(mac, /REMOVED — DEUDA-0\.3/);
  assert.match(mac, /pi-offline\.test\.cjs/, 'the docstring names where S3 is proven for macOS');
  // Code only (module docstring and # comments stripped): nothing may run the retired daemon CLI or wait on its line.
  const code = mac.replace(/"""[\s\S]*?"""/, '').split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /"\/bin\/ps"/, 'no daemon process inspection any more');
  assert.doesNotMatch(code, /koda-daemon: running/, 'and no wait on the retired ready line');
  assert.doesNotMatch(code, /"cli\.cjs", "status"\]/, 'and no installed daemon status call');
});
test('ci.yml installer-smoke-macos: runs the no-node smoke AFTER the existing installed smoke, on the same dmg', () => {
  const j = job('installer-smoke-macos');
  const existing = j.indexOf('ci/public/smoke-macos.py');
  const noNode = j.indexOf('ci/public/smoke-macos-no-node.py');
  assert.ok(existing > 0 && noNode > existing, 'after the existing smokes');
  const step = j.slice(j.lastIndexOf('      - name:', noNode), j.indexOf('      - name:', noNode));
  assert.match(step, /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(step, /python3 ci\/public\/smoke-macos-no-node\.py "\$dmg" "\$RUNNER_TEMP\/koda-no-node"/);
  assert.match(j, /koda-no-node\/\*\.log/, 'its log is uploaded');
});
test('smoke-macos.py (K3-09 M6c-2 F1): a missing bundled-runtime manifest must not take the app down; the retired diagnosis lines are gone, not silently dropped', () => {
  const smoke = read(path.join(crate, 'ci/public/smoke-macos.py'));
  assert.doesNotMatch(smoke, /pi_missing|Falta Pi: instalalo|smoke-disabled/, 'no 0.1 missing-Pi expectation from an installed Koda');
  // The island printed «island host: no_daemon (bundled_runtime_invalid)» and the reinstall sentence until M6a removed the
  // app-owned daemon; src/ prints neither now, so asserting them could never pass. Not one occurrence may remain.
  const codeOnly = smoke.replace(/"""[\s\S]*?"""/g, '').split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(codeOnly, /island host: no_daemon|está dañada/, 'the dead diagnosis lines are asserted nowhere in code');
  const at = smoke.indexOf('manifest = app / "Contents/Resources/runtime/koda-runtime.json"');
  assert.ok(at > 0, 'the case targets the installed Resources/runtime manifest');
  const block = smoke.slice(at);
  assert.match(block, /manifest\.rename\(moved\)/, 'the manifest is moved away');
  assert.match(block, /broken = launch\("broken-runtime"\)/);
  assert.match(block, /"KODA_DESKTOP_SOCKET=" in broken/, 'notices still work without the manifest');
  assert.match(block, /panicked at/, 'and the island must not panic');
  assert.match(block, /DEUDA-0\.3/, 'the removed diagnosis is named as a debt');
  assert.match(block, /finally:\n\s+moved\.rename\(manifest\)/, 'the manifest is put back');
  const j = job('installer-smoke-macos');
  assert.match(j, /- name: Broken bundled runtime fails closed with notices still available \(installed copy\)\n/);
  assert.doesNotMatch(j, /Missing-Pi advice/);
});

test('K3-09 M6c-2c: every smoke reads the 88-path RETIRED_ALL_FILES for absence, never the 86-path tree list', () => {
  // R1-001/R3-001/R4-001: smoke-macos.py asserted «88 entries» while reading RETIRED_LEGACY_FILES (86), so it failed before
  // launching the app on a correct package and never checked the 2 extra retired paths (agents-direct.cjs, ask-tool.cjs).
  const dir = path.join(crate, 'ci/public');
  const code = (f) => {
    const text = read(path.join(dir, f));
    const body = f.endsWith('.py') ? text.replace(/"""["\s\S]*?"""/g, '') : text;
    return body.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  };
  const files = fs.readdirSync(dir).filter((f) => /\.(sh|py|ps1)$/.test(f));
  const readers = files.filter((f) => /RETIRED_ALL_FILES|RETIRED_LEGACY_FILES/.test(code(f)));
  assert.ok(readers.length >= 3, `the smokes read the retired list (found ${readers.join(', ')})`);
  const legacy = readers.filter((f) => /RETIRED_LEGACY_FILES/.test(code(f)));
  assert.deepEqual(legacy, [], 'a smoke reads the 86-path list: the 2 extra retired files can never be seen');
  const counted = files.filter((f) => /(?:===? 88|-ne 88|Count -ne 88)/.test(code(f)));
  assert.ok(counted.length >= 2, `the 88-file counts are frozen (found ${counted.join(', ')})`);
});

/* ---------------- Windows ---------------- */
const winScript = path.join(crate, 'ci/public/smoke-windows-runtime.ps1');
const win = read(winScript);
test('Windows: the runtime smoke quarantines every node/npm/npx/pi/corepack (Get-Command -All) and the npm prefix, then proves none is left', () => {
  assert.match(win, /foreach \(\$tool in @\('node', 'npm', 'npx', 'pi', 'corepack'\)\)/);
  assert.match(win, /Get-Command \$tool -All -ErrorAction SilentlyContinue/);
  assert.match(win, /Rename-Item -LiteralPath \$hit/);
  assert.match(win, /npm/, 'the npm global prefix leaves PATH');
  assert.match(win, /if \(Get-Command node -ErrorAction SilentlyContinue\) \{ throw /);
  assert.match(win, /if \(Get-Command pi -ErrorAction SilentlyContinue\) \{ throw /);
  const guard = win.indexOf("$env:RUNNER_ENVIRONMENT -ne 'github-hosted'");
  assert.ok(guard > 0 && guard < win.indexOf('Rename-Item -LiteralPath $hit'), 'hosted-runner guard before any quarantine');
});
test('Windows: the installed island starts with no node anywhere and runs on its bundled runtime; the daemon-status proof is REMOVED (K3-09 M6c-2)', () => {
  assert.match(win, /PASS the installed island ran with no Node and no Pi on the machine/);
  assert.match(win, /desktop-daemon\/src\/cli\.cjs'\)\) \{ throw 'Installed app carries the retired daemon CLI'/, 'the retired daemon CLI is asserted ABSENT');
  assert.match(win, /REMOVED — DEUDA-0\.3/);
  assert.ok(win.indexOf("Join-Path $install 'desktop-daemon/src/cli.cjs'") < win.indexOf("Join-Path $install 'uninstall.exe'"), 'checked before uninstall');
  assert.match(win, /\$island\.Kill\(\$true\)/, 'the island tree is stopped before uninstalling');
  assert.match(win, /pi-offline\.test\.cjs/, 'names where S3 is proven for Windows');
  const code = win.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /& \$runtimeNode \(Join-Path \$install 'desktop-daemon/, 'no installed daemon CLI is run any more');
  assert.doesNotMatch(code, /koda-daemon: running/, 'and no retired daemon ready line is waited for');
});

/* ---------------- this check itself runs in CI (RDD advisory 7) ---------------- */
test('this check runs in CI on all 3 OS: run-node-checks.cjs (no file arguments) selects it, and the island-checks shards cover exactly that set', () => {
  const runner = read(path.join(repo, 'run-node-checks.cjs'));
  assert.match(runner, /\.filter\(\(f\) => f\.endsWith\('-check\.cjs'\) && f !== 'producer-check\.cjs'\)/, 'the default set is every *-check.cjs but producer-check');
  assert.ok(fs.readdirSync(path.join(crate, 'test-node')).includes('no-node-smoke-check.cjs'));
  const checks = job('island-checks');
  assert.match(checks, /os: \[ubuntu-latest, macos-26, windows-latest\]/);
  // The default set is split in N shards over the whole set (never a file list): the matrix lists 1..N and the runner is
  // invoked with `--shard <i>/<N>` and nothing else, so no check can fall outside every shard.
  const shards = checks.match(/^\s+shard: \[([0-9, ]+)\]\s*$/m);
  assert.ok(shards, 'island-checks has a shard matrix');
  const list = shards[1].split(',').map((s) => Number(s.trim()));
  const n = list.length;
  assert.deepEqual(list, Array.from({ length: n }, (_, i) => i + 1), 'shards are 1..N');
  const call = checks.match(/^\s+node run-node-checks\.cjs --shard \$\{\{ matrix\.shard \}\}\/([0-9]+)\s*$/m);
  assert.ok(call, 'island-checks runs the runner with only --shard <matrix.shard>/<N> (the whole default set, split)');
  assert.equal(Number(call[1]), n, 'the shard count in the invocation equals the matrix size');
  // The runner really partitions: every default file lands in exactly one of the N shards (`--list` prints the selection).
  const run = (args, env = {}) => require('node:child_process').execFileSync(process.execPath, [path.join(repo, 'run-node-checks.cjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  const all = run(['--list']).trim().split(/\r?\n/);
  // ONE snapshot, three invocations. The round-robin in the runner is positional over the list it selected, so the shards
  // must be computed over the same list: passing this snapshot explicitly is what makes the partition reproducible.
  // Reading the directory again in each invocation was racy and it showed during the whole-set run of 20-nov (K3-06): a
  // `*-check.cjs` that appears or disappears between two invocations (the runner itself selected 221 files while the
  // directory held 222 later in the same run) shifts every index after it, so two shards overlapped with a duplicate
  // entry and one check fell out of the union. Alone, in 0.3 s and with no concurrent writer, it never failed.
  const seen = [];
  for (let i = 1; i <= n; i++) seen.push(...run(['--shard', `${i}/${n}`, '--list', ...all]).trim().split(/\r?\n/));
  assert.deepEqual(seen.sort(), [...all].sort(), 'the N shards cover the default set exactly once');
  assert.ok(all.includes(path.join('test-node', 'no-node-smoke-check.cjs')), 'this check is in the default set');
  // macOS runners are about twice as slow as ubuntu on the browser checks (install-check 56 s vs the 120 s cap on
  // ubuntu; island-s31 156 s vs 420 s), so the wall-clock caps double there and only there (`--list --caps` prints them).
  const caps = (platform) => Object.fromEntries(run(['--list', '--caps'], { RUN_NODE_CHECKS_PLATFORM: platform }).trim().split(/\r?\n/).map((l) => l.split('\t')));
  const linux = caps('linux'), darwin = caps('darwin'), win = caps('win32');
  assert.equal(linux[path.join('test-node', 'install-check.cjs')], '120');
  assert.equal(linux[path.join('test-node', 'island-s31-check.cjs')], '420');
  assert.equal(darwin[path.join('test-node', 'install-check.cjs')], '240');
  assert.equal(darwin[path.join('test-node', 'island-s31-check.cjs')], '840');
  assert.deepEqual(win, linux, 'Windows keeps the ubuntu caps');
});

console.log(`no-node-smoke-check: ${passed} passed`);
