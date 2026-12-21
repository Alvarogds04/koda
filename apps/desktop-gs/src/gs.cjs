'use strict';
// Gentle Shell read side (RESULT.md §3): loopback SSE client for /<prefix>/api/events (machines) and one
// /<prefix>/api/session?machine=&session= SSE per waiting session. Read-only: every request is a GET.
// The prefix is never logged: every diagnostic goes through redactText.
const http = require('node:http');
const https = require('node:https');
const { normalizeSession, normalizeQuestion, isDialog } = require('./normalize.cjs');
const { redactText } = require('./redact.cjs');

// Reconnect backoff 1, 2, 4, 8, 16, 30 s (capped); reset to the first step after a successful response.
const BACKOFF_MS = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);
// GS sends `: keep-alive` every 15 s; a stream idle longer than this is dropped and reconnected.
const READ_TIMEOUT_MS = 30000;
const MAX_BUFFER_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = 4096;
const REAL_CLOCK = { now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout };

// Hand-rolled SSE parser: `event:`/`data:` lines, multi-line data, `:` comments (keep-alive), LF or CRLF.
class SseParser {
  constructor() { this.buffer = ''; this.event = undefined; this.data = []; }
  push(chunk) {
    this.buffer += chunk;
    const events = [];
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const raw = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') {
        if (this.data.length > 0) events.push({ event: this.event ?? 'message', data: this.data.join('\n') });
        this.event = undefined; this.data = [];
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') this.event = value;
      else if (field === 'data') this.data.push(value);
    }
    return events;
  }
}

const sessionKeyOf = session => `${session.machine}\u0000${session.session}`;

function errorDetail(body) {
  try {
    const value = JSON.parse(body);
    return value !== null && typeof value === 'object' && typeof value.error === 'string' ? value.error : '';
  } catch { return ''; }
}

// 403 without --web-local, 404 (wrong prefix), anything else: fixed, actionable, never naming the prefix.
function failureMessage(label, status, detail) {
  if (status === 403) {
    return `${label}: Gentle Shell refused this local client (HTTP 403${detail ? `: ${detail}` : ''}). ` +
      'Start the Gentle Shell server with --web-local (gentle-shell-server start --web=<port> --web-local); ' +
      'Koda never forges a Tailscale identity header.';
  }
  if (status === 404) {
    return `${label}: Gentle Shell has no such web endpoint (HTTP 404). Check KODA_GS_WEB_URL or the web-prefix in the Gentle Shell state dir.`;
  }
  return `${label}: Gentle Shell web answered HTTP ${status || 'error'}${detail ? ` (${detail})` : ''}.`;
}

class GsSource {
  constructor({ web, handlers = {}, clock = REAL_CLOCK, log = () => {}, readTimeoutMs = READ_TIMEOUT_MS, backoffMs = BACKOFF_MS, refresh = undefined }) {
    Object.assign(this, { web, handlers, clock, log, readTimeoutMs, backoffMs, refresh });
    this.sessions = new Map();
    this.events = undefined;
    this.stopped = true;
    this.lastReport = '';
  }
  report(message) {
    const text = redactText(message, [this.web.prefix]);
    if (text === this.lastReport) return;
    this.lastReport = text;
    this.log(text);
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.events = { attempts: 0, timer: undefined, stream: undefined };
    this.openEvents();
  }
  stop() {
    this.stopped = true;
    this.events?.stream?.destroy();
    if (this.events?.timer !== undefined) this.clock.clearTimer(this.events.timer);
    this.events = undefined;
    for (const entry of this.sessions.values()) {
      entry.sub?.stream?.destroy();
      if (entry.sub?.timer !== undefined) this.clock.clearTimer(entry.sub.timer);
      entry.sub = undefined;
    }
    this.sessions.clear();
  }
  schedule(retry, run) {
    const delay = this.backoffMs[Math.min(retry.attempts, this.backoffMs.length - 1)];
    retry.attempts += 1;
    retry.timer = this.clock.setTimer(() => { retry.timer = undefined; run(); }, delay);
    return delay;
  }

