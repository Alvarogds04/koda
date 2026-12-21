'use strict';
// AVISOS-03 T9 (S6, S8): Codex source. The installer entry reuses the existing Koda Codex hook installer
// (apps/desktop-harness/src/install-codex.cjs) and the installed hook runs the existing adapter
// (apps/desktop-harness/bin/koda-hook.cjs codex permission-request --timeout-sec 120). Every test keeps its HOME in a
// fresh 0700 directory under /run/user/<uid> (or the OS temp dir where that does not exist) and removes it in teardown:
// the real ~/.codex is never read or written.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fakeReceiver } = require('./fake-receiver.cjs');
const { runCodexSourceInstall, USAGE, TIMEOUT_SEC, HOOK_SCRIPT } = require('../src/codex-source.cjs');

const BIN = path.resolve(__dirname, '../bin/koda-codex-source.cjs');
const SCRIPTS = path.resolve(__dirname, '../../desktop-harness/bin/koda-hook.cjs');
const WAITING = 'Esperando tu respuesta en Koda';
const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}\n';
const DENY = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from the Koda island by the user."}}}\n';
const q = s => "'" + s.replace(/'/g, "'\\''") + "'";
const BASE = `${q(process.execPath)} ${q(SCRIPTS)} codex `;
// The notice-era Codex entry the spike found on disk (timeout 5, no --timeout-sec).
const legacyPerm = { type: 'command', command: `${q(process.execPath)} ${q('/old/lib/abito-hook.cjs')} codex permission-request`,
  timeout: 5, statusMessage: 'Koda island' };

function tempHome(t) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const runBase = uid === undefined ? null : `/run/user/${uid}`;
  const base = runBase && fs.existsSync(runBase) ? fs.realpathSync(runBase) : fs.realpathSync(os.tmpdir());
  const home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'koda-codex-')));
  fs.chmodSync(home, 0o700);
  const codex = path.join(home, '.codex');
  fs.mkdirSync(codex); fs.chmodSync(codex, 0o700);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function io(extra = {}) {
  const r = { out: '', err: '', prompts: [] };
  r.opts = { out: s => { r.out += s; }, err: s => { r.err += s; }, isTTY: () => true,
    uid: process.getuid?.(), prompt: async qn => { r.prompts.push(qn); return 'install'; },
    now: () => new Date('2026-01-02T03:04:05.678Z'), ...extra };
  return r;
}
const hooksOf = home => path.join(home, '.codex', 'hooks.json');
const kodaEntries = hooks => Object.values(hooks || {}).flat().flatMap(g => (g && Array.isArray(g.hooks) ? g.hooks : []))
  .filter(h => h && h.type === 'command' && typeof h.command === 'string' && h.command.startsWith(BASE));
function runProcess(command, args, { input, env, cwd } = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env: env || { PATH: process.env.PATH }, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', c => { stdout += c; });
    child.stderr.on('data', c => { stderr += c; });
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.on('error', () => {});
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}
// The Codex PermissionRequest payload observed in the avisos-hooks-spike (RESULT.md, exact keys), Bash tool.
function permissionPayload(cwd, command = 'touch proof') {
  return JSON.stringify({ cwd, hook_event_name: 'PermissionRequest', model: 'gpt-6.2-sol', permission_mode: 'default',
    session_id: 'sess-t9', tool_input: { command, description: 'run touch' }, tool_name: 'Bash',
    transcript_path: null, turn_id: 'turn-1' });
}
// The installed entry's `command` is a Codex shell string (no args array): run it the way Codex does, through a shell.
const runEntry = (entry, env, input) => runProcess('/bin/sh', ['-c', entry.command], { input, env });

test('installer: --user --apply writes the PermissionRequest entry with timeout 120, prints the /hooks trust guidance and how to undo', async t => {
  assert.equal(TIMEOUT_SEC, 120);
  assert.equal(HOOK_SCRIPT, SCRIPTS, 'reuses the existing Koda hook script, never a parallel one');
  const home = tempHome(t);
  const r = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], r.opts), 0, r.err);
  const target = hooksOf(home);
  assert.equal(r.err, '');
  assert.deepEqual(fs.readdirSync(path.join(home, '.codex')), ['hooks.json']);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.equal(r.out.includes('hooks.PermissionRequest: add'), true, r.out);
  assert.match(r.out, /^Rollback: rm -- /m, 'an applied install prints how to undo');
  assert.match(r.out, /run \/hooks and trust the Koda hooks again/, 'applied install prints the /hooks trust review guidance');
  assert.match(r.out, /trust the Koda hooks again/i);
  assert.deepEqual(r.prompts.map(qn => /Type exactly "install"/.test(qn)), [true]);
  const hooks = JSON.parse(fs.readFileSync(target, 'utf8')).hooks;
  const ours = kodaEntries(hooks);
  assert.equal(ours.length, 4, 'PermissionRequest, PreToolUse, PostToolUse, Stop');
  const perm = hooks.PermissionRequest.at(-1).hooks[0];
  assert.deepEqual(perm, { type: 'command', command: `${BASE}permission-request --timeout-sec 120`, timeout: 120, statusMessage: WAITING });
  assert.equal(perm.args, undefined, 'Codex entries are a shell command string, not an argv array');
  assert.equal(hooks.PermissionRequest[0].matcher, undefined);
  assert.equal(hooks.PreToolUse[0].matcher, 'request_user_input');
  for (const ev of ['PreToolUse', 'PostToolUse', 'Stop']) assert.ok(hooks[ev].at(-1).hooks[0].timeout <= 15, ev);
  assert.equal(fs.readFileSync(target, 'utf8').endsWith('\n'), true);
});

