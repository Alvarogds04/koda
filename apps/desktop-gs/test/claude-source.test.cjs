'use strict';
// AVISOS-03 T8 (S5, S8): Claude Code source. The installer entry reuses the existing Koda hook installer
// (apps/desktop-harness/src/install-claude.cjs) and the installed hook runs the existing adapter
// (apps/desktop-harness/bin/koda-hook.cjs claude permission-request). Every test keeps its HOME in a fresh 0700
// directory under /run/user/<uid> (or the OS temp dir where that does not exist) and removes it in teardown:
// the real ~/.claude is never read or written.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fakeReceiver } = require('./fake-receiver.cjs');
const { runClaudeSourceInstall, USAGE, TIMEOUT_SEC, HOOK_SCRIPT } = require('../src/claude-code.cjs');

const BIN = path.resolve(__dirname, '../bin/koda-claude-source.cjs');
const SCRIPTS = path.resolve(__dirname, '../../desktop-harness/bin/koda-hook.cjs');
const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}\n';
const DENY = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from the Koda island by the user."}}}\n';

function tempHome(t) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const runBase = uid === undefined ? null : `/run/user/${uid}`;
  const base = runBase && fs.existsSync(runBase) ? fs.realpathSync(runBase) : fs.realpathSync(os.tmpdir());
  const home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'koda-claude-')));
  fs.chmodSync(home, 0o700);
  const claude = path.join(home, '.claude');
  fs.mkdirSync(claude); fs.chmodSync(claude, 0o700);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function io(extra = {}) {
  const r = { out: '', err: '', prompts: [] };
  r.opts = { out: s => { r.out += s; }, err: s => { r.err += s; }, isTTY: () => true,
    uid: process.getuid?.(), prompt: async q => { r.prompts.push(q); return 'install'; },
    now: () => new Date('2026-01-02T03:04:05.678Z'), ...extra };
  return r;
}
const settingsOf = home => path.join(home, '.claude', 'settings.json');
const kodaEntries = hooks => {
  const groups = hooks && Array.isArray(hooks.PermissionRequest) ? hooks.PermissionRequest : [];
  return groups.flatMap(group => (Array.isArray(group.hooks) ? group.hooks : []))
    .filter(h => h && h.type === 'command' && Array.isArray(h.args) && h.args.includes('claude'));
};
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
// The PermissionRequest payload observed in the avisos-hooks-spike (RESULT.md, exact keys), Bash tool.
function permissionPayload(cwd, command = 'touch proof') {
  return JSON.stringify({ cwd, effort: 'medium', hook_event_name: 'PermissionRequest', permission_mode: 'default',
    permission_suggestions: [{ type: 'addDirectories', directories: [cwd], destination: 'session' }],
    prompt_id: 'p1', session_id: 'sess-t8', tool_input: { command, description: 'run touch' },
    tool_name: 'Bash', transcript_path: path.join(cwd, 'transcript.jsonl') });
}

test('installer: --user --apply writes the PermissionRequest entry with timeout 600 into ~/.claude/settings.json (mode 0600) and prints how to undo', async t => {
  assert.equal(TIMEOUT_SEC, 600);
  assert.equal(HOOK_SCRIPT, SCRIPTS, 'reuses the existing Koda hook script, never a parallel one');
  const home = tempHome(t);
  const r = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], r.opts), 0, r.err);
  const target = settingsOf(home);
  assert.equal(r.err, '');
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), ['settings.json']);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.equal(r.out.includes('hooks.PermissionRequest: add'), true, r.out);
  assert.match(r.out, /^Rollback: rm -- /m, 'an applied install prints how to undo');
  assert.deepEqual(r.prompts.map(q => /Type exactly "install"/.test(q)), [true]);
  const settings = JSON.parse(fs.readFileSync(target, 'utf8'));
  const ours = kodaEntries(settings.hooks);
  assert.equal(ours.length, 1);
  const entry = ours[0];
  assert.equal(entry.command, process.execPath);
  assert.deepEqual(entry.args, [SCRIPTS, 'claude', 'permission-request', '--timeout-sec', '600']);
  assert.equal(entry.timeout, 600);
  assert.equal(entry.matcher, undefined);
  assert.equal(fs.readFileSync(target, 'utf8').endsWith('\n'), true);
});

