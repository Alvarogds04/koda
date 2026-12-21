'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { GsSource, READ_TIMEOUT_MS } = require('../src/gs.cjs');
const { resolveWebConfig, refreshWeb } = require('../src/config.cjs');
const { fakeGs } = require('./fake-gs.cjs');
const { fakeClock, waitFor } = require('./helpers.cjs');

const PREFIX = '0123456789abcdef'.repeat(4);
const HEX64 = /[0-9a-f]{64}/;
const webOf = gs => resolveWebConfig({ KODA_GS_WEB_URL: gs.baseUrl });

test('403 without --web-local: clear actionable message, backoff 1,2,4,8,16,30,30 s, one log line, no prefix leak', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX, forbid: true });
  const fake = fakeClock();
  const logs = [];
  const source = new GsSource({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) });
  t.after(() => source.stop());
  source.start();
  await waitFor(() => gs.requests.length === 1);
  const expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000];
  let seen = 1;
  for (const delay of expected) {
    await waitFor(() => fake.pendingMs().includes(delay));
    assert.equal(fake.fire(delay), true);
    seen += 1;
    await waitFor(() => gs.requests.length === seen);
  }
  // 9 attempts: the backoff starts at 1 s, doubles to 16 s and stays capped at 30 s.
  // The final 30 s timer is armed when the 9th 403 response is fully processed, not when its request lands.
  await waitFor(() => fake.delays.length === 9 && fake.pendingMs().includes(30000));
  assert.deepEqual(fake.delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000]);
  assert.equal(logs.length, 1, 'the identical diagnostic is reported once');
  assert.match(logs[0], /HTTP 403/);
  assert.match(logs[0], /--web-local/);
  assert.match(logs[0], /never forges a Tailscale identity header/);
  assert.equal(logs[0].includes(PREFIX) || HEX64.test(logs[0]), false);
  assert.equal(gs.requests.every(r => r.method === 'GET' && r.host === `127.0.0.1:${gs.port}`), true);
});

test('404 (wrong prefix): reported redacted, the prefix never appears in any log', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const wrong = 'f'.repeat(64);
  const logs = [];
  const source = new GsSource({ web: resolveWebConfig({ KODA_GS_WEB_URL: `http://127.0.0.1:${gs.port}/${wrong}` }),
    clock: fakeClock().clock, log: line => logs.push(line) });
  t.after(() => source.stop());
  source.start();
  await waitFor(() => logs.length >= 1);
  assert.match(logs[0], /HTTP 404/);
  assert.equal(logs.join('\n').includes(wrong), false);
  assert.doesNotMatch(logs.join('\n'), HEX64);
  assert.equal(gs.requests.every(r => r.method === 'GET'), true);
});

test('keep-alive: read timeout is 30 s (> 15 s), a keep-alive comment re-arms it, expiry reconnects', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const fake = fakeClock();
  const logs = [];
  const source = new GsSource({ web: webOf(gs), clock: fake.clock, log: line => logs.push(line) });
  t.after(() => source.stop());
  assert.ok(READ_TIMEOUT_MS > 15000);
  source.start();
  await waitFor(() => gs.hasEvents());
  await waitFor(() => fake.pendingMs().includes(READ_TIMEOUT_MS));
  gs.keepalive();
  await waitFor(() => fake.delays.filter(ms => ms === READ_TIMEOUT_MS).length >= 2);
  assert.equal(fake.cleared.length, 1, 'the previous idle timer was cleared by the keep-alive');
  assert.equal(fake.fire(READ_TIMEOUT_MS), true);
  await waitFor(() => logs.some(line => /read timeout/.test(line)));
  await waitFor(() => fake.pendingMs().includes(1000));
  assert.equal(fake.fire(1000), true);
  await waitFor(() => gs.eventsConnections() === 2);
  assert.equal(logs.some(line => line.includes(PREFIX)), false);
});

// State-dir setup as bin/koda-gs-source.cjs does it: web.json + owner-only web-prefix + a live
// server.sock (Gentle Shell's own local endpoint) in a temp XDG_STATE_HOME under /run/user/1000.
async function stateSource(t, { gs, clock, logs = [] }) {
  const base = fs.existsSync('/run/user/1000') ? '/run/user/1000' : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, 'koda-gs-state-'));
  const dir = path.join(root, 'gentle-shell-server'), sock = path.join(dir, 'server.sock');
  fs.mkdirSync(dir);
  const write = port => fs.writeFileSync(path.join(dir, 'web.json'), JSON.stringify({ enabled: true, port }));
  fs.writeFileSync(path.join(dir, 'web-prefix'), PREFIX + '\n'); fs.chmodSync(path.join(dir, 'web-prefix'), 0o600);
  const state = { root, server: undefined, write,
    listen: async () => { state.server = net.createServer(s => s.destroy()); await new Promise(r => state.server.listen(sock, r)); },
    unlisten: async () => { const s = state.server; state.server = undefined; if (s) await new Promise(r => s.close(r)); } };
  write(gs.port); await state.listen();
  t.after(async () => { await state.unlisten(); fs.rmSync(root, { recursive: true, force: true }); });
  const env = { XDG_STATE_HOME: root }, web = resolveWebConfig(env);
  assert.equal(web.source, 'state');
  const source = new GsSource({ web, clock, log: line => logs.push(line), refresh: () => refreshWeb(web, env) });
  t.after(() => source.stop());
  return { state, source, logs };
}

