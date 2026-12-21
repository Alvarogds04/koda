'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { GsAnswerer, buildRequest, POST_TIMEOUT_MS } = require('../src/answer.cjs');
const { GsProducer } = require('../src/producer.cjs');
const { resolveWebConfig, refreshWeb } = require('../src/config.cjs');
const { fakeGs } = require('./fake-gs.cjs');
const { fakeReceiver } = require('./fake-receiver.cjs');
const { fakeClock, waitFor, tick } = require('./helpers.cjs');

const PREFIX = '0123456789abcdef'.repeat(4);
const MACHINE_ID = 'this', SESSION = '6ccc4a5fe9c9a3d4';
const Q1 = 'f8a1f976-7e9d-45e2-bbd0-7203027277c6';
const ANSWER = '/api/answer', APPROVE = '/api/approve';
const webOf = gs => resolveWebConfig({ KODA_GS_WEB_URL: gs.baseUrl });

const payload = (over = {}) => ({ machine: MACHINE_ID, session: SESSION, id: Q1, kind: 'select', method: 'select',
  title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'], answer: { type: 'option', value: 'Beta', index: 1 }, ...over });
const dialogOf = (id, method, extra = {}) => ({ type: 'extension_ui_request', id, method, title: 'T', ...extra });
const selectDialog = () => dialogOf(Q1, 'select', { title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] });

test('mapping: exact GS request bodies from RESULT.md §4 (select, confirm allow/deny, permission select, input, editor, cancel)', () => {
  const base = { machine: MACHINE_ID, session: 's1', id: 'q1' };
  const option = (value, extra = {}) => ({ type: 'option', value, ...extra });
  assert.deepEqual(buildRequest({ ...base, method: 'select', options: ['Alpha', 'Beta'], answer: option('Beta') }),
    { pathname: ANSWER, body: { ...base, value: 'Beta' } });
  assert.deepEqual(buildRequest({ ...base, method: 'confirm', options: [], answer: option('allow', { confirmed: true }) }),
    { pathname: APPROVE, body: { ...base, confirmed: true } });
  assert.deepEqual(buildRequest({ ...base, method: 'confirm', options: [], answer: option('deny', { confirmed: false }) }),
    { pathname: APPROVE, body: { ...base, confirmed: false } });
  // GS /api/approve only accepts confirm questions (RESULT.md §4): a permission select goes to /api/answer.
  assert.deepEqual(buildRequest({ ...base, method: 'select', kind: 'permission', options: ['Allow once', 'Deny'], answer: option('Deny') }),
    { pathname: ANSWER, body: { ...base, value: 'Deny' } });
  assert.deepEqual(buildRequest({ ...base, method: 'input', options: [], answer: { type: 'text', text: 'hello world' } }),
    { pathname: ANSWER, body: { ...base, value: 'hello world' } });
  assert.deepEqual(buildRequest({ ...base, method: 'editor', options: [], answer: { type: 'text', text: 'edited\ntext' } }),
    { pathname: ANSWER, body: { ...base, value: 'edited\ntext' } });
  assert.deepEqual(buildRequest({ ...base, cancelled: true }), { pathname: ANSWER, body: { ...base, cancelled: true } });
  assert.equal(buildRequest({ ...base, method: 'select', options: ['Alpha'], answer: option('Nope') }), null);
});

test('success: only HTTP 200 {"ok":true} applies; loopback Host, application/json, prefixed path, no forged identity header', async t => {
  const cases = [
    [payload(), ANSWER, { machine: MACHINE_ID, session: SESSION, id: Q1, value: 'Beta' }],
    [payload({ id: 'c1', method: 'confirm', kind: 'confirm', options: [], answer: { type: 'option', value: 'deny', confirmed: false } }),
      APPROVE, { machine: MACHINE_ID, session: SESSION, id: 'c1', confirmed: false }],
    [payload({ id: 'in-1', method: 'input', kind: 'input', options: [], answer: { type: 'text', text: 'Ada' } }),
      ANSWER, { machine: MACHINE_ID, session: SESSION, id: 'in-1', value: 'Ada' }],
  ];
  for (const [casePayload, pathname, body] of cases) {
    const gs = await fakeGs(t, { prefix: PREFIX });
    const fake = fakeClock(), logs = [];
    const outcome = await new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(casePayload);
    assert.deepEqual(outcome, { status: 'applied' });
    assert.equal(gs.posts.length, 1);
    assert.equal(gs.posts[0].pathname, `/${PREFIX}${pathname}`);
    assert.deepEqual(gs.posts[0].body, body);
    assert.equal(gs.posts[0].host, `127.0.0.1:${gs.port}`);
    assert.match(gs.posts[0].contentType, /^application\/json/);
    assert.equal(Object.keys(gs.posts[0].headers).includes('tailscale-user-login'), false);
    assert.equal(Object.keys(gs.posts[0].headers).includes('origin'), false);
    assert.deepEqual(logs, []);
  }
});

test('refusal: HTTP 200 {"error":...} is a refusal, never retried, logged redacted (no prefix, no option text)', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.script(ANSWER, [{ status: 200, body: { error: 'that question was already answered, or it expired' }, apply: false }]);
  const fake = fakeClock(), logs = [];
  const outcome = await new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(payload());
  assert.deepEqual(outcome, { status: 'refused' });
  assert.equal(gs.posts.length, 1);
  assert.match(logs[0], /refused by Gentle Shell/);
  assert.match(logs[0], /already answered, or it expired/);
  assert.equal(logs.join('\n').includes(PREFIX), false);
  assert.equal(logs.join('\n').includes('Beta'), false);
  await tick(30);
  assert.equal(gs.posts.length, 1, 'a refusal is never retried');
  assert.deepEqual(fake.pending(), []);
});