test('installer: idempotent (second --apply changes nothing, keeps the bytes and creates no backup or prompt)', async t => {
  const home = tempHome(t);
  const first = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], first.opts), 0, first.err);
  const target = hooksOf(home);
  const bytes = fs.readFileSync(target);
  const files = fs.readdirSync(path.join(home, '.codex')).sort();
  const second = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], second.opts), 0, second.err);
  assert.equal(second.err, '');
  assert.match(second.out, /Nothing to change\./);
  assert.deepEqual(second.prompts, [], 'nothing to apply, nothing to confirm');
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.deepEqual(fs.readdirSync(path.join(home, '.codex')).sort(), files);
});

test('installer: preserves user hooks and replaces an older Koda entry in place (5 -> 120, never duplicates)', async t => {
  const home = tempHome(t);
  const target = hooksOf(home);
  const moshi = cmd => ({ type: 'command', command: cmd });
  const startHook = { hooks: [moshi('moshi-hook start')] };
  const orig = { model: 'kept', hooks: {
    SessionStart: [startHook],
    PermissionRequest: [{ hooks: [moshi('moshi-hook perm'), legacyPerm, moshi('herdr-agent-state.sh permission')] }],
    Notification: [{ hooks: [moshi('/opt/notify')] }],
  } };
  fs.writeFileSync(target, JSON.stringify(orig, null, 2) + '\n', { mode: 0o640 });
  fs.chmodSync(target, 0o640);
  const beforeBytes = fs.readFileSync(target);
  const r = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], r.opts), 0, r.err);
  const after = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(after.model, 'kept');
  assert.deepEqual(after.hooks.SessionStart, orig.hooks.SessionStart, 'a foreign event stays untouched');
  assert.deepEqual(after.hooks.Notification, orig.hooks.Notification);
  assert.deepEqual(after.hooks.PermissionRequest, [{ hooks: [moshi('moshi-hook perm'),
    { type: 'command', command: `${BASE}permission-request --timeout-sec 120`, timeout: 120, statusMessage: WAITING },
    moshi('herdr-agent-state.sh permission')] }], 'the old Koda entry is replaced in place, never duplicated');
  assert.equal(kodaEntries(after.hooks).length, 4);
  assert.equal(fs.statSync(target).mode & 0o777, 0o640, 'the file mode is kept');
  assert.match(r.out, /run \/hooks and trust the Koda hooks again/);
  const backup = /^Backup: (.+)$/m.exec(r.out);
  assert.ok(backup, r.out);
  assert.deepEqual(fs.readFileSync(backup[1].trim()), beforeBytes, 'the backup holds the original bytes');
  assert.ok(r.out.includes(`Rollback: cp -p '${backup[1].trim()}' '${target}'`), r.out);
});

test('installer: --remove --apply undoes the install, keeps the user\'s hooks and prints the rollback', async t => {
  const home = tempHome(t);
  const target = hooksOf(home);
  const moshi = cmd => ({ type: 'command', command: cmd });
  const orig = { hooks: { SessionStart: [{ hooks: [moshi('moshi-hook start')] }],
    PermissionRequest: [{ hooks: [moshi('moshi-hook perm')] }] } };
  fs.writeFileSync(target, JSON.stringify(orig, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  const install = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], install.opts), 0, install.err);
  const remove = io({ env: { HOME: home }, homedir: () => home, prompt: async () => 'remove', now: () => new Date('2026-01-02T03:05:00.000Z') });
  assert.equal(await runCodexSourceInstall(['--user', '--remove', '--apply'], remove.opts), 0, remove.err);
  assert.match(remove.out, /Done\. Removed Koda hook entries/);
  assert.match(remove.out, /^Rollback: cp -p /m, 'an applied removal prints how to undo');
  const after = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.deepEqual(after.hooks.SessionStart, orig.hooks.SessionStart);
  assert.deepEqual(after.hooks.PermissionRequest, [{ hooks: [moshi('moshi-hook perm')] }]);
  assert.equal(after.hooks.PreToolUse, undefined, 'a removed event we created leaves no empty group');
  assert.equal(after.hooks.PostToolUse, undefined);
  assert.equal(after.hooks.Stop, undefined);
  assert.equal(kodaEntries(after.hooks).length, 0);
});