test('installer: idempotent (second --apply changes nothing, keeps the bytes and creates no backup or prompt)', async t => {
  const home = tempHome(t);
  const first = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], first.opts), 0, first.err);
  const target = settingsOf(home);
  const bytes = fs.readFileSync(target);
  const files = fs.readdirSync(path.join(home, '.claude')).sort();
  const second = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], second.opts), 0, second.err);
  assert.equal(second.err, '');
  assert.match(second.out, /Nothing to change\./);
  assert.deepEqual(second.prompts, [], 'nothing to apply, nothing to confirm');
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')).sort(), files);
});

test('installer: preserves existing user hooks and replaces an older Koda entry in place (35 -> 600, never duplicates)', async t => {
  const home = tempHome(t);
  const target = settingsOf(home);
  const userHook = { type: 'command', command: '/usr/bin/herdr-hook', args: ['x'] };
  const otherTool = { matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/other-tool', timeout: 5 }] };
  const legacyKoda = { hooks: [{ type: 'command', command: '/usr/bin/node',
    args: ['/old/lib/abito-hook.cjs', 'claude', 'permission-request', '--timeout-sec', '35'], timeout: 35 }] };
  const orig = { theme: 'dark', hooks: {
    SessionStart: [{ hooks: [userHook] }],
    PermissionRequest: [otherTool, legacyKoda],
    Notification: [{ hooks: [{ type: 'command', command: '/opt/notify' }] }],
  } };
  fs.writeFileSync(target, JSON.stringify(orig, null, 2) + '\n', { mode: 0o640 });
  fs.chmodSync(target, 0o640);
  const beforeBytes = fs.readFileSync(target);
  const r = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], r.opts), 0, r.err);
  const after = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.deepEqual(after.hooks.Notification, orig.hooks.Notification, 'a foreign event stays untouched');
  assert.equal(after.hooks.SessionStart[0].hooks[0].command, '/usr/bin/herdr-hook', 'the human hook stays first');
  assert.equal(after.hooks.SessionStart.length, 2);
  assert.deepEqual(after.hooks.PermissionRequest[0], otherTool, 'another tool\'s PermissionRequest hook stays');
  assert.equal(after.hooks.PermissionRequest.length, 2, 'the old Koda entry is replaced, not duplicated');
  const ours = kodaEntries(after.hooks);
  assert.equal(ours.length, 1);
  assert.equal(ours[0].timeout, 600);
  assert.deepEqual(ours[0].args, [SCRIPTS, 'claude', 'permission-request', '--timeout-sec', '600']);
  assert.equal(fs.statSync(target).mode & 0o777, 0o640, 'the file mode is kept');
  const backup = /^Backup: (.+)$/m.exec(r.out);
  assert.ok(backup, r.out);
  assert.deepEqual(fs.readFileSync(backup[1].trim()), beforeBytes, 'the backup holds the original bytes');
  assert.ok(r.out.includes(`Rollback: cp -p '${backup[1].trim()}' '${target}'`), r.out);
});

test('installer: --remove --apply undoes the install, keeps the user\'s hooks and prints the rollback', async t => {
  const home = tempHome(t);
  const target = settingsOf(home);
  const userHook = { type: 'command', command: '/usr/bin/herdr-hook', args: ['x'] };
  const otherTool = { matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/other-tool', timeout: 5 }] };
  const orig = { theme: 'dark', hooks: { SessionStart: [{ hooks: [userHook] }], PermissionRequest: [otherTool],
    Notification: [{ hooks: [{ type: 'command', command: '/opt/notify' }] }] } };
  fs.writeFileSync(target, JSON.stringify(orig, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  const install = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], install.opts), 0, install.err);
  const remove = io({ env: { HOME: home }, homedir: () => home, prompt: async () => 'remove', now: () => new Date('2026-01-02T03:05:00.000Z') });
  assert.equal(await runClaudeSourceInstall(['--user', '--remove', '--apply'], remove.opts), 0, remove.err);
  assert.match(remove.out, /Done\. Removed Koda hook entries/);
  assert.match(remove.out, /^Rollback: cp -p /m, 'an applied removal prints how to undo');
  const after = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.equal(kodaEntries(after.hooks).length, 0);
  assert.deepEqual(after.hooks.Notification, orig.hooks.Notification);
  assert.equal(after.hooks.SessionStart.length, 1);
  assert.equal(after.hooks.SessionStart[0].hooks[0].command, '/usr/bin/herdr-hook');
  assert.deepEqual(after.hooks.PermissionRequest, [otherTool]);
});

