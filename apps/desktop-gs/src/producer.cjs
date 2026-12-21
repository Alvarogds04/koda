'use strict';
// Wires the Gentle Shell read side (GsSource) to the island as QP/1 frames: an `attention` notice per
// waiting session, one `question` per pending GS dialog (agent slug `gentle-shell`), `question_cancel`
// when GS resolves/ends it and `attention_clear` when the session stops waiting. An island `answer` is
// handed to onAnswer() handlers (T3: GsAnswerer posts it back to Gentle Shell); a dialog's own `timeout`
// is honoured here: after it nothing is posted and the question is cleared.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { GsSource, BACKOFF_MS } = require('./gs.cjs');
const { askQuestion, sendNotice } = require('./island.cjs');
const { wireCwd } = require('./normalize.cjs');
const { displayFields, sessionToken } = require('../../desktop-harness/src/identity.cjs');

const AGENT = 'gentle-shell';
const ATTENTION_TITLE = 'Gentle Shell te necesita';
const DEFAULT_TIMEOUT_MS = 300000, MIN_TIMEOUT_MS = 30000, MAX_TIMEOUT_MS = 900000, MAX_PENDING_CLEARS = 256;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

const clean = (value, max) => {
  const text = String(value ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
};
// Middle truncation keeps the tail, where options sharing a long prefix usually differ.
const middle = (value, max) => {
  const chars = [...String(value ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()];
  if (chars.length <= max) return chars.join('');
  const head = Math.floor(max / 3);
  return chars.slice(0, head).join('') + '…' + chars.slice(chars.length - (max - head - 1)).join('');
};
// Island labels for a 2..4 option select: truncated labels never collide (options that look identical
// while posting different values) - keep the distinguishing tail; options whose visible text still
// cannot be told apart (no ordinal suffix: an index does not tell grants apart) give null, so the
// question is not offered on the island and is left to Gentle Shell.
function optionLabels(options) {
  const unique = list => new Set(list).size === list.length;
  const fallback = index => `Option ${index + 1}`;
  const plain = options.map((option, index) => clean(option, 60) || fallback(index));
  if (unique(plain)) return plain;
  const middled = options.map((option, index) => middle(option, 60) || fallback(index));
  if (unique(middled)) return middled;
  return null;
}
// QP/1 project id: sha256 of the real cwd, else of the reported path (remote machine), else of the session key.
const projectOf = session => {
  if (typeof session.cwd === 'string' && session.cwd.length > 0) {
    let real = session.cwd;
    try { real = fs.realpathSync(session.cwd); } catch { /* remote or gone: hash the reported path */ }
    return createHash('sha256').update(real).digest('hex');
  }
  return createHash('sha256').update(`${session.machine}\u0000${session.session}`).digest('hex');
};
const scopeOf = session => ({ project: projectOf(session), sessionId: sessionToken(`${session.machine}-${session.session}`) });

// GS dialog -> QP/1 question request. Values are wire tokens; GS labels/options travel as labels/plain text.
function islandRequest(question) {
  const wanted = Number.isSafeInteger(question.timeout) && question.timeout > 0 ? question.timeout : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, wanted));
  const title = clean(question.title, 500) || 'Gentle Shell question';
  if (question.kind === 'confirm') {
    const text = clean(question.message ? `${question.title}: ${question.message}` : question.title, 500) || title;
    return { kind: 'question', text, allowFreeText: false, timeoutMs,
      options: [{ value: 'allow', label: 'Allow', description: 'Allow in Gentle Shell' },
        { value: 'deny', label: 'Deny', description: 'Refuse in Gentle Shell' }] };
  }
  if (question.kind === 'select' || question.kind === 'permission') {
    if (question.options.length >= 2 && question.options.length <= 4) {
      const labels = optionLabels(question.options);
      if (labels === null) return null;
      return { kind: 'question', text: title, allowFreeText: false, timeoutMs,
        options: question.options.map((option, index) => ({ value: `opt-${index}`,
          label: labels[index], description: '' })) };
    }
    const listed = question.options.map((option, index) => `${index + 1}. ${clean(option, 40)}`).join(' ');
    return { kind: 'question', text: clean(`${title} — ${listed}`, 500) || title, options: [], allowFreeText: true, timeoutMs };
  }
  return { kind: 'question', text: title, options: [], allowFreeText: true, timeoutMs };
}

