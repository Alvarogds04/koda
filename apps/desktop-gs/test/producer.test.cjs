'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { GsProducer } = require('../src/producer.cjs');
const { resolveWebConfig } = require('../src/config.cjs');
const { fakeGs } = require('./fake-gs.cjs');
const { fakeReceiver } = require('./fake-receiver.cjs');
const { UUID4, sortedKeys, tick, waitFor, fakeClock } = require('./helpers.cjs');

const PREFIX = '0123456789abcdef'.repeat(4);
const MACHINE_ID = 'this', MACHINE_NAME = 'alvaro-ai', SESSION = '6ccc4a5fe9c9a3d4', KEY = `${MACHINE_ID}/${SESSION}`;
const Q1 = 'f8a1f976-7e9d-45e2-bbd0-7203027277c6';

function cwdFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koda-gs-cwd-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return cwd;
}
const sessionPayload = (cwd, state = 'waiting') => ({ id: SESSION, title: 'workspace', cwd, state, since: 1797602619919, error: null, restored: false });
const machinesPayload = (cwd, state = 'waiting') => [{ id: MACHINE_ID, name: MACHINE_NAME, os: 'linux', host: true, status: 'connected',
  lastSeen: 1797602619465, sessions: [sessionPayload(cwd, state)] }];
const dialog = (id, method, extra = {}) => ({ type: 'extension_ui_request', id, method, title: 'T', ...extra });

async function startProducer(t, { forbid = false, refuseQuestions = false, cwdCapability = true, dropReady = 0 } = {}) {
  const gs = await fakeGs(t, { prefix: PREFIX, forbid });
  const receiver = await fakeReceiver(t, { refuseQuestions, cwdCapability, dropReady });
  const fake = fakeClock();
  const logs = [];
  let islandUp = true;
  const setIsland = up => { islandUp = up; };
  const producer = new GsProducer({
    web: resolveWebConfig({ KODA_GS_WEB_URL: gs.baseUrl }),
    island: { platform: process.platform, resolve: () => islandUp && ({ endpoint: receiver.endpoint, runtime: receiver.runtime }) },
    clock: fake.clock, log: line => logs.push(line),
  });
  const answers = [];
  producer.onAnswer((payload, meta) => {
    assert.equal(meta.identity, producer.web.identity, 'answer meta records the GS instance that asked');
    answers.push(payload);
  });
  t.after(() => producer.stop());
  producer.start();
  await waitFor(() => gs.eventsConnections() === 1);
  return { gs, receiver, fake, logs, producer, answers, setIsland };
}

