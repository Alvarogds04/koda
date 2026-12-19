'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fakeGs } = require('./fake-gs.cjs');
const { fakeReceiver } = require('./fake-receiver.cjs');
const { waitFor, tick } = require('./helpers.cjs');

const PREFIX = '0123456789abcdef'.repeat(4);
const BIN = path.resolve(__dirname, '../bin/koda-gs-source.cjs');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koda-gs-bin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function spawnBin(t, env) {
  const child = spawn(process.execPath, [BIN], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output.stdout += chunk; });
  child.stderr.on('data', chunk => { output.stderr += chunk; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  return { child, output, exited };
}

test('daemon: receives an island answer, posts it to GS /api/answer, exits 0 on SIGTERM', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const receiver = await fakeReceiver(t);
  const home = scratch(t);
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  const { child, output, exited } = spawnBin(t, { HOME: home, XDG_STATE_HOME: path.join(home, 'state'),
    KODA_GS_WEB_URL: gs.baseUrl, KODA_SOCKET_DIR: receiver.runtime, KODA_DESKTOP_SOCKET: receiver.endpoint });
  await waitFor(() => gs.hasEvents());
  const attentionPromise = receiver.next('attention');
  gs.machines([{ id: 'this', name: 'alvaro-ai', os: 'linux', host: true, status: 'connected', lastSeen: 1,
    sessions: [{ id: '6ccc4a5fe9c9a3d4', title: 'workspace', cwd, state: 'waiting', since: 2, error: null, restored: false }] }]);
  assert.equal((await attentionPromise).agent, 'gentle-shell');
  await waitFor(() => gs.hasSession('this/6ccc4a5fe9c9a3d4'));
  const questionPromise = receiver.next('question');
  gs.session('this', '6ccc4a5fe9c9a3d4', 'snapshot', { questions: [
    { type: 'extension_ui_request', id: 'in-1', method: 'input', title: 'Your name' },
  ] });
  const question = await questionPromise;
  assert.equal(question.text, 'Your name');
  const resolvedPromise = receiver.next('question_resolved');
  receiver.answer(question, { type: 'text', text: 'Ada' });
  assert.equal((await resolvedPromise).status, 'answered');
  await waitFor(() => gs.posts.length === 1);
  assert.deepEqual(gs.posts[0].body, { machine: 'this', session: '6ccc4a5fe9c9a3d4', id: 'in-1', value: 'Ada' });
  assert.equal(gs.posts[0].pathname, `/${PREFIX}/api/answer`);
  assert.equal(gs.posts[0].contentType, 'application/json');
  assert.equal(gs.posts[0].host, `127.0.0.1:${gs.port}`);
  const exitPromise = exited;
  child.kill('SIGTERM');
  assert.deepEqual(await exitPromise, { code: 0, signal: null });
  await tick(20);
  assert.match(output.stdout, /koda-gs-source: watching Gentle Shell web at 127\.0\.0\.1:\d+ \(prefix redacted, source=env\)/);
  assert.equal(output.stdout.includes(PREFIX) || output.stderr.includes(PREFIX), false);
  assert.doesNotMatch(output.stdout + output.stderr, /[0-9a-f]{64}/);
  assert.equal(gs.requests.filter(request => request.method === 'GET').length, gs.requests.length - 1);
  assert.equal(gs.requests.filter(request => request.method === 'POST').length, 1, 'only the island answer wrote to GS');
});

test('daemon: without an island endpoint it keeps reading GS, logs unavailability and exits cleanly', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const home = scratch(t);
  const runtime = path.join(home, 'runtime'); fs.mkdirSync(runtime);
  const cwd = path.join(home, 'workspace'); fs.mkdirSync(cwd);
  const { child, output, exited } = spawnBin(t, { HOME: home, XDG_STATE_HOME: path.join(home, 'state'),
    KODA_GS_WEB_URL: gs.baseUrl, KODA_SOCKET_DIR: runtime });
  await waitFor(() => gs.hasEvents());
  gs.machines([{ id: 'this', name: 'alvaro-ai', os: 'linux', host: true, status: 'connected', lastSeen: 1,
    sessions: [{ id: '6ccc4a5fe9c9a3d4', title: 'workspace', cwd, state: 'waiting', since: 2, error: null, restored: false }] }]);
  await waitFor(() => /island unavailable/.test(output.stdout));
  await waitFor(() => gs.hasSession('this/6ccc4a5fe9c9a3d4'));
  const exitPromise = exited;
  child.kill('SIGTERM');
  assert.deepEqual(await exitPromise, { code: 0, signal: null });
  assert.equal(gs.requests.every(request => request.method === 'GET'), true);
});

test('daemon: an invalid KODA_GS_WEB_URL exits 2 and never echoes the value', async t => {
  const home = scratch(t);
  const { output, exited } = spawnBin(t, { HOME: home, KODA_GS_WEB_URL: 'http://127.0.0.1:1/nothex' });
  const exit = await exited;
  assert.equal(exit.code, 2);
  assert.match(output.stdout, /configuration error: KODA_GS_WEB_URL must end with \/<prefix>/);
  assert.equal((output.stdout + output.stderr).includes('nothex'), false);
});