class GsProducer {
  constructor({ web, island, clock = { now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout }, log = () => {}, readTimeoutMs, refresh } = {}) {
    Object.assign(this, { web, island, clock, log, refresh });
    this.answerHandlers = [];
    this.sessions = new Map();
    this.pendingClears = new Map();
    this.queue = [];
    this.inflight = null;
    this.cwdState = { endpoint: null, supported: true }; // R1-002: resolved socket path where cwd was refused
    this.stopped = false;
    this.source = new GsSource({ web, clock, log, ...(readTimeoutMs ? { readTimeoutMs } : {}), ...(refresh ? { refresh } : {}), handlers: {
      sessionWaiting: entry => this.onSessionWaiting(entry),
      sessionGone: entry => this.onSessionGone(entry),
      question: (entry, question, stream) => this.onQuestion(entry, question, stream),
      questionGone: (entry, id) => this.onQuestionGone(entry, id),
    } });
  }
  // T3 hook: handlers receive (payload, { deadline? }) and may return a promise with the GS outcome.
  onAnswer(handler) { if (typeof handler === 'function') this.answerHandlers.push(handler); return this; }
  start() { if (!this.stopped) this.source.start(); }
  stop() {
    this.stopped = true;
    this.source.stop();
    this.queue = [];
    for (const key of this.sessions.keys()) this.cancelSession(key);
    if (this.inflight) { const ask = this.inflight; this.inflight = null; ask.state = 'cancelled'; ask.cancel?.('cancelled'); }
    this.sessions.clear();
    for (const clear of this.pendingClears.values()) if (clear.timer !== undefined) this.clock.clearTimer(clear.timer);
    this.pendingClears.clear();
  }
  note(message) { this.log(message); }
  displayOf(entry) {
    return displayFields(typeof entry.cwd === 'string' ? entry.cwd : '', AGENT, entry.projectName ?? 'Gentle Shell');
  }

  onSessionWaiting(entry) {
    let record = this.sessions.get(entry.key);
    if (!record) {
      // A new waiting episode supersedes any pending clear for this key so the new attention is not cleared.
      this.cancelClear(entry.key);
      record = {
        key: entry.key, info: entry, noticeDelivered: false, noticeAttempts: 0, noticeTimer: undefined, noticePending: false,
        scope: scopeOf(entry), display: this.displayOf(entry), asked: new Map(),
        detail: clean([entry.machineName ?? entry.machine, entry.projectName ?? entry.title ?? entry.session].filter(Boolean).join(' · '), 200) || 'Gentle Shell',
      };
      this.sessions.set(entry.key, record);
    }
    record.info = entry;
    this.sendAttention(entry.key, record);
  }

  // A notice counts as sent only when the island accepted it; otherwise it stays eligible behind its backoff (1..30 s).
  sendAttention(key, record) {
    if (this.stopped || record.noticeDelivered || record.noticePending) return;
    if (record.noticeTimer !== undefined) { this.clock.clearTimer(record.noticeTimer); record.noticeTimer = undefined; }
    record.noticePending = true;
    sendNotice({ ...this.island, clock: this.clock, kind: 'attention', project: record.scope.project,
      sessionId: record.scope.sessionId, title: ATTENTION_TITLE, detail: record.detail, display: record.display,
      cwd: wireCwd(record.info.machine, record.info.cwd), cwdState: this.cwdState })
      .then(result => {
        record.noticePending = false;
        if (result.status === 'sent') {
          record.noticeDelivered = true;
          // Ended (or stop()) while the notice was in flight: the island now holds it, so clear it exactly once.
          if (!this.sessions.has(key)) this.requestClear(key, record.scope);
          return;
        }
        if (result.status !== 'unavailable') return;
        this.note('island unavailable for notice');
        if (this.stopped || this.sessions.get(key) !== record || record.noticeTimer !== undefined) return;
        const delay = BACKOFF_MS[Math.min(record.noticeAttempts, BACKOFF_MS.length - 1)];
        record.noticeAttempts += 1;
        record.noticeTimer = this.clock.setTimer(() => { record.noticeTimer = undefined; this.sendAttention(key, record); }, delay);
      });
  }

  onSessionGone(entry) {
    const record = this.sessions.get(entry.key);
    if (!record) return;
    this.cancelSession(entry.key);
    this.sessions.delete(entry.key);
    if (!record.noticeDelivered) return;
    this.requestClear(entry.key, record.scope);
  }