test('502 then applied: snapshot re-read shows the dialog gone -> treated as answered, never retried', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs.script(ANSWER, [{ status: 502, body: { error: 'the machine did not answer' }, apply: true }]);
  const fake = fakeClock(), logs = [];
  const outcome = await new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(payload());
  assert.deepEqual(outcome, { status: 'answered' });
  assert.equal(gs.posts.length, 1);
  assert.equal(gs.sessionRequests().length, 1, 'the snapshot was re-read before deciding');
  assert.match(logs[0], /treated as answered/);
  assert.deepEqual(fake.pending(), []);
});

test('502 then still pending: snapshot kept the dialog -> retry with the same body after 1000 ms via the injected clock', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs.script(ANSWER, [{ status: 502, body: { error: 'the machine did not answer' }, apply: false },
    { status: 200, body: { ok: true }, apply: true }]);
  const fake = fakeClock(), logs = [];
  const done = new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(payload());
  await waitFor(() => fake.pendingMs().includes(1000));
  assert.equal(gs.posts.length, 1, 'no retry before the backoff fires');
  assert.equal(fake.fire(1000), true);
  assert.deepEqual(await done, { status: 'applied' });
  assert.equal(gs.posts.length, 2);
  assert.deepEqual(gs.posts[0].body, gs.posts[1].body);
  assert.equal(gs.sessionRequests().length, 1);
  assert.deepEqual(logs, []);
});

test('outcome unknown: after two retries (1000 then 2000 ms) still pending -> stops, redacted log, no fourth POST', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs.script(ANSWER, [1, 2, 3].map(() => ({ status: 502, body: { error: 'the machine did not answer' }, apply: false })));
  const fake = fakeClock(), logs = [];
  const done = new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(payload());
  for (const delay of [1000, 2000]) {
    await waitFor(() => fake.pendingMs().includes(delay));
    assert.equal(fake.fire(delay), true);
  }
  assert.deepEqual(await done, { status: 'unknown' });
  assert.equal(gs.posts.length, 3, 'one initial POST plus at most two retries');
  assert.equal(gs.sessionRequests().length, 3, 'the snapshot is re-read after every unknown outcome');
  assert.match(logs[0], /outcome unknown/);
  assert.equal(logs.join('\n').includes(PREFIX), false);
  assert.deepEqual(fake.pending(), []);
  await tick(30);
  assert.equal(gs.posts.length, 3);
});