async function imposterOn(t, port) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.writeHead(404); res.end(); });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  return seen;
}

test('state source: a stale state never sends the prefix to another listener; a live state resumes on the current port', async t => {
  const gs1 = await fakeGs(t, { prefix: PREFIX }), fake = fakeClock(), logs = [];
  const { state, source } = await stateSource(t, { gs: gs1, clock: fake.clock, logs });
  source.start(); await waitFor(() => gs1.hasEvents());
  // Gentle Shell exits: streams end, the local endpoint goes, the port frees; a local process takes it.
  const port = gs1.port; await gs1.stop(); await state.unlisten();
  const seen = await imposterOn(t, port);
  await waitFor(() => fake.pendingMs().includes(1000));
  assert.equal(fake.fire(1000), true);
  await waitFor(() => fake.pendingMs().includes(2000));
  assert.deepEqual(seen, [], 'the prefix was never sent to the process that took the port');
  assert.match(logs.join('\n'), /not running/);
  assert.equal(logs.join('\n').includes(PREFIX), false);
  // Gentle Shell comes back on a NEW port with a live state dir: the next attempt follows it.
  const gs2 = await fakeGs(t, { prefix: PREFIX });
  state.write(gs2.port); await state.listen();
  assert.equal(fake.fire(2000), true);
  await waitFor(() => gs2.hasEvents());
  assert.deepEqual(seen, []);
  assert.equal(gs2.requests.every(r => r.pathname.startsWith(`/${PREFIX}/`) && r.host === `127.0.0.1:${gs2.port}`), true);
});

test('state source: a stale state also keeps session reconnects from sending the prefix; a rebound server is followed', async t => {
  const gs1 = await fakeGs(t, { prefix: PREFIX }), fake = fakeClock();
  const { state, source } = await stateSource(t, { gs: gs1, clock: fake.clock });
  source.start(); await waitFor(() => gs1.hasEvents());
  gs1.machines([{ id: 'this', sessions: [{ id: 's1', state: 'waiting', cwd: '/no/such', title: 'x' }] }]);
  await waitFor(() => gs1.hasSession('this/s1'));
  const port = gs1.port; await gs1.stop(); await state.unlisten();
  const seen = await imposterOn(t, port);
  for (let i = 0; i < 2; i++) { await waitFor(() => fake.pendingMs().includes(1000)); assert.equal(fake.fire(1000), true); }
  await waitFor(() => fake.pendingMs().includes(2000) && fake.pendingMs().every(ms => ms === 2000));
  assert.deepEqual(seen, [], 'neither reconnect sent the prefix to the process that took the port');
  const gs2 = await fakeGs(t, { prefix: PREFIX });
  state.write(gs2.port); await state.listen();
  for (let i = 0; i < 2; i++) { await waitFor(() => fake.pendingMs().includes(2000)); assert.equal(fake.fire(2000), true); }
  await waitFor(() => gs2.hasEvents() && gs2.hasSession('this/s1'));
  assert.deepEqual(seen, []);
});

test('SSE parsing: multiline data and comments; malformed payloads are ignored, not fatal', async t => {
  const gs = await fakeGs(t, { prefix: PREFIX });
  const fake = fakeClock();
  const seen = [];
  const source = new GsSource({ web: webOf(gs), clock: fake.clock, log: () => {},
    handlers: { sessionWaiting: () => {}, question: () => {} } });
  const parsed = new (require('../src/gs.cjs').SseParser)();
  assert.deepEqual(parsed.push(': keep-alive\n\nevent: machines\ndata: [1,\ndata: 2]\n\n'), [{ event: 'machines', data: '[1,\n2]' }]);
  assert.deepEqual(parsed.push('data: no event name\r\n\r\n'), [{ event: 'message', data: 'no event name' }]);
  assert.deepEqual(parsed.push('data: partial'), []);
  assert.deepEqual(parsed.push('\n'), []);
  assert.deepEqual(parsed.push('\n'), [{ event: 'message', data: 'partial' }]);
  assert.deepEqual(parsed.push('\n'), []);
  t.after(() => source.stop());
  source.start();
  await waitFor(() => gs.hasEvents());
  gs.machines('not-an-array');
  gs.machines([{ id: 'this', sessions: [{ id: 's1', state: 'waiting', cwd: '/no/such', title: 'x' }] }, null, 7]);
  gs.keepalive();
  await waitFor(() => seen.length === 0 && gs.sessionRequests().length === 1);
  assert.equal(gs.sessionRequests().length, 1);
});