  // attention_clear for a session that stopped waiting: retried on the same 1..30 s backoff as notices until
  // the island accepts it, dropped once the session waits again or the producer stops. One pending clear per
  // session key, bounded to MAX_PENDING_CLEARS (oldest evicted first).
  requestClear(key, scope) {
    if (this.pendingClears.has(key)) return;
    if (this.pendingClears.size >= MAX_PENDING_CLEARS) {
      const oldest = this.pendingClears.keys().next().value;
      const stale = this.pendingClears.get(oldest);
      if (stale.timer !== undefined) this.clock.clearTimer(stale.timer);
      this.pendingClears.delete(oldest);
    }
    const clear = { key, scope, attempts: 0, timer: undefined };
    this.pendingClears.set(key, clear);
    this.sendClear(clear);
  }

  sendClear(clear) {
    if (this.pendingClears.get(clear.key) !== clear) return;
    sendNotice({ ...this.island, clock: this.clock, kind: 'attention_clear',
      project: clear.scope.project, sessionId: clear.scope.sessionId })
      .then(result => {
        if (this.pendingClears.get(clear.key) !== clear) return;
        if (result.status !== 'unavailable') { this.pendingClears.delete(clear.key); return; }
        this.note('island unavailable for notice');
        if (this.stopped) { this.pendingClears.delete(clear.key); return; }
        if (clear.timer !== undefined) return;
        const delay = BACKOFF_MS[Math.min(clear.attempts, BACKOFF_MS.length - 1)];
        clear.attempts += 1;
        clear.timer = this.clock.setTimer(() => { clear.timer = undefined; this.sendClear(clear); }, delay);
      });
  }

  cancelClear(key) {
    const clear = this.pendingClears.get(key);
    if (!clear) return;
    if (clear.timer !== undefined) this.clock.clearTimer(clear.timer);
    this.pendingClears.delete(key);
  }

  onQuestion(entry, question, stream) {
    const record = this.sessions.get(entry.key);
    if (!record) return;
    const seen = record.asked.get(question.id);
    if (seen) {
      // A snapshot resync on a new connection of the SAME server instance re-binds a pending ask to the
      // live stream epoch; a different instance never inherits the dialog.
      if (stream && seen.stream && seen.identity === stream.identity) seen.stream = stream;
      return; // one question per (session, id)
    }
    if (!record.noticeDelivered) this.sendAttention(entry.key, record);
    const request = islandRequest(question);
    if (request === null) {
      record.asked.set(question.id, { key: entry.key, id: question.id, state: 'done' });
      this.note(`question ${question.id} not offered: its options cannot be told apart; answer it in Gentle Shell`);
      return;
    }
    const ask = { key: entry.key, id: question.id, question, scope: record.scope, display: record.display,
      identity: stream.identity, stream, request, state: 'queued', attempts: 0, timer: undefined, cancel: undefined,
      expiresAt: question.timeout === null ? null : this.clock.now() + question.timeout, expiryTimer: undefined };
    if (ask.expiresAt !== null) ask.expiryTimer = this.clock.setTimer(() => this.onQuestionExpired(ask), question.timeout);
    record.asked.set(question.id, ask);
    this.queue.push(ask);
    this.pump();
  }

  // The dialog's own timeout: after it nothing is posted to Gentle Shell and the question is cleared here
  // (the ask stays in record.asked, state done, so a snapshot resync never re-asks it to the island).
  onQuestionExpired(ask) {
    ask.expiryTimer = undefined;
    if (ask.state === 'done' || ask.state === 'cancelled') return;
    ask.state = 'done';
    if (ask.timer !== undefined) { this.clock.clearTimer(ask.timer); ask.timer = undefined; }
    this.queue = this.queue.filter(entry => entry !== ask);
    if (this.inflight === ask) {
      this.inflight = null;
      ask.cancel?.('expired');
      this.pump();
    }
  }

  onQuestionGone(entry, id) {
    const record = this.sessions.get(entry.key);
    const ask = record?.asked.get(id);
    if (!ask) return;
    record.asked.delete(id);
    if (ask.timer !== undefined) { this.clock.clearTimer(ask.timer); ask.timer = undefined; }
    if (ask.expiryTimer !== undefined) { this.clock.clearTimer(ask.expiryTimer); ask.expiryTimer = undefined; }
    if (ask.state === 'queued' || ask.state === 'retry') { ask.state = 'cancelled'; return; }
    if (ask.state === 'inflight' && this.inflight === ask) {
      ask.state = 'cancelled';
      this.inflight = null;
      ask.cancel?.('cancelled');
      this.pump();
    }
  }