test('timeout: no HTTP response -> outcome unknown, snapshot re-read, dialog gone -> answered, held request aborted', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs.script(ANSWER, [{ hold: true, apply: true }]);
  const fake = fakeClock(), logs = [];
  const done = new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) }).handle(payload());
  await waitFor(() => gs.heldCount() === 1 && fake.pendingMs().includes(POST_TIMEOUT_MS));
  fake.fire(POST_TIMEOUT_MS);
  assert.deepEqual(await done, { status: 'answered' });
  assert.equal(gs.posts.length, 1);
  assert.equal(gs.posts[0].aborted, true);
  assert.equal(gs.sessionRequests().length, 1);
  assert.match(logs[0], /treated as answered/);
});

test('serialization: one answer in flight per session, a repeated question id is never posted twice', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  gs.script(ANSWER, [{ hold: true, apply: true }, { status: 200, body: { ok: true }, apply: true }]);
  const fake = fakeClock(), logs = [];
  const answerer = new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) });
  const first = answerer.handle(payload({ id: 'q-a' }));
  const duplicate = answerer.handle(payload({ id: 'q-a' }));
  const second = answerer.handle(payload({ id: 'q-b', answer: { type: 'option', value: 'Alpha', index: 0 } }));
  assert.deepEqual(await duplicate, { status: 'duplicate' });
  await waitFor(() => gs.heldCount() === 1);
  await tick(40);
  assert.equal(gs.posts.length, 1, 'the second question of the same session waits for the first');
  assert.equal(gs.posts[0].body.id, 'q-a');
  assert.equal(gs.releaseHeld(), true);
  assert.deepEqual(await first, { status: 'applied' });
  assert.deepEqual(await second, { status: 'applied' });
  assert.deepEqual(gs.posts.map(post => post.body.id), ['q-a', 'q-b']);
});

test('duplicate suppression survives more than 512 distinct question ids: the first id is never posted twice', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const answerer = new GsAnswerer({ web: webOf(gs), clock: fakeClock().clock });
  const answer = { type: 'option', value: 'Alpha', index: 0 };
  for (let index = 0; index < 600; index++) {
    assert.deepEqual(await answerer.handle(payload({ id: `q-${index}`, answer })), { status: 'applied' });
  }
  assert.equal(gs.posts.length, 600);
  assert.deepEqual(await answerer.handle(payload({ id: 'q-0', answer })), { status: 'duplicate' });
  await tick(30);
  assert.equal(gs.posts.length, 600, 'a repeated question id is never posted twice');
});

test('deadline: an answer handed over after the dialog timeout is not posted at all', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const clock = { now: () => 5000, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) };
  const logs = [];
  const outcome = await new GsAnswerer({ web: webOf(gs), clock, log: line => logs.push(line) })
    .handle(payload(), { deadline: 4000 });
  assert.deepEqual(outcome, { status: 'expired' });
  assert.equal(gs.posts.length, 0);
  assert.match(logs[0], /after the dialog expired/);
});

test('deadline: an answer that expires while the refresh is awaited is never posted', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), web = webOf(gs);
  let now = 1000;
  const clock = { now: () => now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) };
  const refresh = async () => { await tick(20); now = 9000; return web; };
  const outcome = await new GsAnswerer({ web, clock, refresh }).handle(payload(), { deadline: 5000 });
  assert.deepEqual(outcome, { status: 'expired' });
  assert.equal(gs.requests.length, 0, 'no POST or GET after the dialog expired during the refresh');
});