  // Before a connection attempt that carries the prefix, the caller's refresher re-reads the state
  // dir (source='state'), updates this.web in place and resolves false when Gentle Shell is not
  // running: then no request is sent and the caller backs off. Without a refresher (an explicit
  // KODA_GS_WEB_URL) behaviour is unchanged.
  attempt(label, retry, again, connect) {
    if (typeof this.refresh !== 'function') { connect(); return; }
    Promise.resolve(this.refresh()).then(live => {
      if (this.stopped) return;
      if (live) { connect(); return; }
      this.report(`${label}: Gentle Shell is not running in the state dir; not connecting, retrying later`);
      this.schedule(retry, again);
    }, () => {
      if (this.stopped) return;
      this.report(`${label}: Gentle Shell state is unreadable; not connecting, retrying later`);
      this.schedule(retry, again);
    });
  }

  openEvents() {
    const events = this.events;
    if (this.stopped || !events) return;
    this.attempt('events', events, () => this.openEvents(), () => {
      if (this.stopped || this.events !== events) return;
      events.stream = this.requestSse(`/${this.web.prefix}/api/events`, 'events', {
        onOpen: () => { events.attempts = 0; },
        onEvent: (name, data) => { if (name === 'machines') this.handleMachines(data); },
        onClose: () => { if (this.stopped || this.events !== events) return; this.schedule(events, () => this.openEvents()); },
      });
    });
  }

