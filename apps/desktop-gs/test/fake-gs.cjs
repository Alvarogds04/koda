'use strict';
// In-process fake Gentle Shell web server (HTTP + SSE) with the shapes of the T1 spike RESULT.md (§3-4).
// Loopback only, port 0; records every request and every POST body (exact bodies) and can script answers:
// success, 200-error refusal, 502, held (timeout) responses and the pending-dialog set snapshots report.
const http = require('node:http');

async function fakeGs(t, { prefix = 'a'.repeat(64), forbid = false, port: listenPort = 0 } = {}) {
  const requests = [], posts = [], scripts = new Map(), held = [], pendingQuestions = new Map();
  const eventsStreams = new Set();
  const sessionStreams = new Map(); // `${machine}/${session}` -> Set(response)
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const removePending = (key, id) => {
    const list = pendingQuestions.get(key);
    if (list) pendingQuestions.set(key, list.filter(question => question.id !== id));
  };
  const onPost = (req, res, url, entry) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { raw += chunk; });
    req.on('error', () => {});
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { body = null; }
      const post = { ...entry, raw, body, aborted: false };
      posts.push(post);
      if (forbid) { json(res, 403, { error: 'phone access answers only its own pages' }); return; }
      const parts = url.pathname.split('/').filter(Boolean);
      const pathname = parts.length === 3 && parts[1] === 'api' && (parts[2] === 'answer' || parts[2] === 'approve')
        ? `/${parts[1]}/${parts[2]}` : null;
      if (parts[0] !== prefix || pathname === null) { json(res, 404, { error: 'not found' }); return; }
      if (!/^application\/json/.test(entry.contentType)) { json(res, 415, { error: 'a request body must be application/json' }); return; }
      const queue = scripts.get(pathname) ?? [];
      const step = queue.length > 0 ? queue.shift() : { status: 200, body: { ok: true }, apply: true };
      if (body && step.apply !== false) removePending(`${body.machine}/${body.session}`, body.id);
      if (step.hold) {
        res.on('close', () => { post.aborted = true; });
        held.push({ res, post });
        return;
      }
      json(res, step.status ?? 200, step.body ?? { ok: true });
    });
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const entry = { method: req.method, url: req.url, pathname: url.pathname, host: req.headers.host ?? '',
      accept: req.headers.accept ?? '', contentType: req.headers['content-type'] ?? '', headers: { ...req.headers } };
    requests.push(entry);
    if (req.method === 'POST') { onPost(req, res, url, entry); return; }
    if (req.method !== 'GET') { json(res, 405, { error: 'a request body must be application/json' }); return; }
    if (forbid) { json(res, 403, { error: 'phone access answers through tailscale serve, to this machine\'s owner' }); return; }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== prefix) { json(res, 404, { error: 'not found' }); return; }
    if (parts.length === 3 && parts[1] === 'api' && (parts[2] === 'events' || parts[2] === 'session')) {
      const sseHeaders = { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'close' };
      if (parts[2] === 'events') {
        res.writeHead(200, sseHeaders); res.flushHeaders();
        eventsStreams.add(res);
        res.on('close', () => eventsStreams.delete(res));
        return;
      }
      const key = `${url.searchParams.get('machine') ?? ''}/${url.searchParams.get('session') ?? ''}`;
      if (!sessionStreams.has(key)) sessionStreams.set(key, new Set());
      res.writeHead(200, sseHeaders); res.flushHeaders();
      sessionStreams.get(key).add(res);
      res.on('close', () => sessionStreams.get(key)?.delete(res));
      // Only when a test configured the pending set: existing read-side tests stay event-driven.
      if (pendingQuestions.has(key)) write(res, 'snapshot', { messages: [], state: { isStreaming: false }, questions: pendingQuestions.get(key) });
      return;
    }
    json(res, 404, { error: 'not found' });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(listenPort, '127.0.0.1', resolve); });
  const port = server.address().port;
  let stopped = false;
  const stop = () => new Promise(resolve => {
    if (stopped) { resolve(); return; }
    stopped = true;
    for (const res of eventsStreams) res.destroy();
    for (const set of sessionStreams.values()) for (const res of set) res.destroy();
    for (const item of held) item.res.destroy();
    server.close(() => resolve());
  });
  t.after(stop);
  return {
    prefix, port, requests, posts, stop,
    baseUrl: `http://127.0.0.1:${port}/${prefix}`,
    eventsConnections: () => requests.filter(r => r.pathname === `/${prefix}/api/events`).length,
    sessionRequests: () => requests.filter(r => r.pathname === `/${prefix}/api/session`),
    hasEvents: () => eventsStreams.size > 0,
    hasSession: key => (sessionStreams.get(key)?.size ?? 0) > 0,
    machines: payload => { for (const res of eventsStreams) write(res, 'machines', payload); },
    session: (machine, session, event, data) => {
      for (const res of sessionStreams.get(`${machine}/${session}`) ?? []) write(res, event, data);
    },
    keepalive: () => { for (const res of eventsStreams) res.write(': keep-alive\n'); },
    closeEvents: () => { for (const res of [...eventsStreams]) res.destroy(); },
    closeSession: (machine, session) => { for (const res of [...(sessionStreams.get(`${machine}/${session}`) ?? [])]) res.destroy(); },
    // T3 controls: script POST responses per '/api/answer' or '/api/approve', set pending dialogs for snapshots.
    script: (pathname, list) => { scripts.set(pathname, [...list]); },
    postsTo: pathname => posts.filter(post => post.pathname === `/${prefix}${pathname}`),
    setQuestions: (machine, session, questions) => { pendingQuestions.set(`${machine}/${session}`, [...questions]); },
    heldCount: () => held.length,
    releaseHeld: (response = { status: 200, body: { ok: true } }) => {
      const next = held.shift();
      if (!next) return false;
      json(next.res, response.status ?? 200, response.body ?? { ok: true });
      return true;
    },
  };
}
module.exports = { fakeGs };