test('indeterminate POST + failed probe: recovery snapshot GET before any new POST, retry limit holds', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), fake = fakeClock(), web = webOf(gs);
  gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs.script(ANSWER, [1, 2, 3].map(() => ({ status: 502, apply: false })));
  let probes = 0;
  const done = new GsAnswerer({ web, clock: fake.clock, refresh: () => (++probes === 2 ? null : web) }).handle(payload());
  // Match the specific backoff timer: the POST/GET timeout timers are also pending while a request is in flight.
  await waitFor(() => fake.pendingMs().includes(1000));
  assert.equal(fake.fire(1000), true);
  await waitFor(() => gs.sessionRequests().length === 1 && fake.pendingMs().includes(1000));
  assert.equal(gs.posts.length, 1, 'recovery GET before any new POST');
  for (const delay of [1000, 2000]) {
    await waitFor(() => fake.pendingMs().includes(delay));
    assert.equal(fake.fire(delay), true);
  }
  assert.deepEqual(await done, { status: 'unknown' });
  assert.equal(gs.posts.length, 3); assert.equal(gs.sessionRequests().length, 3);
});

async function imposterOn(t, port) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.writeHead(404); res.end(); });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  return seen;
}

test('refresh before every request: an imposter never gets the prefix, GET or retry POST; a restarted GS gets nothing', async t => {
  const gs1 = await fakeGs(t, { prefix: PREFIX }), fake = fakeClock(), logs = [];
  const web = webOf(gs1); let calls = 0, back = false, target = gs1;
  const refresh = () => { calls += 1; if (calls > 1 && !back) return null; Object.assign(web, webOf(target)); return web; };
  gs1.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  gs1.script(ANSWER, [{ status: 502, body: { error: 'the machine did not answer' }, apply: false }]);
  const done = new GsAnswerer({ web, clock: fake.clock, log: line => logs.push(line), refresh }).handle(payload());
  await waitFor(() => gs1.posts.length === 1);
  await gs1.stop(); const seen = await imposterOn(t, gs1.port);
  await waitFor(() => fake.pendingMs().includes(1000));
  fake.fire(1000); await waitFor(() => fake.pendingMs().includes(2000));
  assert.equal(gs1.sessionRequests().length, 0, 'no recovery GET while the probe fails');
  const gs2 = await fakeGs(t, { prefix: PREFIX }); target = gs2; back = true;
  fake.fire(2000);
  assert.deepEqual(await done, { status: 'refused' });
  assert.equal(gs1.posts.length, 1, 'the retry POST never went to the old port');
  assert.equal(gs2.requests.length, 0, 'a pending answer is never sent to a restarted Gentle Shell');
  assert.deepEqual(seen, [], 'the imposter never received the prefix or the answer body');
  assert.match(logs.at(-1), /new server instance/);
  assert.equal(logs.join('\n').includes(PREFIX), false);
});

test('transient probe failure: nothing is sent while the probe fails, the answer is delivered, not dropped', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), fake = fakeClock(), logs = [];
  const web = webOf(gs); let probes = 0;
  const refresh = () => (++probes < 3 ? null : web);
  const done = new GsAnswerer({ web, clock: fake.clock, log: line => logs.push(line), refresh }).handle(payload());
  await waitFor(() => fake.pendingMs().includes(1000));
  assert.equal(gs.posts.length, 0, 'no POST while the probe fails');
  fake.fire(1000); await waitFor(() => fake.pendingMs().includes(2000));
  assert.equal(gs.posts.length, 0);
  fake.fire(2000);
  assert.deepEqual(await done, { status: 'applied' });
  assert.equal(gs.posts.length, 1);
  assert.match(logs[0], /not running; not sent yet/);
  assert.equal(logs.join('\n').includes(PREFIX), false);
});

test('probe failures stop at the dialog deadline: expired, nothing sent', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), logs = [], timers = []; let now = 0;
  const clock = { now: () => now, setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: () => {} };
  const done = new GsAnswerer({ web: webOf(gs), clock, log: line => logs.push(line), refresh: () => null }).handle(payload(), { deadline: 2500 });
  await waitFor(() => timers.length === 1); now = 1000; timers.shift().fn();
  await waitFor(() => timers.length === 1); now = 2500; timers.shift().fn();
  assert.deepEqual(await done, { status: 'expired' });
  assert.equal(gs.posts.length, 0);
  assert.match(logs.at(-1), /expired/);
});

function cwdFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koda-gs-answer-cwd-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return cwd;
}
const machinesPayload = cwd => [{ id: MACHINE_ID, name: 'alvaro-ai', os: 'linux', host: true, status: 'connected', lastSeen: 1,
  sessions: [{ id: SESSION, title: 'workspace', cwd, state: 'waiting', since: 2, error: null, restored: false }] }];

async function wire(t, { questions, script }) {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const receiver = await fakeReceiver(t);
  const fake = fakeClock(), logs = [], cwd = cwdFixture(t);
  const producer = new GsProducer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line),
    island: { platform: process.platform, resolve: () => ({ endpoint: receiver.endpoint, runtime: receiver.runtime }) } });
  const answerer = new GsAnswerer({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) });
  producer.onAnswer((p, meta) => answerer.handle(p, meta));
  t.after(() => producer.stop());
  producer.start();
  await waitFor(() => gs.eventsConnections() === 1);
  if (questions) gs.setQuestions(MACHINE_ID, SESSION, questions);
  if (script) gs.script(ANSWER, script);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  return { gs, receiver, fake, logs, cwd };
}

async function stateDirFor(t, port) {
  const base = fs.existsSync('/run/user/1000') ? '/run/user/1000' : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, 'koda-gs-answer-state-'));
  const dir = path.join(root, 'gentle-shell-server'), sock = path.join(dir, 'server.sock');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'web-prefix'), PREFIX + '\n'); fs.chmodSync(path.join(dir, 'web-prefix'), 0o600);
  const state = { root, write: next => fs.writeFileSync(path.join(dir, 'web.json'), JSON.stringify({ enabled: true, port: next })),
    listen: async () => { state.server = net.createServer(s => s.destroy()); await new Promise(r => state.server.listen(sock, r)); },
    unlisten: async () => { const server = state.server; state.server = undefined; if (server) await new Promise(r => server.close(r)); } };
  state.write(port); await state.listen();
  t.after(async () => { await state.unlisten(); fs.rmSync(root, { recursive: true, force: true }); });
  return state;
}

test('state dir: a record on an old draining session stream keeps that stream identity; answer refused, replacement gets nothing', async t => {
  const gs1 = await fakeGs(t, { prefix: PREFIX }), receiver = await fakeReceiver(t), fake = fakeClock(), logs = [];
  const state = await stateDirFor(t, gs1.port), env = { XDG_STATE_HOME: state.root };
  const web = resolveWebConfig(env), refresh = () => refreshWeb(web, env);
  const cwd = cwdFixture(t), key = `${MACHINE_ID}/${SESSION}`;
  const producer = new GsProducer({ web, refresh, clock: fake.clock, log: line => logs.push(line),
    island: { platform: process.platform, resolve: () => ({ endpoint: receiver.endpoint, runtime: receiver.runtime }) } });
  const answerer = new GsAnswerer({ web, refresh, clock: fake.clock, log: line => logs.push(line) });
  producer.onAnswer((p, meta) => answerer.handle(p, meta));
  t.after(() => producer.stop());
  producer.start();
  await waitFor(() => gs1.hasEvents());
  const attention = receiver.next('attention');
  gs1.machines(machinesPayload(cwd));
  await attention;
  await waitFor(() => gs1.hasSession(key));
  // A replacement server publishes its state while the old session SSE is still draining.
  const gs2 = await fakeGs(t, { prefix: PREFIX });
  await state.unlisten(); state.write(gs2.port); await state.listen();
  gs1.closeEvents();
  await waitFor(() => fake.pendingMs().includes(1000)); assert.equal(fake.fire(1000), true);
  await waitFor(() => gs2.eventsConnections() === 1);
  const question = receiver.next('question');
  gs1.session(MACHINE_ID, SESSION, 'record', dialogOf('in-old', 'input', { title: 'Old stream' }));
  const asked = await question;
  receiver.answer(asked, { type: 'text', text: 'old-secret' });
  await waitFor(() => logs.some(line => /refused/.test(line)));
  await tick(60);
  assert.equal(gs2.posts.length, 0, 'the replacement server never receives the old dialog answer');
  assert.equal(gs1.posts.length, 0);
  assert.equal(logs.join('\n').includes(PREFIX), false);
  assert.equal(logs.join('\n').includes('old-secret'), false);
});

