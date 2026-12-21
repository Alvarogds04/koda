'use strict';
// Gentle Shell web config: loopback base URL + secret web prefix (RESULT.md §2-3).
// Resolution never logs or echoes the prefix; every error is a fixed string.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const PREFIX_RE = /^[0-9a-f]{64}$/;
const STATE_SUBDIR = 'gentle-shell-server';
const MAX_FILE = 4096;
const ENDPOINT_PROBE_MS = 1000;

// KODA_GS_WEB_URL is the full URL INCLUDING the secret prefix: http://127.0.0.1:PORT/<prefix>
// (or a tailscale serve https URL, where tailscale adds the identity the server asks for).
function parseWebUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Invalid KODA_GS_WEB_URL'); }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid KODA_GS_WEB_URL');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 1 || !PREFIX_RE.test(parts[0])) throw new Error('KODA_GS_WEB_URL must end with /<prefix>');
  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid KODA_GS_WEB_URL');
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (!loopback && url.protocol !== 'https:') throw new Error('KODA_GS_WEB_URL must be loopback http or a tailscale serve https URL');
  const hostname = loopback && url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  // The server admits a loopback peer only with Host 127.0.0.1:<port> (or localhost/[::1]); its own
  // tailnet name is accepted on the tailscale serve path.
  return { protocol: url.protocol, hostname, port, prefix: parts[0],
    hostHeader: loopback ? `127.0.0.1:${port}` : url.host };
}

function stateDir(env) {
  const xdg = env.XDG_STATE_HOME, home = env.HOME;
  const base = typeof xdg === 'string' && xdg.length > 0 && path.isAbsolute(xdg) ? xdg
    : typeof home === 'string' && home.length > 0 && path.isAbsolute(home) ? path.join(home, '.local', 'state') : null;
  if (base === null) throw new Error('Gentle Shell state dir unknown: set XDG_STATE_HOME, HOME or KODA_GS_WEB_URL');
  return path.join(base, STATE_SUBDIR);
}

function readOwned(dir, name, { ownerOnly = false, stat = fs.lstatSync, readFile = fs.readFileSync } = {}) {
  const file = path.join(dir, name);
  let st;
  try { st = stat(file); } catch { throw new Error(`Gentle Shell ${name} is missing in the state dir`); }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE) throw new Error(`Gentle Shell ${name} is not a regular file`);
  if (ownerOnly && process.platform !== 'win32' && typeof process.getuid === 'function') {
    if (st.uid !== process.getuid() || (st.mode & 0o077) !== 0) throw new Error(`Gentle Shell ${name} must be owner-only (0600)`);
  }
  try { return readFile(file, 'utf8'); } catch { throw new Error(`Gentle Shell ${name} is unreadable`); }
}

function readWeb(dir, deps) {
  const text = readOwned(dir, 'web.json', deps);
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('Gentle Shell web.json is not valid JSON'); }
  if (value === null || typeof value !== 'object' || value.enabled !== true) throw new Error('Gentle Shell web.json: phone access is disabled');
  if (!Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('Gentle Shell web.json has no valid port');
  return { port: value.port };
}

function parsePrefix(text) {
  const prefix = String(text ?? '').trim();
  if (!PREFIX_RE.test(prefix)) throw new Error('Invalid Gentle Shell web prefix');
  return prefix;
}

// Never creates or chmods a file and never touches the live state unless the caller's env points there.
function resolveWebConfig(env = process.env, deps = {}) {
  const raw = env.KODA_GS_WEB_URL;
  if (raw !== undefined) {
    const config = parseWebUrl(raw);
    return { ...config, source: 'env', identity: `env:${config.protocol}//${config.hostHeader}` };
  }
  const dir = stateDir(env);
  const { port } = readWeb(dir, deps);
  const prefix = parsePrefix(readOwned(dir, 'web-prefix', { ...deps, ownerOnly: true }));
  return { protocol: 'http:', hostname: '127.0.0.1', port, prefix, hostHeader: `127.0.0.1:${port}`, source: 'state' };
}

// web.json carries only {enabled, port} (no pid or owner field in the Gentle Shell server source), so
// the best liveness signal is the server's own local endpoint in the same state dir: server.sock on
// Unix (removed on clean exit; a stale file refuses a connect) or server.port + loopback TCP on
// Windows. The probe sends no bytes and never the prefix; when alive it resolves to that file's
// per-start identity `state:<port>:<ino>:<ctimeMs>` (port + server.sock inode/ctime), else false.
function endpointAlive(dir, port, platform = process.platform) {
  return new Promise(resolve => {
    let target, st;
    try {
      const file = path.join(dir, platform === 'win32' ? 'server.port' : 'server.sock');
      st = fs.lstatSync(file);
      if (platform === 'win32') {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Number.isSafeInteger(record?.port) || record.port < 1 || record.port > 65535) return resolve(false);
        target = { host: '127.0.0.1', port: record.port };
      } else {
        if (!st.isSocket()) return resolve(false);
        target = { path: file };
      }
    } catch { resolve(false); return; }
    let settled = false;
    const socket = net.connect(target);
    const done = ok => { if (!settled) { settled = true; socket.destroy(); resolve(ok ? `state:${port}:${st.ino}:${st.ctimeMs}` : false); } };
    socket.setTimeout(ENDPOINT_PROBE_MS, () => done(false));
    socket.once('connect', () => done(true)).once('error', () => done(false));
  });
}

// Called before every request that carries the prefix: updates `web` in place with the CURRENT
// port/prefix AND server instance identity and returns it, or null when Gentle Shell is not running
// (missing/invalid state or no live local endpoint) so no request is sent. An explicit KODA_GS_WEB_URL
// is returned unchanged without touching the state dir (its identity is the endpoint itself).
async function refreshWeb(web, env = process.env, deps = {}) {
  let next;
  try { next = resolveWebConfig(env, deps); } catch { return null; }
  if (next.source === 'state') {
    next.identity = await endpointAlive(stateDir(env), next.port, deps.platform);
    if (!next.identity) return null;
  }
  Object.assign(web, next);
  return next;
}

module.exports = { resolveWebConfig, refreshWeb, parseWebUrl, parsePrefix, stateDir };