test('waiting session: exact attention frame, session SSE question, answer hook, resolved, attention_clear; GS only sees GETs', async t => {
  const cwd = cwdFixture(t);
  const project = createHash('sha256').update(fs.realpathSync(cwd)).digest('hex');
  const sessionId = `this-${SESSION}`;
  const { gs, receiver, answers } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  const attention = await attentionPromise;
  assert.deepEqual(sortedKeys(attention), ['agent', 'at', 'cwd', 'detail', 'id', 'project', 'projectName', 'sessionId', 'title', 'type', 'v']);
  assert.equal(attention.cwd, cwd, 'the session folder travels with the notice');
  assert.equal(attention.v, 1); assert.equal(attention.type, 'attention');
  assert.equal(attention.project, project); assert.equal(attention.sessionId, sessionId);
  assert.equal(attention.title, 'Gentle Shell te necesita');
  assert.equal(attention.detail, 'alvaro-ai · workspace');
  assert.equal(attention.projectName, 'workspace'); assert.equal(attention.agent, 'gentle-shell');
  assert.match(attention.id, UUID4);
  assert.deepEqual(sortedKeys(receiver.frames[0]), ['at', 'cwd', 'project', 'sessionId', 'type', 'v']);
  assert.equal(receiver.frames[0].cwd, 1, 'the producer asks for the cwd capability in its hello');
  assert.equal(receiver.frames[0].type, 'hello'); assert.equal(receiver.frames[0].project, project);
  assert.equal(receiver.frames[0].sessionId, sessionId);

  const [sessionRequest] = await waitFor(() => gs.sessionRequests().length ? gs.sessionRequests() : null);
  assert.equal(sessionRequest.url, `/${PREFIX}/api/session?machine=this&session=${SESSION}`);
  assert.equal(sessionRequest.host, `127.0.0.1:${gs.port}`);
  assert.match(sessionRequest.accept, /text\/event-stream/);
  await waitFor(() => gs.hasSession(KEY));

  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'snapshot', { messages: [{ private: 'never forwarded' }], state: { isStreaming: false },
    questions: [dialog(Q1, 'select', { title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] })] });
  const question = await questionPromise;
  assert.deepEqual(sortedKeys(question), ['agent', 'allowFreeText', 'at', 'cwd', 'expiresAt', 'id', 'kind', 'options', 'project',
    'projectName', 'questionVersion', 'sessionId', 'text', 'type', 'v']);
  assert.equal(question.cwd, cwd, 'the session folder travels with the question');
  assert.equal(question.v, 1); assert.equal(question.type, 'question'); assert.equal(question.questionVersion, 1);
  assert.equal(question.project, project); assert.equal(question.sessionId, sessionId);
  assert.equal(question.kind, 'question'); assert.equal(question.text, 'Choose a color');
  assert.deepEqual(question.options, [{ value: 'opt-0', label: 'Alpha', description: '' },
    { value: 'opt-1', label: 'Beta', description: '' }, { value: 'opt-2', label: 'Gamma', description: '' }]);
  assert.equal(question.allowFreeText, false);
  assert.equal(question.expiresAt - question.at, 300000);
  assert.equal(question.projectName, 'workspace'); assert.equal(question.agent, 'gentle-shell');
  assert.match(question.id, UUID4);
  assert.deepEqual(receiver.frames.map(frame => frame.type), ['hello', 'attention', 'hello', 'questions_hello', 'question']);

  const resolvedPromise = receiver.next('question_resolved');
  receiver.answer(question, { type: 'option', value: 'opt-1' });
  const resolved = await resolvedPromise;
  assert.deepEqual(sortedKeys(resolved), ['at', 'id', 'project', 'questionVersion', 'sessionId', 'status', 'type', 'v']);
  assert.equal(resolved.status, 'answered'); assert.equal(resolved.id, question.id);
  await waitFor(() => answers.length === 1);
  assert.deepEqual(answers[0], { machine: 'this', session: SESSION, id: Q1, kind: 'select', method: 'select',
    title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'], answer: { type: 'option', value: 'Beta', index: 1 } });

  const framesBefore = receiver.frames.length;
  gs.session(MACHINE_ID, SESSION, 'resolved', { id: Q1 });
  await tick(40);
  assert.equal(receiver.frames.length, framesBefore, 'nothing more is sent for an already answered question');

  const clearPromise = receiver.next('attention_clear');
  gs.machines(machinesPayload(cwd, 'idle'));
  const clear = await clearPromise;
  assert.deepEqual(sortedKeys(clear), ['at', 'project', 'sessionId', 'type', 'v']);
  assert.equal(clear.type, 'attention_clear'); assert.equal(clear.project, project); assert.equal(clear.sessionId, sessionId);
  await waitFor(() => !gs.hasSession(KEY));
  assert.deepEqual(gs.requests.map(request => request.method), ['GET', 'GET']);
  assert.equal(gs.requests.every(request => request.host === `127.0.0.1:${gs.port}`), true);
});

test('cwd is never carried for a remote machine, a relative path or a folder too long for the 512-byte notice frame', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX }), receiver = await fakeReceiver(t);
  const producer = new GsProducer({ web: resolveWebConfig({ KODA_GS_WEB_URL: gs.baseUrl }),
    island: { platform: process.platform, resolve: () => ({ endpoint: receiver.endpoint, runtime: receiver.runtime }) },
    clock: fakeClock().clock, log: () => {} });
  t.after(() => producer.stop()); producer.start();
  await waitFor(() => gs.eventsConnections() === 1);
  const one = async (id, cwd, state) => {
    const machines = [{ id: id === 's-remote' ? 'other' : MACHINE_ID, name: MACHINE_NAME, sessions: [{ id, title: 'workspace', cwd, state, since: 1 }] }];
    if (state === 'idle') { gs.machines(machines); return null; }
    const frame = receiver.next('attention'); gs.machines(machines); return frame;
  };
  assert.equal('cwd' in await one('s-remote', '/remote/workspace', 'waiting'), false, "another machine's folder is never openable here");
  await one('s-remote', '/remote/workspace', 'idle');
  assert.equal('cwd' in await one('s-rel', 'relative/workspace', 'waiting'), false, 'only an absolute folder is carried');
  const big = await one('s-big', `/${'a'.repeat(1200)}`, 'waiting');
  assert.equal('cwd' in big, false, 'an oversized folder is dropped, never a broken frame');
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 512, 'the notice frame still fits 512 bytes');
});