async function stateWire(t, gs) {
  const receiver = await fakeReceiver(t), fake = fakeClock(), logs = [], cwd = cwdFixture(t), key = `${MACHINE_ID}/${SESSION}`;
  const state = await stateDirFor(t, gs.port), env = { XDG_STATE_HOME: state.root };
  const web = resolveWebConfig(env), refresh = () => refreshWeb(web, env);
  const producer = new GsProducer({ web, refresh, clock: fake.clock, log: line => logs.push(line),
    island: { platform: process.platform, resolve: () => ({ endpoint: receiver.endpoint, runtime: receiver.runtime }) } });
  const answerer = new GsAnswerer({ web, refresh, clock: fake.clock, log: line => logs.push(line) });
  producer.onAnswer((p, meta) => answerer.handle(p, meta));
  t.after(() => producer.stop());
  producer.start();
  await waitFor(() => gs.hasEvents());
  const attention = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attention;
  await waitFor(() => gs.hasSession(key));
  return { state, receiver, fake, logs };
}

test('state dir: a transiently dropped session stream does not refuse an answer while the same server identity is live', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), { receiver, fake, logs } = await stateWire(t, gs);
  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', selectDialog());
  const question = await questionPromise;
  // The session SSE drops transiently while Gentle Shell stays up on the same state-dir identity.
  gs.closeSession(MACHINE_ID, SESSION);
  await waitFor(() => fake.pendingMs().includes(1000));
  receiver.answer(question, { type: 'option', value: 'opt-1' });
  await waitFor(() => gs.posts.length === 1);
  assert.deepEqual(gs.posts[0].body, { machine: MACHINE_ID, session: SESSION, id: Q1, value: 'Beta' });
  assert.equal(logs.some(line => /refused/.test(line)), false);
  assert.equal(logs.join('\n').includes(PREFIX), false);
});

test('state dir: a dropped session stream never delivers to a restarted Gentle Shell (new identity)', async t => {
  const gs1 = await fakeGs(t, { prefix: PREFIX }), { state, receiver, fake, logs } = await stateWire(t, gs1);
  const questionPromise = receiver.next('question');
  gs1.session(MACHINE_ID, SESSION, 'record', selectDialog());
  const question = await questionPromise;
  gs1.closeSession(MACHINE_ID, SESSION);
  await waitFor(() => fake.pendingMs().includes(1000));
  // Gentle Shell restarts and publishes a new state-dir identity (new port).
  await gs1.stop();
  const gs2 = await fakeGs(t, { prefix: PREFIX });
  state.write(gs2.port);
  receiver.answer(question, { type: 'option', value: 'opt-1' });
  await waitFor(() => logs.some(line => /new server instance/.test(line)));
  await tick(60);
  assert.equal(gs1.posts.length, 0);
  assert.equal(gs2.posts.length, 0, 'the restarted server receives no POST, GET or retry');
  assert.equal(logs.join('\n').includes(PREFIX), false);
});

test('explicit URL: a dropped session stream refuses the answer (stream liveness is the only instance proof)', async t => {
  const w = await wire(t, {}), key = `${MACHINE_ID}/${SESSION}`;
  await waitFor(() => w.gs.hasSession(key));
  const questionPromise = w.receiver.next('question');
  w.gs.session(MACHINE_ID, SESSION, 'record', selectDialog());
  const question = await questionPromise;
  w.gs.closeSession(MACHINE_ID, SESSION);
  await waitFor(() => w.fake.pendingMs().includes(1000));
  w.receiver.answer(question, { type: 'option', value: 'opt-1' });
  await waitFor(() => w.logs.some(line => /refused/.test(line)));
  await tick(60);
  assert.equal(w.gs.posts.length, 0, 'the answer is not sent once the stream that carried the dialog is gone');
  assert.match(w.logs.join('\n'), /session stream that carried the dialog dropped or reconnected/);
  assert.equal(w.logs.join('\n').includes(PREFIX), false);
});

