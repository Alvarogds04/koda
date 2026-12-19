'use strict';
// Gentle Shell answer side (RESULT.md §4): POST /<prefix>/api/answer and /<prefix>/api/approve over loopback.
// Same auth as the read side: Host 127.0.0.1:<port>, application/json, never a forged Tailscale header and never
// the prefix in a log line. Success is ONLY HTTP 200 {"ok":true}; HTTP 200 {"error":...} is a refusal.
const http = require('node:http');
const https = require('node:https');
const { SseParser } = require('./gs.cjs');
const { redactText } = require('./redact.cjs');

const ANSWER_PATH = '/api/answer', APPROVE_PATH = '/api/approve';
const POST_TIMEOUT_MS = 10000, SNAPSHOT_TIMEOUT_MS = 10000;
const RETRY_BACKOFF_MS = Object.freeze([1000, 2000]);
const MAX_BODY_BYTES = 4096;
const REAL_CLOCK = { now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout };

// Island answer payload -> exact GS request from RESULT.md §4: confirm -> /api/approve {confirmed};
// select (incl. GS permission Allow/Deny selects) -> /api/answer {value: <exact option>}; input/editor ->
// /api/answer {value: <text>}; cancel -> /api/answer {cancelled: true}.
function buildRequest(payload) {
  const base = { machine: payload.machine, session: payload.session, id: payload.id };
  if (payload.cancelled === true) return { pathname: ANSWER_PATH, body: { ...base, cancelled: true } };
  const answer = payload.answer;
  if (answer === null || typeof answer !== 'object') return null;
  if (payload.method === 'confirm') {
    const confirmed = typeof answer.confirmed === 'boolean' ? answer.confirmed : answer.value === 'allow';
    return { pathname: APPROVE_PATH, body: { ...base, confirmed } };
  }
  if (answer.type === 'option' && Array.isArray(payload.options) && payload.options.includes(answer.value)) {
    return { pathname: ANSWER_PATH, body: { ...base, value: answer.value } };
  }
  if (answer.type === 'text' && typeof answer.text === 'string') {
    return { pathname: ANSWER_PATH, body: { ...base, value: answer.text } };
  }
  return null;
}

const parseJson = text => {
  try { const value = JSON.parse(text); return value !== null && typeof value === 'object' ? value : null; } catch { return null; }
};
const errorText = value => (value !== null && typeof value.error === 'string' ? value.error : '');
const wait = (clock, ms) => new Promise(resolve => { clock.setTimer(resolve, ms); });

class GsAnswerer {
  constructor({ web, clock = REAL_CLOCK, log = () => {}, postTimeoutMs = POST_TIMEOUT_MS,
    snapshotTimeoutMs = SNAPSHOT_TIMEOUT_MS, retryBackoffMs = RETRY_BACKOFF_MS, refresh = undefined }) {
    Object.assign(this, { web, clock, log, postTimeoutMs, snapshotTimeoutMs, retryBackoffMs, refresh });
    this.queues = new Map();
    this.seen = new Set();
  }
  report(message) { this.log(redactText(message, [this.web.prefix])); }

  // Serialized per machine+session (one answer in flight); a repeated question id is never posted again.
  // Posted keys are never evicted: a fixed cap let a long-running producer POST a repeated id again.
  handle(payload, meta = {}) {
    const request = buildRequest(payload);
    if (request === null) {
      this.report(`answer for ${payload?.id} dropped: not a Gentle Shell answer`);
      return Promise.resolve({ status: 'refused' });
    }
    const key = `${payload.machine}\u0000${payload.session}\u0000${payload.id}`;
    if (this.seen.has(key)) return Promise.resolve({ status: 'duplicate' });
    this.seen.add(key);
    const sessionKey = `${payload.machine}\u0000${payload.session}`;
    const previous = this.queues.get(sessionKey) ?? Promise.resolve();
    // The Gentle Shell server instance that asked the dialog (recorded by the producer at first sight).
    const identity = meta?.identity ?? this.web.identity;
    const run = previous.then(() => this.deliver(payload, request, meta, identity), () => this.deliver(payload, request, meta, identity));
    const tail = run.then(outcome => outcome, () => ({ status: 'unknown' }));
    this.queues.set(sessionKey, tail);
    tail.then(() => { if (this.queues.get(sessionKey) === tail) this.queues.delete(sessionKey); });
    return run;
  }