test('records: notify ignored; input/confirm/permission-select mapped; resolved cancels in-flight; ended clears and stays closed', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, answers, logs } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));

  gs.session(MACHINE_ID, SESSION, 'record', dialog('n1', 'notify', { message: 'hi' }));
  gs.session(MACHINE_ID, SESSION, 'record', { type: 'message', id: 'm1', role: 'assistant' });
  await tick(50);
  assert.equal(receiver.count('question'), 0);

  const inputPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog('in-1', 'input', { title: 'Your name' }));
  const input = await inputPromise;
  assert.equal(input.text, 'Your name'); assert.deepEqual(input.options, []); assert.equal(input.allowFreeText, true);

  const cancelPromise = receiver.next('question_cancel');
  gs.session(MACHINE_ID, SESSION, 'resolved', { id: 'in-1' });
  const cancel = await cancelPromise;
  assert.deepEqual(sortedKeys(cancel), ['at', 'id', 'project', 'questionVersion', 'reason', 'sessionId', 'type', 'v']);
  assert.equal(cancel.reason, 'cancelled'); assert.equal(cancel.id, input.id);
  await waitFor(() => receiver.clients.size === 0);

  const confirmPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog('c-1', 'confirm', { title: 'Allow access outside the session worktree?' }));
  const confirm = await confirmPromise;
  assert.equal(confirm.text, 'Allow access outside the session worktree?');
  assert.deepEqual(confirm.options, [{ value: 'allow', label: 'Allow', description: 'Allow in Gentle Shell' },
    { value: 'deny', label: 'Deny', description: 'Refuse in Gentle Shell' }]);
  assert.equal(confirm.allowFreeText, false);
  receiver.answer(confirm, { type: 'option', value: 'allow' });
  await waitFor(() => answers.length === 1);
  assert.deepEqual(answers[0], { machine: 'this', session: SESSION, id: 'c-1', kind: 'confirm', method: 'confirm',
    title: 'Allow access outside the session worktree?', options: [], answer: { type: 'option', value: 'allow', confirmed: true } });

  const permissionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog('s-1', 'select', { title: 'Run command?',
    options: ['Allow once', 'Allow for this session', 'Always allow', 'Deny'] }));
  const permission = await permissionPromise;
  assert.deepEqual(permission.options.map(option => option.value), ['opt-0', 'opt-1', 'opt-2', 'opt-3']);
  assert.deepEqual(permission.options.map(option => option.label), ['Allow once', 'Allow for this session', 'Always allow', 'Deny']);
  receiver.answer(permission, { type: 'option', value: 'opt-3' });
  await waitFor(() => answers.length === 2);
  assert.deepEqual(answers[1], { machine: 'this', session: SESSION, id: 's-1', kind: 'permission', method: 'select', title: 'Run command?',
    options: ['Allow once', 'Allow for this session', 'Always allow', 'Deny'], answer: { type: 'option', value: 'Deny', index: 3 } });

  const lastQuestionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog('in-2', 'input', { title: 'Second' }));
  const lastQuestion = await lastQuestionPromise;
  const endedCancelPromise = receiver.next('question_cancel');
  const clearPromise = receiver.next('attention_clear');
  gs.session(MACHINE_ID, SESSION, 'ended', { reason: 'closed' });
  assert.equal((await endedCancelPromise).id, lastQuestion.id);
  await clearPromise;
  await waitFor(() => !gs.hasSession(KEY));
  await waitFor(() => receiver.clients.size === 0);
  const sessionRequests = gs.sessionRequests().length;
  await tick(60);
  assert.equal(gs.sessionRequests().length, sessionRequests, 'no resubscribe after ended');
  assert.equal(logs.some(line => line.includes(PREFIX)), false);
});