test('explicit URL: GS exits with an open input dialog and an imposter takes the port -> answer refused, imposter receives nothing', async t => {
  const w = await wire(t, {}), key = `${MACHINE_ID}/${SESSION}`;
  await waitFor(() => w.gs.hasSession(key));
  const questionPromise = w.receiver.next('question');
  w.gs.session(MACHINE_ID, SESSION, 'record', dialogOf('in-e', 'input', { title: 'Your name' }));
  const question = await questionPromise;
  await w.gs.stop();
  const seen = await imposterOn(t, w.gs.port);
  await waitFor(() => w.fake.pendingMs().filter(ms => ms === 1000).length >= 2);
  w.receiver.answer(question, { type: 'text', text: 'port-secret' });
  await waitFor(() => w.logs.some(line => /refused/.test(line)));
  await tick(60);
  assert.deepEqual(seen, [], 'the process that took the port received nothing');
  assert.equal(w.logs.join('\n').includes(PREFIX), false);
  assert.equal(w.logs.join('\n').includes('port-secret'), false);
});

test('stream reconnects to the same live server: the dialog seen again under the new epoch can be answered', async t => {
  const w = await wire(t, {}), key = `${MACHINE_ID}/${SESSION}`;
  await waitFor(() => w.gs.hasSession(key));
  w.gs.setQuestions(MACHINE_ID, SESSION, [selectDialog()]);
  const questionPromise = w.receiver.next('question');
  w.gs.session(MACHINE_ID, SESSION, 'record', selectDialog());
  const question = await questionPromise;
  w.gs.closeSession(MACHINE_ID, SESSION);
  await waitFor(() => w.fake.pendingMs().includes(1000)); assert.equal(w.fake.fire(1000), true);
  await waitFor(() => w.gs.sessionRequests().length === 2 && w.gs.hasSession(key));
  await tick(40);
  w.receiver.answer(question, { type: 'option', value: 'opt-1' });
  await waitFor(() => w.gs.posts.length === 1);
  assert.deepEqual(w.gs.posts[0].body, { machine: MACHINE_ID, session: SESSION, id: Q1, value: 'Beta' });
  assert.equal(w.logs.join('\n').includes(PREFIX), false);
});

test('restarted Gentle Shell (new identity, same or new port) never receives the pending answer', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), web = webOf(gs), logs = [];
  for (const next of ['state:47990:ino2:2', 'state:47991:ino2:2']) {
    const answerer = new GsAnswerer({ web, clock: fakeClock().clock, log: line => logs.push(line),
      refresh: () => ({ ...web, identity: next }) });
    const outcome = await answerer.handle(payload(), { identity: 'state:47990:ino1:1' });
    assert.deepEqual(outcome, { status: 'refused' });
    assert.equal(gs.requests.length, 0, 'the restarted server receives no POST, GET or retry');
  }
  assert.equal(logs.length, 2); assert.equal(logs.join('\n').includes(PREFIX), false);
});

