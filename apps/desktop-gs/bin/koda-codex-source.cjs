#!/usr/bin/env node
'use strict';
// Installer entry for the Codex source (AVISOS-03 T9, S6): `koda-codex-source install (--user | --settings <abs path>)
// [--remove] [--apply]`. It reuses the existing Koda Codex hook installer core and hook adapter
// (apps/desktop-harness) and fixes the hook timeout at 120 s. Dry run by default; --apply asks for the typed word.
const ic = require('../../desktop-harness/src/install-claude.cjs');
const { USAGE, runCodexSourceInstall } = require('../src/codex-source.cjs');

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'install') { process.stderr.write(USAGE); process.exitCode = 64; return; }
  const state = { timedOut: false };
  const prompt = q => ic.askLine(process.stdin, process.stdout, q, ic.promptTimeoutFromEnv(process.env), state);
  process.exitCode = await runCodexSourceInstall(argv.slice(1), { prompt, timedOut: () => state.timedOut });
}
main().catch(() => { process.exitCode = 70; });
