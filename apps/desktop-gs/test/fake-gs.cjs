'use strict';
// In-process fake Gentle Shell web server (HTTP + SSE) with the shapes of the T1 spike RESULT.md (§3-4).
// Loopback only, port 0; records every request (method, path, Host) so tests can prove read-only behaviour.
const http = require('node:http');

async function fakeGs(t, { prefix = 'a'.repeat(64), forbid = false } = {}) {
  const requests = [];
  const eventsStreams = new Set();
  const sessionStreams = new Map(); // `${machine}/${session}` -> Set(response)
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, url: req.url, pathname: url.pathname, host: req.headers.host ?? '', accept: req.headers.accept ?? '' });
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
      return;
    }
    json(res, 404, { error: 'not found' });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  t.after(() => new Promise(resolve => {
    for (const res of eventsStreams) res.destroy();
    for (const set of sessionStreams.values()) for (const res of set) res.destroy();
    server.close(resolve);
  }));
  const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  return {
    prefix, port, requests,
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
  };
}
module.exports = { fakeGs };
