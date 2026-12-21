'use strict';
// AVISOS-03 T10 (S1, S8): Gentle Desktop's Pi (apps/desktop-pi) reaches the SAME island question queue as every other
// source. Pi asks through its own generic mechanism (K3-04: there is no `abito_ask` tool): Pi's `ask_user_choice`
// tool and its `ctx.ui.confirm` (the yes/no permission prompt). This runs the real producer adapter (adapter.cjs)
// and the real native-ask mapper (native-ask.cjs) against this package's isolated fake island (fake-receiver.cjs: a
// real AF_UNIX socket in an excluded `.test-*` dir under apps/desktop-pi, removed in teardown). It pins the whole
// QP/1 lane in order: hello/ready -> questions_hello/questions_ready -> question tagged agent:"pi" + projectName ->
// the island's answer -> the exact Pi result + question_resolved (no answer text on the wire). No installed island,
// Pi session, model, provider, ~/.pi, ~/.claude or ~/.codex profile is read or written.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { registerAdapter } = require('../adapter.cjs');
const { resolveQuestionConfig } = require('../config.cjs');
const { createNativeAskHandler, installConfirmRouter } = require('../native-ask.cjs');
const { fakeReceiver, harness } = require('./fake-receiver.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function until(check, what) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('Timed out waiting for ' + what);
}
const answerOf = (q, answer) => ({ v: 1, type: 'answer', questionVersion: 1, project: q.project,
  sessionId: q.sessionId, at: Date.now(), id: q.id, source: 'human', answer });

