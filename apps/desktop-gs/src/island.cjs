'use strict';
// QP/1 island sender for the long-lived Gentle Shell producer. It reuses the existing producer plumbing
// (apps/desktop-harness identity/config/security and its request/attention validators) and adds what a
// daemon needs beyond the short-lived IslandClient: an ask that can be cancelled (question_cancel) when
// Gentle Shell resolves the dialog elsewhere, and a project hash that also works for remote sessions.
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { verifyEndpoint } = require('../../desktop-harness/src/security.cjs');
const { createWindowsConnection } = require('../../desktop-harness/src/windows-transport.cjs');
const { normalizeRequest, normalizeAttention } = require('../../desktop-harness/src/client.cjs');

const FRAME_BYTES = 4096, NOTICE_FRAME_BYTES = 512, INBOUND_BYTES = 32768, MAX_LINE_BYTES = 4096;
const MAX_FRAMES_PER_MIN = 120, CONNECT_TIMEOUT_MS = 3000, CLOCK_SKEW_MS = 1000, FRESH_MS = 15000;
const READY = '{"v":1,"type":"ready"}';
const REAL_CLOCK = { now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const displayOf = display => display && typeof display.projectName === 'string' && typeof display.agent === 'string'
  ? { projectName: display.projectName, agent: display.agent } : {};
// R1-002: the `cwd` capability is negotiated, never guessed. The producer opts in with `"cwd":1` in its
// `hello` (notice lane) or `questions_hello` (question lane); the receiver grants it with `"cwd":true` in its ready
// reply. An old receiver refuses the unknown opt-in key and closes the socket, so the producer reconnects ONCE with
// the baseline handshake and remembers the resolved socket path as cwd-less until a new endpoint appears.
const asksCwd = (state, endpoint) => state?.endpoint !== endpoint || state.supported !== false;
const noCwd = (state, endpoint) => { if (state) { state.endpoint = endpoint; state.supported = false; } };
// The ready reply: baseline `ready`, or `ready` with `"cwd":true` when the opt-in was granted.
const readyKind = line => {
  if (line === READY) return 'baseline';
  try {
    const m = JSON.parse(line);
    return object(m) && exact(m, ['v', 'type', 'cwd']) && m.v === 1 && m.type === 'ready' && m.cwd === true ? 'cwd' : null;
  } catch { return null; }
};

// The island endpoint, re-resolved on every attempt (a restart binds a new p-XXXXXX/s).
function openSocket({ resolve, platform = process.platform, open }) {
  let target;
  try { target = typeof resolve === 'function' ? resolve() : undefined; } catch { target = undefined; }
  if (!target || typeof target.endpoint !== 'string' || typeof target.runtime !== 'string') return undefined;
  let file;
  try { file = verifyEndpoint(target.endpoint, target.runtime, { platform }); } catch { return undefined; }
  const connect = open ?? (platform === 'win32' ? createWindowsConnection : net.createConnection);
  let socket;
  try { socket = connect(target.endpoint); } catch { return undefined; }
  return { socket, target, file };
}

function writeLater(socket, line, clock) {
  const destroy = () => { try { socket.destroy(); } catch { /* already gone */ } };
  if (line === null) { destroy(); return; }
  const backstop = setTimeout(destroy, 500);
  if (typeof backstop.unref === 'function') backstop.unref();
  try { socket.write(line, () => { clearTimeout(backstop); destroy(); }); } catch { clearTimeout(backstop); destroy(); }
}

// One HELLO -> READY -> notice frame (attention | attention_clear), then close (same shape as IslandClient notices).
// `cwd` (T7) is the session's local folder when the producer validated it: the island opens it in Gentle Shell Desktop.
function sendNotice({ kind, project, sessionId, title, detail, display = {}, cwd, cwdState, retried = false, clock = REAL_CLOCK, ...opts }) {
  // (retried: the one baseline reconnect after an old receiver refused the opt-in hello.)
  let notice;
  if (kind === 'attention') {
    try { notice = normalizeAttention({ title, detail }); } catch { return Promise.resolve({ status: 'invalid_request' }); }
  } else if (kind !== 'attention_clear') return Promise.resolve({ status: 'invalid_request' });
  return new Promise(done => {
    const link = openSocket(opts);
    if (!link) { done({ status: 'unavailable' }); return; }
    const { socket, target, file } = link;
    let stage = 'connect', settled = false, timer, buffer = Buffer.alloc(0);
    const wantCwd = !retried && kind === 'attention' && typeof cwd === 'string' && cwd.length > 0 && asksCwd(cwdState, target.endpoint);
    const stopTimer = () => { if (timer !== undefined) { clock.clearTimer(timer); timer = undefined; } };
    const finish = (status, last) => {
      if (settled) return;
      settled = true; stopTimer();
      done({ status });
      writeLater(socket, last ?? null, clock);
    };
    // A close before any ready reply to the opt-in hello is an old receiver's refusal: reconnect ONCE baseline.
    const lost = () => {
      if (settled) return;
      if (stage !== 'ready' || !wantCwd || retried) { finish('unavailable'); return; }
      settled = true; stopTimer();
      sendNotice({ ...opts, kind, project, sessionId, title, detail, display, cwd: null, cwdState, retried: true, clock }).then(done);
    };
    const arm = (ms = CONNECT_TIMEOUT_MS) => { stopTimer(); timer = clock.setTimer(() => finish('unavailable'), ms); };
    const noticeLine = granted => {
      const at = clock.now();
      const base = { v: 1, type: kind, project, sessionId, at };
      if (kind === 'attention_clear') return JSON.stringify(base) + '\n';
      const fields = displayOf(display);
      const fits = line => Buffer.byteLength(line) - 1 <= NOTICE_FRAME_BYTES;
      const build = (text, extra) => JSON.stringify({ ...base, id: randomUUID(), title: notice.title, detail: text, ...fields, ...extra }) + '\n';
      // A cwd that does not fit the 512-byte frame is dropped (the folder becomes unknown, never a broken frame).
      const full = build(notice.detail, granted ? { cwd } : {});
      if (fits(full)) return full;
      const plain = build(notice.detail, {});
      if (fits(plain)) return plain;
      const chars = [...notice.detail];
      for (let end = chars.length - 1; end >= 1; end--) {
        const line = build(chars.slice(0, end).join('').trimEnd(), {});
        if (fits(line)) return line;
      }
      return null;
    };
    socket.on('error', lost); socket.on('close', lost);
    socket.on('connect', () => {
      try {
        const after = verifyEndpoint(target.endpoint, target.runtime, { platform: opts.platform });
        if (after.dev !== file.dev || after.ino !== file.ino) throw new Error('Endpoint changed');
      } catch { finish('unavailable'); return; }
      stage = 'ready';
      try { socket.write(JSON.stringify({ v: 1, type: 'hello', project, sessionId, at: clock.now(), ...(wantCwd ? { cwd: 1 } : {}) }) + '\n'); } catch { finish('unavailable'); return; }
      arm();
    });
    socket.on('data', chunk => {
      if (settled || stage !== 'ready') { if (!settled) finish('unavailable'); return; }
      if (buffer.length + chunk.length > MAX_LINE_BYTES) { finish('unavailable'); return; }
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(10);
      if (end < 0) return;
      const lineBytes = buffer.subarray(0, end);
      let line;
      try { line = new TextDecoder('utf-8', { fatal: true }).decode(lineBytes); } catch { finish('unavailable'); return; }
      const granted = readyKind(line);
      if (!granted) { finish('unavailable'); return; }
      stopTimer();
      if (retried) noCwd(cwdState, target.endpoint);
      const payload = noticeLine(granted === 'cwd');
      if (payload === null) { finish('invalid_request'); return; }
      // `sent` only once the write callback succeeds on a live connection: a receiver that dies right after
      // READY must surface `unavailable` so the producer retries instead of dropping the notice.
      try {
        socket.write(payload, error => {
          if (settled) return;
          if (error || socket.destroyed || socket.errored) { finish('unavailable'); return; }
          finish('sent');
        });
      } catch { finish('unavailable'); return; }
      if (!settled) arm(500);
    });
  });
}

// One QP/1 question: hello -> questions_hello(1) -> question; answer | question_closed | cancel().
// Returns { promise, cancel(reason) }. The question id is ours (UUID v4); GS's id never goes on the wire.
// `cwd` (T7) is the session's local folder, when the producer validated it; omitted when it does not fit the frame.
function askOnce({ project, sessionId, request, display = {}, cwd, cwdState, retried = false, clock = REAL_CLOCK, ...opts }) {
  let normalized;
  try { normalized = normalizeRequest(request); } catch { return { promise: Promise.resolve({ status: 'invalid_request' }), cancel() {} }; }
  const id = randomUUID();
  let cancel = () => {};
  const promise = new Promise(done => {
    const link = openSocket(opts);
    if (!link) { done({ status: 'unavailable', id }); return; }
    const { socket, target, file } = link;
    let stage = 'connect', settled = false, timer, buffer = Buffer.alloc(0), sentAt = 0, expiresAt = 0, count = 0, period = Date.now();
    const wantCwd = !retried && typeof cwd === 'string' && cwd.length > 0 && asksCwd(cwdState, target.endpoint);
    const stopTimer = () => { if (timer !== undefined) { clock.clearTimer(timer); timer = undefined; } };
    const arm = (ms, onTimeout) => { stopTimer(); timer = clock.setTimer(() => { timer = undefined; onTimeout(); }, ms); };
    const write = (value, cap = FRAME_BYTES) => {
      if (socket.destroyed) return null;
      const body = JSON.stringify(value);
      return Buffer.byteLength(body) > cap ? null : body + '\n';
    };
    const send = line => {
      if (line === null) return false;
      try { socket.write(line); return true; } catch { return false; }
    };
    const finish = (result, last) => {
      if (settled) return;
      settled = true; stopTimer();
      done(result);
      writeLater(socket, last ?? null, clock);
    };
    const cancelFrame = reason => write({ v: 1, type: 'question_cancel', questionVersion: 1, project, sessionId, at: clock.now(), id, reason });
    const resolvedFrame = status => write({ v: 1, type: 'question_resolved', questionVersion: 1, project, sessionId, at: clock.now(), id, status });
    const violation = () => finish({ status: 'protocol_error', id }, stage === 'wait' ? cancelFrame('cancelled') : null);
    cancel = reason => {
      if (settled) return;
      const last = stage === 'wait' ? cancelFrame(reason === 'expired' ? 'expired' : 'cancelled') : null;
      finish({ status: reason === 'expired' ? 'expired' : 'cancelled', id }, last);
    };
    const connectionLost = () => finish({ status: wantCwd && !retried && stage === 'qready' ? 'cwd_handshake_refused' : stage === 'qready' ? 'unsupported_receiver' : 'unavailable', id, endpoint: target.endpoint });

    const receive = line => {
      let message;
      try { message = JSON.parse(line); } catch { violation(); return; }
      const now = clock.now();
      if (!object(message) || message.v !== 1 || message.questionVersion !== 1 || message.project !== project ||
          message.sessionId !== sessionId || message.id !== id || typeof message.source !== 'string') { violation(); return; }
      if (!Number.isSafeInteger(message.at) || message.at < sentAt - CLOCK_SKEW_MS || message.at > now + CLOCK_SKEW_MS || message.at < now - FRESH_MS) { violation(); return; }
      if (now >= expiresAt) { finish({ status: 'expired', id }, cancelFrame('expired')); return; }
      const base = ['v', 'type', 'questionVersion', 'project', 'sessionId', 'at', 'id', 'source'];
      if (message.type === 'question_closed') {
        if (!exact(message, [...base, 'reason']) || !['human', 'system'].includes(message.source) ||
            !['cancelled', 'busy'].includes(message.reason) || (message.source === 'human' && message.reason !== 'cancelled')) { violation(); return; }
        if (message.source === 'human') finish({ status: 'human_cancelled', id }, resolvedFrame('human_cancelled'));
        else finish({ status: message.reason, id });
        return;
      }
      if (message.type !== 'answer' || !exact(message, [...base, 'answer']) || message.source !== 'human') { violation(); return; }
      const answer = message.answer;
      let valid;
      if (exact(answer, ['type', 'value']) && answer.type === 'option' && normalized.options.some(option => option.value === answer.value)) {
        valid = { type: 'option', value: answer.value };
      } else if (exact(answer, ['type', 'text']) && answer.type === 'text' && normalized.allowFreeText &&
          typeof answer.text === 'string' && answer.text.trim().length > 0 && [...answer.text].length <= 2000 &&
          !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(answer.text)) {
        valid = { type: 'text', text: answer.text };
      } else { violation(); return; }
      finish({ status: 'answered', id, answer: valid }, resolvedFrame('answered'));
    };

    socket.on('error', connectionLost);
    socket.on('close', () => { if (!settled) connectionLost(); });
    socket.on('connect', () => {
      try {
        const after = verifyEndpoint(target.endpoint, target.runtime, { platform: opts.platform });
        if (after.dev !== file.dev || after.ino !== file.ino) throw new Error('Endpoint changed');
      } catch { finish({ status: 'unavailable', id }); return; }
      if (!send(write({ v: 1, type: 'hello', project, sessionId, at: clock.now() }, 512))) { finish({ status: 'unavailable', id }); return; }
      arm(CONNECT_TIMEOUT_MS, () => finish({ status: 'unavailable', id }));
    });
    socket.on('data', chunk => {
      if (settled) return;
      if (buffer.length + chunk.length > INBOUND_BYTES) { violation(); return; }
      buffer = Buffer.concat([buffer, chunk]);
      let end;
      while (!settled && (end = buffer.indexOf(10)) >= 0) {
        const lineBytes = buffer.subarray(0, end);
        buffer = buffer.subarray(end + 1);
        if (Date.now() - period >= 60000) { count = 0; period = Date.now(); }
        if (++count > MAX_FRAMES_PER_MIN || lineBytes.length > MAX_LINE_BYTES) { violation(); return; }
        let line;
        try { line = new TextDecoder('utf-8', { fatal: true }).decode(lineBytes); } catch { violation(); return; }
        if (stage === 'connect') {
          if (line !== READY) { violation(); return; }
          stopTimer();
          stage = 'qready';
          if (!send(write({ v: 1, type: 'questions_hello', questionVersion: 1, project, sessionId, at: clock.now(), ...(wantCwd ? { cwd: 1 } : {}) }))) { finish({ status: 'unavailable', id }); return; }
          arm(CONNECT_TIMEOUT_MS, () => finish({ status: 'unavailable', id }));
          continue;
        }
        if (stage === 'qready') {
          let ready;
          try { ready = JSON.parse(line); } catch { violation(); return; }
          const plain = exact(ready, ['v', 'type', 'questionVersion']);
          const granted = wantCwd && exact(ready, ['v', 'type', 'questionVersion', 'cwd']) && ready.cwd === true;
          if (!(plain || granted) || ready.v !== 1 || ready.type !== 'questions_ready' || ready.questionVersion !== 1) { violation(); return; }
          stopTimer();
          if (retried && plain) noCwd(cwdState, target.endpoint);
          sentAt = clock.now();
          expiresAt = sentAt + normalized.timeoutMs;
          const frame = (
            (granted && write({ v: 1, type: 'question', questionVersion: 1, project, sessionId, at: sentAt, id, kind: 'question',
              text: normalized.text, options: normalized.options, allowFreeText: normalized.allowFreeText, expiresAt, ...displayOf(display), cwd })) ||
            write({ v: 1, type: 'question', questionVersion: 1, project, sessionId, at: sentAt, id, kind: 'question',
              text: normalized.text, options: normalized.options, allowFreeText: normalized.allowFreeText, expiresAt, ...displayOf(display) }));
          if (!send(frame)) { finish({ status: 'unavailable', id }); return; }
          stage = 'wait';
          arm(normalized.timeoutMs, () => { if (!settled) finish({ status: 'expired', id }, cancelFrame('expired')); });
          continue;
        }
        receive(line);
      }
    });
  });
  return { promise, cancel: reason => cancel(reason) };
}

function askQuestion(options) {
  let reason = null, handle = askOnce(options);
  const promise = handle.promise.then(result => result.status !== 'cwd_handshake_refused' ? result
    : (handle = askOnce({ ...options, cwd: null, retried: true }), reason !== null && handle.cancel(reason), handle.promise));
  return { promise, cancel: r => { reason = r; handle.cancel(r); } };
}

module.exports = { sendNotice, askQuestion, FRAME_BYTES, NOTICE_FRAME_BYTES };