test('reconnect: one attention and one question per (session, id); a fresh snapshot adds only new questions, queued behind the active one', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'snapshot', { questions: [dialog(Q1, 'select', { title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] })] });
  const q1 = await questionPromise;

  gs.closeEvents();
  gs.closeSession(MACHINE_ID, SESSION);
  await waitFor(() => fake.pendingMs().filter(ms => ms === 1000).length >= 2);
  while (fake.fire(1000)) await tick(5);
  await waitFor(() => gs.eventsConnections() === 2 && gs.sessionRequests().length === 2);
  await waitFor(() => gs.hasSession(KEY));

  gs.machines(machinesPayload(cwd));
  await tick(50);
  assert.equal(receiver.count('attention'), 1, 'no duplicate attention after reconnect');

  gs.session(MACHINE_ID, SESSION, 'snapshot', { questions: [dialog(Q1, 'select', { title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] }),
    dialog('q-2', 'input', { title: 'Second question' })] });
  await tick(70);
  assert.equal(receiver.count('question'), 1, 'Q1 is not asked twice and Q2 waits for the single island slot');
  assert.equal(receiver.frames.find(frame => frame.type === 'question').id, q1.id);

  const cancelPromise = receiver.next('question_cancel');
  const q2Promise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'resolved', { id: Q1 });
  assert.equal((await cancelPromise).id, q1.id);
  const q2 = await q2Promise;
  assert.equal(q2.text, 'Second question');
  const ids = receiver.frames.filter(frame => frame.type === 'question').map(frame => frame.id);
  assert.equal(ids.length, 2); assert.equal(new Set(ids).size, 2);
  assert.equal(gs.requests.every(request => request.method === 'GET'), true);
});

test('unavailable island: attention retries with backoff, stops when the session idles undelivered, lands once accepted', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake, logs, setIsland } = await startProducer(t);
  setIsland(false);
  gs.machines(machinesPayload(cwd));
  await waitFor(() => logs.some(line => /island unavailable for notice/.test(line)));
  await waitFor(() => gs.hasSession(KEY));
  assert.equal(receiver.count('attention'), 0);
  let delay = 1000;
  for (const next of [2000, 4000]) {
    assert.equal(fake.pendingMs().includes(delay), true, `notice retry after ${delay} ms`);
    fake.fire(delay);
    await waitFor(() => fake.pendingMs().includes(next));
    delay = next;
  }
  gs.machines(machinesPayload(cwd, 'idle'));
  await tick(40);
  setIsland(true);
  while (fake.fire(delay)) await tick(10);
  await tick(40);
  assert.equal(receiver.count('attention'), 0, 'stopped once the session stopped waiting');
  assert.equal(receiver.count('attention_clear'), 0, 'a notice never delivered is never cleared');
  gs.machines(machinesPayload(cwd));
  assert.equal((await receiver.next('attention')).title, 'Gentle Shell te necesita');
  await tick(40);
  assert.equal(receiver.count('attention'), 1, 'exactly one attention');
  assert.deepEqual(fake.pendingMs().filter(ms => [1000, 2000, 4000, 8000, 16000].includes(ms)), [], 'no retry once accepted');
});

test('unavailable island: a pending question backs off, drops on resolved, requeues on busy, never retries expired', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake, logs, answers, setIsland } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  setIsland(false);
  gs.session(MACHINE_ID, SESSION, 'record', dialog(Q1, 'input', { title: 'Name' }));
  await waitFor(() => logs.some(line => /question unavailable/.test(line)));
  let delay = 1000;
  for (const next of [2000, 4000, 8000, 16000]) {
    assert.equal(fake.pendingMs().includes(delay), true, `question retry after ${delay} ms`);
    fake.fire(delay);
    await waitFor(() => fake.pendingMs().includes(next));
    delay = next;
  }
  gs.session(MACHINE_ID, SESSION, 'resolved', { id: Q1 });
  await tick(40);
  setIsland(true);
  while (fake.fire(delay)) await tick(10);
  await tick(40);
  assert.equal(receiver.count('question'), 0, 'a question GS resolved is never asked');
  assert.equal(answers.length, 0);
  const busyPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog('q-2', 'input', { title: 'Busy one' }));
  const q2 = await busyPromise;
  receiver.closed(q2, 'busy');
  await waitFor(() => fake.pendingMs().includes(1000));
  const retryPromise = receiver.next('question');
  fake.fire(1000);
  const q3 = await retryPromise;
  assert.equal(q3.text, 'Busy one'); assert.notEqual(q3.id, q2.id);
  fake.fire(300000);
  await waitFor(() => receiver.count('question_cancel') === 1);
  await tick(40);
  assert.equal(fake.pendingMs().includes(1000), false, 'an expired question is never retried');
  assert.equal(receiver.count('question'), 2);
});