test('Pi question and permission reach the island QP/1 queue tagged agent:"pi" and the island answer returns to Pi', async t => {
  const receiver = await fakeReceiver(t, { questions: true, busyReason: true, structured: true });
  const questionConfig = resolveQuestionConfig({}); // Pi's shipped defaults: level 3, 300 s deadline
  assert.equal(questionConfig.questionLevel, 3);
  const h = harness(registerAdapter, { ...receiver, ...questionConfig });
  const terminal = { dialogs: [], confirms: [], notes: [] };
  const ui = {
    // Pi's terminal dialogs stay open until withdrawn (signal abort), exactly like the TUI ones.
    select: (title, options, opts) => new Promise(resolve => {
      terminal.dialogs.push({ kind: 'select', title, options, opts });
      opts?.signal?.addEventListener('abort', () => resolve(undefined), { once: true });
      if (opts?.signal?.aborted) resolve(undefined);
    }),
    input: (title, placeholder, opts) => new Promise(resolve => {
      terminal.dialogs.push({ kind: 'input', title, options: [placeholder], opts });
      opts?.signal?.addEventListener('abort', () => resolve(undefined), { once: true });
      if (opts?.signal?.aborted) resolve(undefined);
    }),
    confirm: (title, message, opts) => new Promise(resolve => {
      terminal.confirms.push({ title, message, opts });
      opts?.signal?.addEventListener('abort', () => resolve(false), { once: true });
      if (opts?.signal?.aborted) resolve(false);
    }),
    notify: (message, type) => terminal.notes.push([message, type]),
  };
  const ctx = { ...h.ctx, hasUI: true, mode: 'tui', ui };
  const uninstall = installConfirmRouter({ ctx, controller: h.controller, env: {} });
  t.after(() => { uninstall(); h.handlers.get('session_shutdown')(); });

  // 0) QP/1 lane handshake: hello -> questions_hello (level 3 declares busyReason + structured).
  const hello = receiver.next('hello'), subscribed = receiver.next('questions_hello');
  h.handlers.get('session_start')({}, ctx);
  assert.equal((await hello).v, 1);
  const qh = await subscribed;
  assert.deepEqual(Object.keys(qh).sort(),
    ['at', 'busyReason', 'project', 'questionVersion', 'sessionId', 'structured', 'type', 'v']);
  assert.equal(qh.questionVersion, 1);
  assert.equal(qh.busyReason, 1);
  assert.equal(qh.structured, 1);
  await until(() => h.controller.canAsk(), 'questions_ready');
  assert.deepEqual(receiver.frames.slice(0, 2).map(f => f.type), ['hello', 'questions_hello']);
  assert.equal(receiver.frames.some(f => f.type === 'question'), false, 'nothing is asked before the handshake');

  // 1) Pi's own ask_user_choice (gentle-pi): ONE question frame in the common QP/1 shape, tagged agent:"pi".
  const asked = receiver.next('question');
  const resolvedPromise = receiver.next('question_resolved');
  const nativeAsk = createNativeAskHandler({ controller: h.controller, env: {} });
  const answering = nativeAsk({ type: 'tool_call', toolName: 'ask_user_choice', toolCallId: 't10-q',
    input: { question: 'Which route?', options: [
      { label: 'Alpha', description: 'First one', value: 'val-alpha' },
      { label: 'Beta', description: '', value: 'val-beta' }] } }, ctx);
  const q = await asked;
  assert.deepEqual(Object.keys(q).sort(), ['agent', 'allowFreeText', 'at', 'expiresAt', 'id', 'kind', 'options',
    'project', 'projectName', 'questionVersion', 'sessionId', 'text', 'type', 'v'], 'the common QP/1 question frame');
  assert.equal(q.v, 1);
  assert.equal(q.questionVersion, 1);
  assert.equal(q.type, 'question');
  assert.match(q.id, UUID);
  assert.equal(q.kind, 'question');
  assert.equal(q.agent, 'pi', 'the island shows its source: Pi');
  assert.equal(q.projectName, path.basename(ctx.cwd));
  assert.equal(q.project, createHash('sha256').update(ctx.cwd).digest('hex'));
  assert.equal(q.sessionId, 'test-session');
  assert.equal(q.text, 'Which route?');
  assert.equal(q.allowFreeText, false);
  assert.deepEqual(q.options.map(o => o.value), ['o1', 'o2'], 'native option values never leave Pi');
  assert.deepEqual(q.options.map(o => [o.label, o.description]), [['Alpha', 'First one'], ['Beta', '']]);
  assert.equal(q.expiresAt - q.at, questionConfig.questionTimeoutMs);
  assert.equal(receiver.frames.filter(f => f.type === 'question').length, 1);
  assert.equal(terminal.dialogs.length, 1, 'the Pi terminal dialog asks in parallel');
  assert.equal(terminal.dialogs[0].opts.signal.aborted, false);
  receiver.send(answerOf(q, { type: 'option', value: 'o2' }));
  assert.deepEqual(await answering, { block: true, reason: 'User selected: 2. Beta (value: val-beta)' });
  assert.equal(terminal.dialogs[0].opts.signal.aborted, true, 'the island answered first: terminal withdrawn');
  const resolved = await resolvedPromise;
  assert.deepEqual(Object.keys(resolved).sort(),
    ['at', 'id', 'project', 'questionVersion', 'sessionId', 'status', 'type', 'v']);
  assert.equal(resolved.type, 'question_resolved');
  assert.equal(resolved.questionVersion, 1);
  assert.equal(resolved.id, q.id);
  assert.equal(resolved.status, 'answered');
  const rawResolved = receiver.rawFrames.find(raw => raw.includes('"question_resolved"'));
  assert.equal(/Beta|val-beta|o2/.test(rawResolved), false, 'question_resolved carries no answer text');

  // 2) Pi's yes/no confirmation (ctx.ui.confirm, e.g. gentle-pi's guarded bash): approval frame, agent:"pi",
  //    and both exact answers come back to the same Pi confirm call.
  for (const [value, expected] of [['yes', true], ['no', false]]) {
    const askedPerm = receiver.next('question');
    const resolvedPerm = receiver.next('question_resolved');
    const confirming = ctx.ui.confirm('Allow guarded forced git branch deletion?', 'git branch -D feature/old-spike');
    const p = await askedPerm;
    assert.deepEqual(Object.keys(p).sort(), ['agent', 'allowFreeText', 'at', 'expiresAt', 'id', 'kind', 'options',
      'project', 'projectName', 'questionVersion', 'sessionId', 'text', 'type', 'v']);
    assert.equal(p.kind, 'approval');
    assert.equal(p.agent, 'pi');
    assert.equal(p.projectName, path.basename(ctx.cwd));
    assert.equal(p.text, 'Allow guarded forced git branch deletion?\ngit branch -D feature/old-spike', 'verbatim');
    assert.deepEqual(p.options.map(o => [o.value, o.label]), [['yes', 'Sí'], ['no', 'No']]);
    assert.equal(p.allowFreeText, false);
    assert.equal(p.expiresAt - p.at, questionConfig.questionTimeoutMs);
    const confirmCall = terminal.confirms.at(-1);
    assert.equal(confirmCall.opts.signal.aborted, false, 'the terminal confirm is still waiting');
    receiver.send(answerOf(p, { type: 'option', value }));
    assert.equal(await confirming, expected, value);
    assert.equal(confirmCall.opts.signal.aborted, true, 'the island answered first: terminal withdrawn');
    const done = await resolvedPerm;
    assert.equal(done.id, p.id);
    assert.equal(done.status, 'answered');
  }
  assert.equal(receiver.frames.filter(f => f.type === 'question').length, 3);
  assert.equal(receiver.frames.filter(f => f.type === 'question_resolved').length, 3);
});