  cancelSession(key) {
    this.queue = this.queue.filter(ask => { if (ask.key !== key) return true; ask.state = 'cancelled'; return false; });
    const record = this.sessions.get(key);
    if (record) {
      if (record.noticeTimer !== undefined) { this.clock.clearTimer(record.noticeTimer); record.noticeTimer = undefined; }
      for (const ask of record.asked.values()) {
        if (ask.timer !== undefined) { this.clock.clearTimer(ask.timer); ask.timer = undefined; }
        if (ask.expiryTimer !== undefined) { this.clock.clearTimer(ask.expiryTimer); ask.expiryTimer = undefined; }
        if (ask.state === 'queued' || ask.state === 'retry') ask.state = 'cancelled';
      }
    }
    if (this.inflight && this.inflight.key === key) {
      const ask = this.inflight;
      ask.state = 'cancelled';
      this.inflight = null;
      ask.cancel?.('cancelled');
      this.pump();
    }
  }

  // The island keeps ONE active question slot: one ask in flight, the rest wait in order (no busy storm).
  pump() {
    if (this.stopped || this.inflight) return;
    let ask;
    while ((ask = this.queue.shift()) && ask.state !== 'queued') { /* skip cancelled entries */ }
    if (!ask) return;
    ask.state = 'inflight';
    this.inflight = ask;
    const handle = askQuestion({ ...this.island, clock: this.clock, project: ask.scope.project,
      sessionId: ask.scope.sessionId, request: ask.request, display: ask.display,
      cwd: wireCwd(ask.question.machine, ask.question.cwd), cwdState: this.cwdState });
    ask.cancel = handle.cancel;
    handle.promise.then(result => this.onAskResult(ask, result));
  }

  onAskResult(ask, result) {
    if (this.inflight === ask) this.inflight = null;
    if (result.status === 'answered') {
      ask.state = 'done';
      this.dispatch(ask, this.answerPayload(ask, result.answer));
    } else if (result.status === 'human_cancelled') {
      ask.state = 'done';
      this.dispatch(ask, this.cancelPayload(ask));
    } else if (result.status === 'unavailable' || result.status === 'busy') {
      this.note(`question ${result.status}`);
      this.requeue(ask);
    } else {
      if (ask.state === 'queued' || ask.state === 'inflight' || ask.state === 'retry') ask.state = 'done';
      if (result.status === 'unsupported_receiver' || result.status === 'protocol_error') this.note(`question ${result.status}`);
    }
    this.pump();
  }

  requeue(ask) {
    const record = this.sessions.get(ask.key);
    if (this.stopped || !record || record.asked.get(ask.id) !== ask) { ask.state = 'cancelled'; return; }
    const delay = BACKOFF_MS[Math.min(ask.attempts, BACKOFF_MS.length - 1)];
    ask.attempts += 1; ask.state = 'retry';
    ask.timer = this.clock.setTimer(() => {
      ask.timer = undefined;
      if (this.stopped || ask.state !== 'retry') return;
      ask.state = 'queued';
      this.queue.push(ask);
      this.pump();
    }, delay);
  }

  // A refusal/unknown/expired outcome drops the question silently: never an error frame, never a re-post.
  dispatch(ask, payload) {
    const meta = { ...(ask.expiresAt === null ? {} : { deadline: ask.expiresAt }), identity: ask.identity, stream: ask.stream };
    for (const handler of this.answerHandlers) {
      try {
        const result = handler(payload, meta);
        if (result && typeof result.then === 'function') {
          result.then(outcome => {
            if (outcome && ['refused', 'unknown', 'expired'].includes(outcome.status)) ask.cancel?.('cancelled');
          }, () => {});
        }
      } catch { /* observer only */ }
    }
  }

  cancelPayload(ask) {
    const question = ask.question;
    return { machine: question.machine, session: question.session, id: question.id,
      kind: question.kind, method: question.method, title: question.title, options: question.options, cancelled: true };
  }

  answerPayload(ask, answer) {
    const question = ask.question;
    const base = { machine: question.machine, session: question.session, id: question.id,
      kind: question.kind, method: question.method, title: question.title, options: question.options };
    if (answer.type === 'text') return { ...base, answer: { type: 'text', text: answer.text } };
    if (question.kind === 'confirm') return { ...base, answer: { type: 'option', value: answer.value, confirmed: answer.value === 'allow' } };
    const index = Number(answer.value.slice(4));
    return { ...base, answer: { type: 'option', value: question.options[index], index } };
  }
}

module.exports = { GsProducer, islandRequest, scopeOf };