  // refresh() returns the CURRENT web config + server instance identity, or null/false when not running.
  async live() {
    if (typeof this.refresh !== 'function') return this.web.identity;
    try { const next = await this.refresh(); return next ? (next.identity ?? this.web.identity) : null; } catch { return null; }
  }

  // State-dir mode: refresh() re-reads the instance identity (`state:<port>:<ino>:<ctime>`) before every
  // request, so a dropped or reconnected stream alone never refuses; the identity check in deliver()
  // (never the epoch) decides and a match continues through the pause/retry/recovery path. Explicit-URL
  // mode: the recorded identity is address-only (`env:<protocol>//<hostHeader>`), so the live session
  // stream is the only proof the POST reaches the same instance. Accepted limit R1-001 (README): that
  // proof cannot cover the check-to-POST window or port reuse, acceptable for a single-user loopback tool.
  lostStream(payload, meta, recorded) {
    if (typeof this.refresh === 'function' && typeof recorded === 'string' && recorded.startsWith('state:')) return false;
    if (meta?.stream === undefined || meta.stream.live()) return false;
    this.report(`answer for ${payload.id} refused: the Gentle Shell session stream that carried the dialog dropped or reconnected; not sent`);
    return true;
  }

  expired(payload, meta) {
    if (!Number.isSafeInteger(meta?.deadline) || this.clock.now() < meta.deadline) return false;
    this.report(`answer for ${payload.id} arrived after the dialog expired; not sent`);
    return true;
  }

  // The answer stays pending: one redacted diagnostic line, then wait one backoff step (capped).
  async pause(payload, probes) {
    if (probes === 0) this.report(`answer for ${payload.id}: Gentle Shell is not running; not sent yet`);
    await wait(this.clock, this.retryBackoffMs[Math.min(probes, this.retryBackoffMs.length - 1)]);
  }

  async deliver(payload, request, meta, recorded) {
    let attempt = 0, probes = 0, unknown = null;
    for (;;) {
      if (Number.isSafeInteger(meta?.deadline) && this.clock.now() >= meta.deadline) {
        this.report(`answer for ${payload.id} arrived after the dialog expired; not sent`);
        return { status: 'expired' };
      }
      if (this.lostStream(payload, meta, recorded)) return { status: 'refused' };
      const current = await this.live();
      if (this.expired(payload, meta)) return { status: 'expired' };
      if (this.lostStream(payload, meta, recorded)) return { status: 'refused' };
      if (current === null) {
        await this.pause(payload, probes);
        probes += 1;
        continue;
      }
      if (current !== recorded) {
        this.report(`answer for ${payload.id} refused: Gentle Shell is a new server instance; not sent`);
        return { status: 'refused' };
      }
      if (unknown !== null) {
        const pending = await this.stillPending(payload);
        if (this.expired(payload, meta)) return { status: 'expired' };
        if (pending === false) {
          this.report(`answer for ${payload.id}: Gentle Shell answered ${unknown} but the dialog is gone; treated as answered`);
          return { status: 'answered' };
        }
        if (pending === null || attempt >= this.retryBackoffMs.length) {
          this.report(`answer for ${payload.id}: outcome unknown (${unknown}); not retrying`);
          return { status: 'unknown' };
        }
        await wait(this.clock, this.retryBackoffMs[attempt]);
        attempt += 1;
        unknown = null;
        continue;
      }
      const outcome = await this.post(request);
      if (outcome.status === 'applied') return { status: 'applied' };
      if (outcome.status === 'refused') {
        this.report(`answer for ${payload.id} refused by Gentle Shell (HTTP ${outcome.http}` +
          `${outcome.detail ? `: ${outcome.detail}` : ''}); question dropped`);
        return { status: 'refused' };
      }
      unknown = outcome.reason;
    }
  }