// Island receiver whose `ready` reply is held until release(), so one attention send stays in flight.
async function heldIsland(t) {
  const runtime = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), '.test-')); fs.chmodSync(runtime, 0o700);
  const dir = fs.mkdtempSync(path.join(runtime, 'p-')); fs.chmodSync(dir, 0o700);
  const endpoint = path.join(dir, 's'), frames = [], held = [], clients = new Set(); let hold = true;
  const server = net.createServer(socket => {
    clients.add(socket); socket.on('error', () => {}); socket.on('close', () => clients.delete(socket));
    let buf = '';
    socket.on('data', chunk => { buf += chunk; for (let end; (end = buf.indexOf('\n')) >= 0;) {
      const frame = JSON.parse(buf.slice(0, end)); buf = buf.slice(end + 1); frames.push(frame);
      if (frame.type !== 'hello') continue;
      if (hold) { hold = false; held.push(socket); } else socket.write('{"v":1,"type":"ready"}\n');
    } });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint, resolve); });
  fs.chmodSync(endpoint, 0o600);
  t.after(async () => { for (const c of clients) c.destroy(); await new Promise(r => server.close(r)); fs.rmSync(runtime, { recursive: true, force: true }); });
  return { endpoint, runtime, frames, release: () => { while (held.length) held.shift().write('{"v":1,"type":"ready"}\n'); } };
}
test('attention in flight when the session stops waiting or the producer stops: cleared exactly once the send lands', async t => {
  for (const end of ['idle', 'stop']) {
    const cwd = cwdFixture(t), gs = await fakeGs(t, { prefix: PREFIX }), island = await heldIsland(t);
    const producer = new GsProducer({ web: resolveWebConfig({ KODA_GS_WEB_URL: gs.baseUrl }),
      island: { platform: process.platform, resolve: () => ({ endpoint: island.endpoint, runtime: island.runtime }) },
      clock: fakeClock().clock });
    t.after(() => producer.stop());
    producer.start();
    await waitFor(() => gs.eventsConnections() === 1);
    gs.machines(machinesPayload(cwd));
    await waitFor(() => island.frames.some(frame => frame.type === 'hello'));
    if (end === 'idle') { gs.machines(machinesPayload(cwd, 'idle')); await waitFor(() => !gs.hasSession(KEY)); } else producer.stop();
    await tick(40);
    assert.equal(island.frames.some(frame => frame.type === 'attention_clear'), false, 'no clear before the notice is sent');
    island.release();
    await waitFor(() => island.frames.some(frame => frame.type === 'attention_clear'));
    await tick(60);
    const clears = island.frames.filter(frame => frame.type === 'attention_clear');
    assert.equal(clears.length, 1, `exactly one attention_clear after ${end}`);
    assert.equal(clears[0].sessionId, `this-${SESSION}`);
    assert.equal(island.frames.filter(frame => frame.type === 'attention').length, 1);
  }
});

