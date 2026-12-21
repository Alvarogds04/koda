'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { resolveWebConfig, refreshWeb, parseWebUrl, stateDir } = require('../src/config.cjs');
const { redactText } = require('../src/redact.cjs');

const PREFIX = '0123456789abcdef'.repeat(4);
const HEX64 = /[0-9a-f]{64}/;
function scratch(t) {
  const base = fs.existsSync('/run/user/1000') ? '/run/user/1000' : os.tmpdir();
  const dir = fs.mkdtempSync(path.join(base, 'koda-gs-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function stateWith(t, { web = { enabled: true, port: 47990 }, prefix = PREFIX, mode = 0o600 } = {}) {
  const root = scratch(t);
  const dir = path.join(root, 'gentle-shell-server');
  fs.mkdirSync(dir);
  if (web !== undefined) fs.writeFileSync(path.join(dir, 'web.json'), JSON.stringify(web));
  if (prefix !== null) { const file = path.join(dir, 'web-prefix'); fs.writeFileSync(file, prefix + '\n'); fs.chmodSync(file, mode); }
  return { root, dir };
}
const noPrefix = (value, ...secrets) => {
  for (const secret of secrets) assert.ok(!String(value).includes(secret), 'must not leak the prefix');
  assert.doesNotMatch(String(value), HEX64);
};

test('KODA_GS_WEB_URL: full loopback URL with prefix, Host 127.0.0.1:<port>', () => {
  assert.deepEqual(resolveWebConfig({ KODA_GS_WEB_URL: `http://127.0.0.1:47990/${PREFIX}` }),
    { protocol: 'http:', hostname: '127.0.0.1', port: 47990, prefix: PREFIX, hostHeader: '127.0.0.1:47990', source: 'env', identity: 'env:http://127.0.0.1:47990' });
  assert.deepEqual(resolveWebConfig({ KODA_GS_WEB_URL: `http://localhost:47990/${PREFIX}/` }),
    { protocol: 'http:', hostname: '127.0.0.1', port: 47990, prefix: PREFIX, hostHeader: '127.0.0.1:47990', source: 'env', identity: 'env:http://127.0.0.1:47990' });
  assert.deepEqual(resolveWebConfig({ KODA_GS_WEB_URL: `http://127.0.0.1/${PREFIX}` }).port, 80);
  // The tailscale-serve HTTPS URL keeps its own host name (the server's tailnet name is accepted there).
  const tailnet = resolveWebConfig({ KODA_GS_WEB_URL: `https://box.tailnet.ts.net/${PREFIX}` });
  assert.equal(tailnet.protocol, 'https:'); assert.equal(tailnet.hostHeader, 'box.tailnet.ts.net'); assert.equal(tailnet.port, 443);
});

test('KODA_GS_WEB_URL rejects anything that is not a bare http(s) base + prefix, without echoing it', () => {
  for (const raw of ['not a url', `ftp://127.0.0.1:1/${PREFIX}`, `http://user:pw@127.0.0.1:1/${PREFIX}`,
    `http://127.0.0.1:1/${PREFIX}?x=1`, `http://127.0.0.1:1/${PREFIX}#x`, `http://127.0.0.1:1/${PREFIX}/extra`,
    'http://127.0.0.1:1/nothex', `http://127.0.0.1:1/${'A'.repeat(64)}`, `http://127.0.0.1:1/${PREFIX}/${PREFIX}`]) {
    assert.throws(() => parseWebUrl(raw), error => { noPrefix(error.message, raw, PREFIX); return /KODA_GS_WEB_URL|prefix/.test(error.message); }, raw);
  }
});

test('state dir: web.json (enabled port) + owner-only web-prefix; defaults from XDG_STATE_HOME', t => {
  const { root } = stateWith(t);
  assert.equal(stateDir({ XDG_STATE_HOME: root }), path.join(root, 'gentle-shell-server'));
  assert.equal(stateDir({ HOME: '/home/x' }), '/home/x/.local/state/gentle-shell-server');
  assert.deepEqual(resolveWebConfig({ XDG_STATE_HOME: root }),
    { protocol: 'http:', hostname: '127.0.0.1', port: 47990, prefix: PREFIX, hostHeader: '127.0.0.1:47990', source: 'state' });
});

test('state dir: refuses missing/disabled web.json, missing/loose/symlink web-prefix and bad values, never naming the prefix', t => {
  const cases = [];
  const { root: disabledRoot } = stateWith(t, { web: { enabled: false, port: 47990 } });
  cases.push([{ XDG_STATE_HOME: disabledRoot }, /web\.json/]);
  const { root: noPort } = stateWith(t, { web: { enabled: true, port: 0 } });
  cases.push([{ XDG_STATE_HOME: noPort }, /web\.json/]);
  cases.push([{ XDG_STATE_HOME: scratch(t) }, /web\.json/]);
  const { root: loose } = stateWith(t, { mode: 0o644 });
  cases.push([{ XDG_STATE_HOME: loose }, /web-prefix/]);
  const { root: unreadable } = stateWith(t, { prefix: null });
  cases.push([{ XDG_STATE_HOME: unreadable }, /web-prefix/]);
  const { root: badPrefix } = stateWith(t, { prefix: 'zz' });
  cases.push([{ XDG_STATE_HOME: badPrefix }, /prefix/]);
  const { root: linked } = stateWith(t);
  fs.renameSync(path.join(linked, 'gentle-shell-server', 'web-prefix'), path.join(linked, 'real-prefix'));
  fs.symlinkSync(path.join(linked, 'real-prefix'), path.join(linked, 'gentle-shell-server', 'web-prefix'));
  cases.push([{ XDG_STATE_HOME: linked }, /web-prefix/]);
  for (const [env, pattern] of cases) {
    assert.throws(() => resolveWebConfig(env), error => { noPrefix(error.message, PREFIX); return pattern.test(error.message); }, JSON.stringify(env));
  }
});

test('refreshWeb: server.sock liveness decides state mode; stale/missing state is null; an explicit URL is untouched', async t => {
  const { root } = stateWith(t), dir = path.join(root, 'gentle-shell-server'), sock = path.join(dir, 'server.sock');
  const env = { XDG_STATE_HOME: root }, web = {};
  assert.equal(await refreshWeb(web, env), null, 'no server.sock: Gentle Shell is not running');
  fs.writeFileSync(sock, 'stale'); assert.equal(await refreshWeb(web, env), null, 'a stale plain file is not a live server');
  fs.rmSync(sock);
  const server = net.createServer(s => s.destroy()); await new Promise(r => server.listen(sock, r));
  assert.equal((await refreshWeb(web, env)).port, 47990); assert.equal(web.hostHeader, '127.0.0.1:47990');
  assert.match(web.identity, /^state:47990:\d+:/, 'the server identity is port + server.sock inode/ctime');
  await new Promise(r => server.close(r)); assert.equal(await refreshWeb(web, env), null, 'a closed server.sock is stale state');
  assert.equal((await refreshWeb(web, { KODA_GS_WEB_URL: `http://127.0.0.1:47990/${PREFIX}` })).source, 'env');
});

test('redactText hides the prefix and any 64-hex token', () => {
  const text = redactText(`GET /${PREFIX}/api/events and ${'b'.repeat(64)}`, [PREFIX]);
  assert.equal(text, 'GET /<prefix>/api/events and <prefix>');
  assert.equal(redactText('plain message'), 'plain message');
});
