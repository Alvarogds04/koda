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
// R1-002: a receiver that refuses the unknown `cwd` key (exact key set) is remembered per endpoint until a new socket.
const CWD_GRACE_MS = 60;
const cwdAllowed = (state, endpoint) => !state || state.endpoint !== endpoint || state.accepted !== false;
const rejectCwd = (state, endpoint) => { if (state) { state.endpoint = endpoint; state.accepted = false; } };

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
  let notice;
  if (kind === 'attention') {
    try { notice = normalizeAttention({ title, detail }); } catch { return Promise.resolve({ status: 'invalid_request' }); }
  } else if (kind !== 'attention_clear') return Promise.resolve({ status: 'invalid_request' });
  return new Promise(done => {
    const link = openSocket(opts);
    if (!link) { done({ status: 'unavailable' }); return; }
    const { socket, target, file } = link;
    let stage = 'connect', settled = false, timer, grace, buffer = Buffer.alloc(0);
    const stopTimer = () => { if (timer !== undefined) { clock.clearTimer(timer); timer = undefined; } };
    const finish = (status, last) => {
      if (settled) return;
      settled = true; stopTimer(); clearTimeout(grace);
      done({ status });
      writeLater(socket, last ?? null, clock);
    };
    // A close while a cwd-bearing notice was in flight is a baseline receiver's refusal: resend once without cwd, remember it.
    const lost = status => {
      if (settled) return;
      if (stage !== 'cwd' || retried) { finish(status); return; }
      settled = true; stopTimer(); clearTimeout(grace); rejectCwd(cwdState, target.endpoint);
      sendNotice({ ...opts, kind, project, sessionId, title, detail, display, cwd: null, cwdState, retried: true, clock }).then(done);
    };
    const arm = () => { stopTimer(); timer = clock.setTimer(() => finish('unavailable'), CONNECT_TIMEOUT_MS); };
    const noticeLine = () => {
      const at = clock.now();
      const base = { v: 1, type: kind, project, sessionId, at };
      if (kind === 'attention_clear') return JSON.stringify(base) + '\n';
      const fields = displayOf(display);
      const fits = line => Buffer.byteLength(line) - 1 <= NOTICE_FRAME_BYTES;
      const build = (text, extra) => JSON.stringify({ ...base, id: randomUUID(), title: notice.title, detail: text, ...fields, ...extra }) + '\n';
      // A cwd that does not fit the 512-byte frame is dropped (the folder becomes unknown, never a broken frame).
      const full = build(notice.detail, typeof cwd === 'string' && cwd.length > 0 && cwdAllowed(cwdState, target.endpoint) ? { cwd } : {});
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
    socket.on('error', () => lost('unavailable')); socket.on('close', () => lost('unavailable'));
    socket.on('connect', () => {
      try {
        const after = verifyEndpoint(target.endpoint, target.runtime, { platform: opts.platform });
        if (after.dev !== file.dev || after.ino !== file.ino) throw new Error('Endpoint changed');
      } catch { finish('unavailable'); return; }
      stage = 'ready';
      try { socket.write(JSON.stringify({ v: 1, type: 'hello', project, sessionId, at: clock.now() }) + '\n'); } catch { finish('unavailable'); return; }
      arm();
    });
    socket.on('data', chunk => {
      if (settled) return;
      if (stage === 'cwd') { finish('sent'); return; } // inbound data after a cwd frame: it was not refused
      if (buffer.length + chunk.length > MAX_LINE_BYTES) { finish('unavailable'); return; }
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(10);
      if (end < 0) return;
      const lineBytes = buffer.subarray(0, end);
      let line;
      try { line = new TextDecoder('utf-8', { fatal: true }).decode(lineBytes); } catch { finish('unavailable'); return; }
      if (stage !== 'ready' || line !== READY) { finish('unavailable'); return; }
      stopTimer();
      const payload = noticeLine();
      if (payload === null || !payload.includes('"cwd":')) { finish(payload === null ? 'invalid_request' : 'sent', payload); return; }
      // Accepted frames get no reply: an older receiver's refusal is its close before this brief grace expires.
      stage = 'cwd'; socket.write(payload);
      grace = setTimeout(() => finish('sent'), CWD_GRACE_MS);
    });
  });
}

// One QP/1 question: hello -> questions_hello(1) -> question; answer | question_closed | cancel().
// Returns { promise, cancel(reason) }. The question id is ours (UUID v4); GS's id never goes on the wire.
// `cwd` (T7) is the session's local folder, when the producer validated it; omitted when it does not fit the frame.
function askOnce({ project, sessionId, request, display = {}, cwd, cwdState, clock = REAL_CLOCK, ...opts }) {
  let normalized;
  try { normalized = normalizeRequest(request); } catch { return { promise: Promise.resolve({ status: 'invalid_request' }), cancel() {} }; }
  const id = randomUUID();
  let cancel = () => {};
  const promise = new Promise(done => {
    const link = openSocket(opts);
    if (!link) { done({ status: 'unavailable', id }); return; }
    const { socket, target, file } = link;
    let stage = 'connect', settled = false, timer, buffer = Buffer.alloc(0), sentAt = 0, expiresAt = 0, count = 0, period = Date.now(), carried = false;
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
    const connectionLost = () => finish({ status: carried ? 'cwd_rejected' : stage === 'qready' ? 'unsupported_receiver' : 'unavailable', id, endpoint: target.endpoint });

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
          if (!send(write({ v: 1, type: 'questions_hello', questionVersion: 1, project, sessionId, at: clock.now() }))) { finish({ status: 'unavailable', id }); return; }
          arm(CONNECT_TIMEOUT_MS, () => finish({ status: 'unavailable', id }));
          continue;
        }
        if (stage === 'qready') {
          let ready;
          try { ready = JSON.parse(line); } catch { violation(); return; }
          if (!exact(ready, ['v', 'type', 'questionVersion']) || ready.v !== 1 || ready.type !== 'questions_ready' || ready.questionVersion !== 1) { violation(); return; }
          stopTimer();
          sentAt = clock.now();
          expiresAt = sentAt + normalized.timeoutMs;
          const frame = (
            (typeof cwd === 'string' && cwd.length > 0 && cwdAllowed(cwdState, target.endpoint) && write({ v: 1, type: 'question', questionVersion: 1, project, sessionId, at: sentAt, id, kind: 'question',
              text: normalized.text, options: normalized.options, allowFreeText: normalized.allowFreeText, expiresAt, ...displayOf(display), cwd })) ||
            write({ v: 1, type: 'question', questionVersion: 1, project, sessionId, at: sentAt, id, kind: 'question',
              text: normalized.text, options: normalized.options, allowFreeText: normalized.allowFreeText, expiresAt, ...displayOf(display) }));
          carried = typeof frame === 'string' && frame.includes('"cwd":');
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
  const promise = handle.promise.then(result => result.status !== 'cwd_rejected' ? result
    : (rejectCwd(options.cwdState, result.endpoint), handle = askOnce({ ...options, cwd: null }), reason !== null && handle.cancel(reason), handle.promise));
  return { promise, cancel: r => { reason = r; handle.cancel(r); } };
}

module.exports = { sendNotice, askQuestion, FRAME_BYTES, NOTICE_FRAME_BYTES };