// R1-002: an old receiver refuses a hello carrying the unknown `cwd` capability key (it closes before any ready
// reply); the producer reconnects once with the baseline hello, sends frames without cwd, remembers the resolved
// socket path and never re-issues a displayed question on a later disconnect.
test('old receiver refusing the cwd opt-in: one baseline fallback, no cwd, later disconnect never re-issues a question', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver } = await startProducer(t, { cwdCapability: false });
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  const attention = await attentionPromise;
  assert.equal(attention.title, 'Gentle Shell te necesita'); assert.equal('cwd' in attention, false, 'the fallback notice carries no cwd');
  const parsed = () => receiver.rawFrames.map(raw => JSON.parse(raw));
  const hellos = parsed().filter(frame => frame.type === 'hello');
  assert.deepEqual(hellos.map(frame => frame.cwd), [1, undefined], 'one refused opt-in hello, then one baseline hello');
  await waitFor(() => gs.hasSession(KEY));
  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog(Q1, 'input', { title: 'Your name' }));
  const question = await questionPromise;
  assert.equal(question.text, 'Your name'); assert.equal('cwd' in question, false, 'the fallback question carries no cwd');
  assert.equal(parsed().some(frame => ['attention', 'question', 'questions_hello'].includes(frame.type) && Object.hasOwn(frame, 'cwd')), false, 'no cwd frame is ever sent to the old receiver');
  assert.equal(parsed().filter(frame => frame.type === 'hello').length, 3, 'the question lane also uses the remembered baseline hello');
  for (const client of receiver.clients) client.destroy();
  await tick(60);
  assert.equal(parsed().filter(frame => frame.type === 'question').length, 1, 'the displayed question is not re-issued on a later disconnect');
  const clearPromise = receiver.next('attention_clear'); gs.machines(machinesPayload(cwd, 'idle')); await clearPromise;
  const againPromise = receiver.next('attention'); gs.machines(machinesPayload(cwd));
  assert.equal('cwd' in await againPromise, false, 'later frames omit cwd');
  assert.deepEqual(parsed().filter(frame => frame.type === 'hello').slice(-1).map(frame => frame.cwd), [undefined], 'the unsupported endpoint is remembered: no new opt-in hello');
});

// R1-002: a receiver that grants the opt-in capability (ready/questions_ready carry "cwd":true) receives cwd.
test('receiver granting the cwd capability: notice and question arrive with cwd', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  const attention = await attentionPromise;
  assert.equal(attention.cwd, cwd, 'the granted notice carries the folder');
  await waitFor(() => gs.hasSession(KEY));
  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog(Q1, 'input', { title: 'Your name' }));
  const question = await questionPromise;
  assert.equal(question.cwd, cwd, 'the granted question carries the folder');
  assert.equal(receiver.frames.find(frame => frame.type === 'hello').cwd, 1, 'the attention lane opts in on hello');
  assert.equal(receiver.frames.find(frame => frame.type === 'questions_hello').cwd, 1, 'the question lane opts in on questions_hello');
  assert.equal(receiver.rawFrames.length, receiver.frames.length, 'no frame was refused');
});

test('receiver drops right after READY: the notice is not sent, the producer retries and delivers it once healthy', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake, logs } = await startProducer(t, { dropReady: 1 });
  gs.machines(machinesPayload(cwd));
  await waitFor(() => logs.some(line => /island unavailable for notice/.test(line)));
  assert.equal(receiver.count('attention'), 0, 'the dropped connection never received the notice');
  assert.equal(fake.pendingMs().includes(1000), true, 'notice retry after 1000 ms');
  const delivered = receiver.next('attention');
  fake.fire(1000);
  const attention = await delivered;
  assert.equal(attention.title, 'Gentle Shell te necesita');
  assert.equal(attention.sessionId, `this-${SESSION}`);
  await tick(40);
  assert.equal(receiver.count('attention'), 1, 'delivered exactly once once the receiver is healthy');
  assert.deepEqual(fake.pendingMs().filter(ms => [1000, 2000, 4000, 8000, 16000].includes(ms)), [], 'no retry once delivered');
});

test('island unavailable when the session stops waiting: the clear is retried and arrives exactly once when it returns', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake, logs, setIsland } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  setIsland(false);
  gs.machines(machinesPayload(cwd, 'idle'));
  await waitFor(() => !gs.hasSession(KEY));
  await waitFor(() => logs.some(line => /island unavailable for notice/.test(line)));
  assert.equal(receiver.count('attention_clear'), 0);
  assert.equal(fake.pendingMs().includes(1000), true, 'clear retry after 1000 ms');
  fake.fire(1000);
  await waitFor(() => fake.pendingMs().includes(2000));
  setIsland(true);
  fake.fire(2000);
  await waitFor(() => receiver.count('attention_clear') === 1);
  await tick(60);
  assert.equal(receiver.count('attention_clear'), 1, 'clear arrives exactly once');
  const clear = receiver.frames.find(frame => frame.type === 'attention_clear');
  assert.equal(clear.sessionId, `this-${SESSION}`);
  assert.equal(clear.project, createHash('sha256').update(fs.realpathSync(cwd)).digest('hex'));
  assert.deepEqual(fake.pendingMs().filter(ms => [1000, 2000, 4000, 8000, 16000].includes(ms)), [], 'no retry once cleared');
});