  // One SSE request. `destroy()` closes without reconnecting; any transport end/error calls onClose once.
  // The server identity and connection epoch are captured for THIS connection, so a record keeps the
  // identity of the stream that carried it even after a refresh updated this.web in place.
  requestSse(path, label, { onOpen, onEvent, onClose }) {
    const web = this.web;
    const connection = { identity: web.identity, epoch: 0 };
    const transport = web.protocol === 'https:' ? https : http;
    const parser = new SseParser();
    const headers = { Host: web.hostHeader, Accept: 'text/event-stream' };
    let request, settled = false, idle;
    const clearIdle = () => { if (idle !== undefined) { this.clock.clearTimer(idle); idle = undefined; } };
    const finish = notify => {
      if (settled) return;
      settled = true; clearIdle();
      try { request?.destroy(); } catch { /* already gone */ }
      if (notify) onClose();
    };
    const arm = () => {
      clearIdle();
      idle = this.clock.setTimer(() => {
        this.report(`${label}: Gentle Shell stopped sending (read timeout after ${this.readTimeoutMs} ms); reconnecting`);
        finish(true);
      }, this.readTimeoutMs);
    };
    const onResponse = response => {
      if (response.statusCode !== 200) {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { if (body.length < MAX_BODY_BYTES) body += chunk.slice(0, MAX_BODY_BYTES - body.length); });
        response.on('end', () => { this.report(failureMessage(label, response.statusCode, errorDetail(body))); finish(true); });
        response.on('error', () => finish(true));
        response.on('close', () => finish(true));
        return;
      }
      onOpen(connection); arm();
      response.setEncoding('utf8');
      response.on('data', chunk => {
        if (settled) return;
        if (parser.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
          this.report(`${label}: Gentle Shell sent an oversized SSE stream; reconnecting`);
          finish(true); return;
        }
        arm();
        for (const event of parser.push(chunk)) {
          let data;
          try { data = JSON.parse(event.data); } catch { continue; } // malformed payload: ignored
          onEvent(event.event, data, connection);
        }
      });
      response.on('end', () => finish(true));
      response.on('error', () => finish(true));
      response.on('close', () => finish(true));
    };
    try {
      request = transport.request({ protocol: web.protocol, hostname: web.hostname, port: web.port, path, method: 'GET', headers, agent: false }, onResponse);
    } catch {
      this.report(failureMessage(label, 0, ''));
      finish(false);
      return { destroy() {} };
    }
    request.on('error', () => finish(true));
    request.end();
    return { destroy: () => finish(false) };
  }

  handleMachines(payload) {
    if (!Array.isArray(payload)) return;
    const waiting = new Set();
    for (const machine of payload) {
      if (machine === null || typeof machine !== 'object' || !Array.isArray(machine.sessions)) continue;
      for (const raw of machine.sessions) {
        if (raw === null || typeof raw !== 'object' || typeof raw.id !== 'string' || raw.id.length === 0) continue;
        const session = normalizeSession(machine, raw);
        const key = sessionKeyOf(session);
        if (session.state !== 'waiting') continue;
        waiting.add(key);
        const entry = this.sessions.get(key);
        if (entry) { Object.assign(entry, session); continue; }
        const created = { ...session, key, questions: new Map(), sub: undefined };
        this.sessions.set(key, created);
        this.handlers.sessionWaiting?.(created);
        this.subscribe(created);
      }
    }
    for (const [key, entry] of [...this.sessions]) if (!waiting.has(key)) this.dropSession(entry);
  }

  dropSession(entry) {
    if (entry.sub !== undefined && !entry.sub.ended) entry.sub.ended = true;
    entry.sub?.stream?.destroy();
    if (entry.sub?.timer !== undefined) this.clock.clearTimer(entry.sub.timer);
    entry.sub = undefined;
    if (this.sessions.get(entry.key) === entry) this.sessions.delete(entry.key);
    this.handlers.sessionGone?.(entry);
  }

  subscribe(entry) {
    if (entry.sub) return;
    const sub = { attempts: 0, timer: undefined, stream: undefined, ended: false, epoch: 0, connected: false };
    entry.sub = sub;
    const active = () => !this.stopped && !sub.ended && entry.sub === sub && this.sessions.get(entry.key) === entry;
    const open = () => {
      if (!active()) return;
      this.attempt('session', sub, open, () => {
        if (!active()) return;
        const query = `machine=${encodeURIComponent(entry.machine)}&session=${encodeURIComponent(entry.session)}`;
        sub.stream = this.requestSse(`/${this.web.prefix}/api/session?${query}`, 'session', {
          onOpen: connection => { sub.attempts = 0; sub.epoch += 1; sub.connected = true; connection.epoch = sub.epoch; },
          onEvent: (name, data, connection) => this.handleSessionEvent(entry, sub, name, data, connection),
          onClose: () => { sub.connected = false; if (this.stopped || sub.ended || entry.sub !== sub) return; this.schedule(sub, open); },
        });
      });
    };
    open();
  }

  handleSessionEvent(entry, sub, name, data, connection) {
    if (sub.ended || entry.sub !== sub) return;
    const payload = data !== null && typeof data === 'object' ? data : {};
    const stream = { identity: connection.identity, epoch: connection.epoch,
      live: () => !this.stopped && !sub.ended && sub.connected && sub.epoch === connection.epoch };
    if (name === 'snapshot') {
      // Always resync from snapshot: replace the session's pending set, never duplicate a question id.
      const next = new Map();
      if (Array.isArray(payload.questions)) {
        for (const record of payload.questions) if (isDialog(record)) next.set(record.id, normalizeQuestion(entry, record));
      }
      for (const id of [...entry.questions.keys()]) if (!next.has(id)) this.questionGone(entry, id);
      for (const [id, question] of next) this.question(entry, question, stream);
    } else if (name === 'record') {
      if (isDialog(data) && !entry.questions.has(data.id)) this.question(entry, normalizeQuestion(entry, data), stream);
    } else if (name === 'resolved') {
      if (typeof payload.id === 'string' && entry.questions.has(payload.id)) this.questionGone(entry, payload.id);
    } else if (name === 'ended') {
      for (const id of [...entry.questions.keys()]) this.questionGone(entry, id);
      sub.ended = true;
      sub.stream?.destroy();
      this.dropSession(entry);
    }
  }

  question(entry, question, stream) {
    entry.questions.set(question.id, question);
    this.handlers.question?.(entry, question, stream);
  }
  questionGone(entry, id) {
    entry.questions.delete(id);
    this.handlers.questionGone?.(entry, id);
  }
}

module.exports = { GsSource, SseParser, BACKOFF_MS, READ_TIMEOUT_MS };