test('installer: preview is a dry run; --apply without a TTY refuses and writes nothing', async t => {
  const home = tempHome(t);
  const target = hooksOf(home);
  const dry = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user'], dry.opts), 0, dry.err);
  assert.match(dry.out, /dry run: nothing was written/);
  assert.match(dry.out, /"timeout":120/);
  assert.match(dry.out, /run \/hooks and trust the Koda hooks again/, 'preview prints the trust review guidance');
  assert.deepEqual(fs.readdirSync(path.join(home, '.codex')), []);
  const noTty = io({ env: { HOME: home }, homedir: () => home, isTTY: () => false });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], noTty.opts), 77);
  assert.match(noTty.err, /--apply needs an interactive terminal/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.codex')), []);
  assert.equal(fs.existsSync(target), false);
});

test('installer: the timeout is fixed at 120 (caller --timeout-sec and bad arguments are usage errors, exit 64)', async t => {
  const home = tempHome(t);
  const target = hooksOf(home);
  for (const argv of [[], ['--user', '--timeout-sec', '5'], ['--user', '--timeout-sec', '120'], ['--user', '--bogus']]) {
    const r = io({ env: { HOME: home }, homedir: () => home });
    assert.equal(await runCodexSourceInstall(argv, r.opts), 64, JSON.stringify(argv));
    assert.equal(r.err, USAGE);
    assert.equal(r.out, '');
  }
  assert.equal(fs.existsSync(target), false);
  const bin = await runProcess(process.execPath, [BIN, 'install', '--user'], { env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(bin.code, 0, bin.stderr);
  assert.match(bin.stdout, /"timeout":120/);
  assert.match(bin.stdout, /run \/hooks and trust the Koda hooks again/);
  assert.match(bin.stdout, /dry run: nothing was written/);
  assert.equal(fs.existsSync(target), false, 'the CLI dry run writes nothing');
  const bad = await runProcess(process.execPath, [BIN, 'install', '--user', '--timeout-sec', '30'], { env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(bad.code, 64);
  assert.equal(bad.stderr, USAGE);
  const noDir = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(home), 'koda-codex-nodir-')));
  fs.chmodSync(noDir, 0o700);
  t.after(() => fs.rmSync(noDir, { recursive: true, force: true }));
  const refused = io({ env: { HOME: noDir }, homedir: () => noDir });
  assert.equal(await runCodexSourceInstall(['--user'], refused.opts), 65, 'the .codex directory is never created');
});

test('hook e2e: the installed entry asks the isolated island over QP/1 and returns the exact allow/deny decision, never updatedInput', async t => {
  const home = tempHome(t);
  const installer = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], installer.opts), 0, installer.err);
  const entry = JSON.parse(fs.readFileSync(hooksOf(home), 'utf8')).hooks.PermissionRequest.at(-1).hooks[0];
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  for (const [value, expected] of [['allow', ALLOW], ['deny', DENY]]) {
    const rcv = await fakeReceiver(t);
    const asked = rcv.next('question');
    const done = runEntry(entry, { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: rcv.runtime, KODA_DESKTOP_SOCKET: rcv.endpoint },
      permissionPayload(cwd));
    const qn = await asked;
    assert.equal(qn.type, 'question');
    assert.equal(qn.kind, 'question');
    assert.equal(qn.agent, 'codex');
    assert.equal(qn.projectName, 'workspace');
    assert.match(qn.text, /^Codex pide permiso para Bash: touch proof$/);
    assert.deepEqual(qn.options.map(o => o.value), ['allow', 'deny']);
    assert.equal(qn.allowFreeText, false);
    assert.equal(qn.expiresAt - qn.at, 115000, 'Codex waits up to 115 s (the 120 s entry budget less the 5 s margin)');
    assert.equal(rcv.frames[0].type, 'hello');
    rcv.answer(qn, { type: 'option', value });
    const r = await done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, expected, value);
    assert.equal(/updatedInput|updatedPermissions/.test(r.stdout), false, 'T9 never emits updatedInput/updatedPermissions');
  }
});

test('hook e2e: a question closed elsewhere or no island at all leaves the terminal in charge (empty output, exit 0)', async t => {
  const home = tempHome(t);
  const installer = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runCodexSourceInstall(['--user', '--apply'], installer.opts), 0, installer.err);
  const entry = JSON.parse(fs.readFileSync(hooksOf(home), 'utf8')).hooks.PermissionRequest.at(-1).hooks[0];
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  const rcv = await fakeReceiver(t);
  const asked = rcv.next('question');
  const closed = runEntry(entry, { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: rcv.runtime, KODA_DESKTOP_SOCKET: rcv.endpoint },
    permissionPayload(cwd));
  rcv.closed(await asked, 'cancelled', 'human');
  const r = await closed;
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
  const offline = await runEntry(entry, { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: '/nonexistent-koda-t9' },
    permissionPayload(cwd));
  assert.equal(offline.code, 0);
  assert.equal(offline.stdout, '');
  assert.equal(offline.stderr, '');
});