test('island select answer posts the exact option to /api/answer; confirm allow posts /api/approve; island cancel posts cancelled:true', async t => {
  const w = await wire(t, { questions: [dialogOf(Q1, 'select', { title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] })] });
  const question = await w.receiver.next('question');
  w.receiver.answer(question, { type: 'option', value: 'opt-1' });
  await waitFor(() => w.gs.posts.length === 1);
  assert.deepEqual(w.gs.posts[0].body, { machine: MACHINE_ID, session: SESSION, id: Q1, value: 'Beta' });
  assert.equal(w.gs.posts[0].pathname, `/${PREFIX}/api/answer`);
  assert.equal(w.gs.posts[0].contentType, 'application/json');
  assert.equal(w.gs.posts[0].host, `127.0.0.1:${w.gs.port}`);
  await tick(40);
  assert.equal(w.gs.posts.length, 1);
  assert.equal(w.logs.join('\n').includes(PREFIX), false);

  w.gs.session(MACHINE_ID, SESSION, 'resolved', { id: Q1 });
  await tick(30);
  const confirmPromise = w.receiver.next('question');
  w.gs.session(MACHINE_ID, SESSION, 'record', dialogOf('c-1', 'confirm', { title: 'Allow access outside the session worktree?' }));
  const confirm = await confirmPromise;
  w.receiver.answer(confirm, { type: 'option', value: 'allow' });
  await waitFor(() => w.gs.posts.length === 2);
  assert.deepEqual(w.gs.posts[1].body, { machine: MACHINE_ID, session: SESSION, id: 'c-1', confirmed: true });
  assert.equal(w.gs.posts[1].pathname, `/${PREFIX}/api/approve`);
  await tick(30);
  w.gs.session(MACHINE_ID, SESSION, 'resolved', { id: 'c-1' });
  await tick(30);
  const secondPromise = w.receiver.next('question');
  w.gs.session(MACHINE_ID, SESSION, 'record', dialogOf('c-2', 'confirm', { title: 'Second?' }));
  const second = await secondPromise;
  w.receiver.closed(second, 'cancelled', 'human');
  await waitFor(() => w.gs.posts.length === 3);
  assert.deepEqual(w.gs.posts[2].body, { machine: MACHINE_ID, session: SESSION, id: 'c-2', cancelled: true });
  assert.equal(w.gs.posts[2].pathname, `/${PREFIX}/api/answer`);
});

test('refusal: never leaves a stale island question and never double-posts when GS still lists the dialog', async t => {
  const w = await wire(t, { questions: [selectDialog()],
    script: [{ status: 200, body: { error: 'that question was already answered, or it expired' }, apply: false }] });
  const question = await w.receiver.next('question');
  w.receiver.answer(question, { type: 'option', value: 'opt-0' });
  await waitFor(() => w.logs.some(line => /refused by Gentle Shell/.test(line)));
  assert.equal(w.gs.posts.length, 1);
  // A resync snapshot that still lists the refused dialog must not re-ask the island nor post again.
  w.gs.session(MACHINE_ID, SESSION, 'snapshot', { questions: [selectDialog()] });
  await tick(60);
  assert.equal(w.receiver.count('question'), 1);
  assert.equal(w.gs.posts.length, 1);
  assert.equal(w.receiver.frames.some(frame => frame.type === 'question_cancel'), false);
  assert.equal(w.logs.join('\n').includes(PREFIX), false);
});

test('dialog timeout: after it the question is cleared (island cancel expired) and a late answer never posts', async t => {
  const w = await wire(t, { questions: [dialogOf('in-t', 'input', { title: 'Your name', timeout: 2000 })] });
  const question = await w.receiver.next('question');
  assert.ok(question.expiresAt - question.at >= 30000, 'the island timeout clamp is untouched');
  await waitFor(() => w.fake.pendingMs().includes(2000));
  const cancelPromise = w.receiver.next('question_cancel');
  assert.equal(w.fake.fire(2000), true);
  const cancel = await cancelPromise;
  assert.equal(cancel.reason, 'expired');
  assert.equal(cancel.id, question.id);
  w.receiver.answer(question, { type: 'text', text: 'late' });
  await tick(60);
  assert.equal(w.gs.posts.length, 0, 'nothing is posted after the dialog timeout');
  w.gs.session(MACHINE_ID, SESSION, 'snapshot', { questions: [dialogOf('in-t', 'input', { title: 'Your name', timeout: 2000 })] });
  await tick(60);
  assert.equal(w.receiver.count('question'), 1, 'the expired question is never asked again');
  assert.equal(w.gs.posts.length, 0);
});