  post(request) {
    const web = this.web, transport = web.protocol === 'https:' ? https : http;
    const body = JSON.stringify(request.body);
    const headers = { Host: web.hostHeader, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
    return new Promise(resolve => {
      let settled = false, timer, req;
      const finish = result => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) this.clock.clearTimer(timer);
        resolve(result);
      };
      const onResponse = res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { if (text.length < MAX_BODY_BYTES) text += chunk.slice(0, MAX_BODY_BYTES - text.length); });
        res.on('end', () => {
          const value = parseJson(text);
          if (res.statusCode === 200) {
            if (value !== null && value.ok === true) { finish({ status: 'applied' }); return; }
            finish({ status: 'refused', http: 200, detail: errorText(value) });
            return;
          }
          if (res.statusCode === 502) { finish({ status: 'unknown', reason: 'HTTP 502' }); return; }
          finish({ status: 'refused', http: res.statusCode, detail: errorText(value) });
        });
        res.on('error', () => finish({ status: 'unknown', reason: 'response error' }));
        res.on('aborted', () => finish({ status: 'unknown', reason: 'response aborted' }));
      };
      try {
        req = transport.request({ protocol: web.protocol, hostname: web.hostname, port: web.port,
          path: `/${web.prefix}${request.pathname}`, method: 'POST', headers, agent: false }, onResponse);
      } catch { finish({ status: 'unknown', reason: 'request error' }); return; }
      req.on('error', () => finish({ status: 'unknown', reason: 'transport error' }));
      timer = this.clock.setTimer(() => {
        finish({ status: 'unknown', reason: 'timeout' });
        try { req.destroy(); } catch { /* already gone */ }
      }, this.postTimeoutMs);
      req.end(body);
    });
  }

  // True when the dialog is still in the /api/session snapshot, false when it is gone, null when unreadable.
  stillPending(payload) {
    const web = this.web, transport = web.protocol === 'https:' ? https : http;
    const query = `machine=${encodeURIComponent(payload.machine)}&session=${encodeURIComponent(payload.session)}`;
    return new Promise(resolve => {
      const parser = new SseParser();
      let settled = false, timer, req;
      const finish = value => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) this.clock.clearTimer(timer);
        try { req?.destroy(); } catch { /* already gone */ }
        resolve(value);
      };
      const onResponse = res => {
        if (res.statusCode !== 200) { res.resume(); finish(null); return; }
        res.setEncoding('utf8');
        res.on('data', chunk => {
          if (settled) return;
          for (const event of parser.push(chunk)) {
            if (event.event !== 'snapshot') continue;
            const value = parseJson(event.data);
            if (value === null || !Array.isArray(value.questions)) { finish(null); return; }
            finish(value.questions.some(question => question !== null && typeof question === 'object' && question.id === payload.id));
            return;
          }
        });
        res.on('end', () => finish(null));
        res.on('error', () => finish(null));
      };
      try {
        req = transport.request({ protocol: web.protocol, hostname: web.hostname, port: web.port,
          path: `/${web.prefix}/api/session?${query}`, method: 'GET',
          headers: { Host: web.hostHeader, Accept: 'text/event-stream' }, agent: false }, onResponse);
      } catch { finish(null); return; }
      req.on('error', () => finish(null));
      timer = this.clock.setTimer(() => finish(null), this.snapshotTimeoutMs);
      req.end();
    });
  }
}

module.exports = { GsAnswerer, buildRequest, ANSWER_PATH, APPROVE_PATH, POST_TIMEOUT_MS, SNAPSHOT_TIMEOUT_MS, RETRY_BACKOFF_MS };