test('installer: preview is a dry run; --apply without a TTY refuses and writes nothing', async t => {
  const home = tempHome(t);
  const target = settingsOf(home);
  const dry = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user'], dry.opts), 0, dry.err);
  assert.match(dry.out, /dry run: nothing was written/);
  assert.match(dry.out, /"timeout": 600/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), []);
  const noTty = io({ env: { HOME: home }, homedir: () => home, isTTY: () => false });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], noTty.opts), 77);
  assert.match(noTty.err, /--apply needs an interactive terminal/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), []);
  assert.equal(fs.existsSync(target), false);
});

test('installer: the timeout is fixed at 600 (caller --timeout-sec and bad arguments are usage errors, exit 64)', async t => {
  const home = tempHome(t);
  const target = settingsOf(home);
  for (const argv of [[], ['--user', '--timeout-sec', '35'], ['--user', '--timeout-sec', '600'], ['--user', '--bogus']]) {
    const r = io({ env: { HOME: home }, homedir: () => home });
    assert.equal(await runClaudeSourceInstall(argv, r.opts), 64, JSON.stringify(argv));
    assert.equal(r.err, USAGE);
    assert.equal(r.out, '');
  }
  assert.equal(fs.existsSync(target), false);
  const bin = await runProcess(process.execPath, [BIN, 'install', '--user'], { env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(bin.code, 0, bin.stderr);
  assert.match(bin.stdout, /"timeout": 600/);
  assert.match(bin.stdout, /dry run: nothing was written/);
  assert.equal(fs.existsSync(target), false, 'the CLI dry run writes nothing');
  const bad = await runProcess(process.execPath, [BIN, 'install', '--user', '--timeout-sec', '30'], { env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(bad.code, 64);
  assert.equal(bad.stderr, USAGE);
});

test('hook e2e: the installed entry asks the isolated island over QP/1 and returns the exact allow/deny decision, never updatedInput', async t => {
  const home = tempHome(t);
  const installer = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], installer.opts), 0, installer.err);
  const settings = JSON.parse(fs.readFileSync(settingsOf(home), 'utf8'));
  const entry = kodaEntries(settings.hooks)[0];
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  for (const [value, expected] of [['allow', ALLOW], ['deny', DENY]]) {
    const rcv = await fakeReceiver(t);
    const asked = rcv.next('question');
    const done = runProcess(entry.command, entry.args, { input: permissionPayload(cwd),
      env: { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: rcv.runtime, KODA_DESKTOP_SOCKET: rcv.endpoint } });
    const q = await asked;
    assert.equal(q.type, 'question');
    assert.equal(q.kind, 'question');
    assert.equal(q.agent, 'claude-code');
    assert.equal(q.projectName, 'workspace');
    assert.match(q.text, /^Claude Code pide permiso para Bash: touch proof$/);
    assert.deepEqual(q.options.map(o => o.value), ['allow', 'deny']);
    assert.equal(q.allowFreeText, false);
    assert.equal(q.expiresAt - q.at, 60000, 'the existing Claude adapter caps the island card at 60 s under the 600 s hook budget');
    assert.equal(rcv.frames[0].type, 'hello');
    assert.equal(rcv.frames.filter(f => f.type === 'question').length, 1);
    rcv.answer(q, { type: 'option', value });
    const r = await done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, expected, value);
    assert.equal(/updatedInput|updatedPermissions/.test(r.stdout), false, 'T8 never emits updatedInput/updatedPermissions');
  }
});

test('hook e2e: a question closed elsewhere or no island at all leaves the terminal in charge (empty stdout, exit 0)', async t => {
  const home = tempHome(t);
  const installer = io({ env: { HOME: home }, homedir: () => home });
  assert.equal(await runClaudeSourceInstall(['--user', '--apply'], installer.opts), 0, installer.err);
  const entry = kodaEntries(JSON.parse(fs.readFileSync(settingsOf(home), 'utf8')).hooks)[0];
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  const rcv = await fakeReceiver(t);
  const asked = rcv.next('question');
  const closed = runProcess(entry.command, entry.args, { input: permissionPayload(cwd),
    env: { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: rcv.runtime, KODA_DESKTOP_SOCKET: rcv.endpoint } });
  rcv.closed(await asked, 'cancelled', 'human');
  const r = await closed;
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'Koda island: no answer (human_cancelled). Answer in the terminal.\n');
  const offline = await runProcess(entry.command, entry.args, { input: permissionPayload(cwd),
    env: { PATH: process.env.PATH, HOME: home, KODA_SOCKET_DIR: '/nonexistent-koda-t8' } });
  assert.equal(offline.code, 0);
  assert.equal(offline.stdout, '');
  assert.equal(offline.stderr, 'Koda island unavailable. Answer in the terminal.\n');
});