test('session waits again before a pending clear lands: no stale clear, the new attention stays', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, fake, logs, setIsland } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  setIsland(false);
  gs.machines(machinesPayload(cwd, 'idle'));
  await waitFor(() => !gs.hasSession(KEY));
  await waitFor(() => logs.some(line => /island unavailable for notice/.test(line)));
  assert.equal(fake.pendingMs().includes(1000), true, 'pending clear waits for its retry');
  setIsland(true);
  const secondAttention = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  assert.equal((await secondAttention).type, 'attention');
  await tick(60);
  assert.equal(receiver.count('attention'), 2);
  assert.equal(receiver.count('attention_clear'), 0, 'no stale clear after the session waits again');
  assert.deepEqual(fake.pendingMs().filter(ms => [1000, 2000, 4000, 8000, 16000].includes(ms)), [], 'the pending clear retry is cancelled');
  fake.fire(1000);
  await tick(60);
  assert.equal(receiver.count('attention_clear'), 0, 'a cancelled clear never arrives later');
  assert.equal(receiver.count('attention'), 2);
});

test('island without the QP/1 question lane: attention still lands, question dropped with a fixed diagnostic', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, logs, answers } = await startProducer(t, { refuseQuestions: true });
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  gs.session(MACHINE_ID, SESSION, 'record', dialog('in-1', 'input', { title: 'Name' }));
  await waitFor(() => logs.some(line => /question unsupported_receiver/.test(line)));
  assert.equal(answers.length, 0);
  assert.equal(receiver.count('question'), 0);
  assert.equal(gs.requests.every(request => request.method === 'GET'), true);
  assert.equal(logs.some(line => line.includes(PREFIX)), false);
});

test('select options whose labels differ only past the 60-char cutoff stay distinguishable (tail kept, never identical)', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  const long = suffix => `${'x'.repeat(70)} ${suffix}`;
  const questionPromise = receiver.next('question');
  gs.session(MACHINE_ID, SESSION, 'record', dialog(Q1, 'select', { title: 'Run command?', options: [long('read'), long('write')] }));
  const question = await questionPromise;
  const labels = question.options.map(option => option.label);
  assert.equal(question.options.length, 2);
  assert.deepEqual(question.options.map(option => option.value), ['opt-0', 'opt-1']);
  assert.notEqual(labels[0], labels[1], 'truncated labels never collide');
  assert.equal(labels.every(label => [...label].length <= 60), true);
  assert.match(labels[0], /read$/); assert.match(labels[1], /write$/);
});

test('select options whose visible text is identical after truncation (differing only past the cutoff) are not offered', async t => {
  const cwd = cwdFixture(t), { gs, receiver, logs } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd)); await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  const grants = ['read', 'write'].map(suffix => `${'x'.repeat(80)}${suffix}${'x'.repeat(117)}`);
  gs.session(MACHINE_ID, SESSION, 'record', dialog(Q1, 'select', { title: 'Run command?', options: grants }));
  await waitFor(() => logs.some(line => /not offered/.test(line)));
  assert.equal(receiver.count('question'), 0);
  assert.equal(logs.join('\n').includes('read'), false);
});

test('select options that collapse to the same label are not offered on the island: redacted log, no question frame', async t => {
  const cwd = cwdFixture(t);
  const { gs, receiver, logs } = await startProducer(t);
  const attentionPromise = receiver.next('attention');
  gs.machines(machinesPayload(cwd));
  await attentionPromise;
  await waitFor(() => gs.hasSession(KEY));
  const ambiguous = [dialog(Q1, 'select', { title: 'Run command?', options: ['Allow\u0007 once', 'Allow  once'] })];
  gs.session(MACHINE_ID, SESSION, 'record', ambiguous[0]);
  await waitFor(() => logs.some(line => /not offered/.test(line)));
  assert.equal(receiver.count('question'), 0, 'the island is not offered an unanswerable choice');
  assert.equal(logs.join('\n').includes('Allow'), false, 'the log line carries no option text');
  gs.session(MACHINE_ID, SESSION, 'snapshot', { questions: ambiguous });
  await tick(60);
  assert.equal(receiver.count('question'), 0);
  assert.equal(logs.filter(line => /not offered/.test(line)).length, 1, 'a resync never offers or logs it again');
});
