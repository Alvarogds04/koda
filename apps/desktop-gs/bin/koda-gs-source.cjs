#!/usr/bin/env node
'use strict';
// Long-lived Gentle Shell source for the Koda island (AVISOS-03 T2 read side + T3 answer side).
// Loopback only: it never forges Tailscale-User-Login; it reads with GET and posts an answer only when the
// island answers a question this producer asked.
const { resolveWebConfig, refreshWeb } = require('../src/config.cjs');
const { resolveConfig } = require('../../desktop-harness/src/config.cjs');
const { GsProducer } = require('../src/producer.cjs');
const { GsAnswerer } = require('../src/answer.cjs');
const { redactText } = require('../src/redact.cjs');

function makeLog(secrets = []) {
  return message => {
    try { process.stdout.write(redactText(`koda-gs-source: ${message}`, secrets) + '\n'); } catch { /* closed pipe */ }
  };
}

function main() {
  let web;
  try { web = resolveWebConfig(process.env); } catch (error) {
    makeLog()(`configuration error: ${error.message}`);
    return 2;
  }
  const log = makeLog([web.prefix]);
  const platform = process.platform;
  const owner = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const island = {
    platform,
    // Re-resolved on every island connection: a restarted island publishes a new endpoint.
    resolve: () => {
      try {
        const config = resolveConfig(process.env, owner, { platform });
        return config.endpoint ? { endpoint: config.endpoint, runtime: config.runtime } : undefined;
      } catch { return undefined; }
    },
  };
  // Before every request that carries the prefix, re-read the Gentle Shell state (source=state):
  // current port/prefix, or false when Gentle Shell is not running (nothing is sent).
  const refresh = () => refreshWeb(web);
  const producer = new GsProducer({ web, island, log, refresh });
  const answerer = new GsAnswerer({ web, log });
  producer.onAnswer(async (payload, meta) => {
    if (!(await refresh())) { log(`answer for ${payload?.id} not sent: Gentle Shell is not running`); return { status: 'refused' }; }
    return answerer.handle(payload, meta);
  });
  producer.start();
  log(`watching Gentle Shell web at ${web.hostname}:${web.port} (prefix redacted, source=${web.source})`);
  const shutdown = () => { producer.stop(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return undefined;
}

const code = main();
if (typeof code === 'number') process.exit(code);
