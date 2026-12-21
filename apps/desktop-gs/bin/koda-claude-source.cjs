#!/usr/bin/env node
'use strict';
// Installer entry for the Claude Code source (AVISOS-03 T8, S5): `koda-claude-source install (--user | --settings
// <abs path>) [--remove] [--apply]`. It reuses the existing Koda hook installer core and hook adapter
// (apps/desktop-harness) and fixes the hook timeout at 600 s. Dry run by default; --apply asks for the typed word.
const ic = require('../../desktop-harness/src/install-claude.cjs');
const { USAGE, runClaudeSourceInstall } = require('../src/claude-code.cjs');

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'install') { process.stderr.write(USAGE); process.exitCode = 64; return; }
  const state = { timedOut: false };
  const prompt = q => ic.askLine(process.stdin, process.stdout, q, ic.promptTimeoutFromEnv(process.env), state);
  process.exitCode = await runClaudeSourceInstall(argv.slice(1), { prompt, timedOut: () => state.timedOut });
}
main().catch(() => { process.exitCode = 70; });
