'use strict';
// Codex source for the Koda island (AVISOS-03 T9, S6/S8): the installer entry with timeout 120.
// It reuses the existing Koda Codex hook installer core (`apps/desktop-harness/src/install-codex.cjs`: preview,
// byte-exact patch of the top-level `hooks` member, backup, plan-hash re-check, verify + restore) and the existing hook
// adapter (`apps/desktop-harness/bin/koda-hook.cjs codex permission-request --timeout-sec 120`, which answers with the
// wrapped `hookSpecificOutput` allow/deny decision). No hooks.json writer is duplicated here.
// Codex trusts a hook by its hash: any change to the entry (command or timeout) makes the hook untrusted until the
// human reviews it in /hooks again, so the reused installer's preview and post-install notes print that guidance.
const ic = require('../../desktop-harness/src/install-claude.cjs');
const cx = require('../../desktop-harness/src/install-codex.cjs');

// S6: hooks of Codex get 120 s. The installer entry carries this exact timeout; it is not caller-configurable.
const TIMEOUT_SEC = 120;
// The existing Koda hook script the entry runs (recognised by the installer as its own, so an older `abito-hook.cjs`
// entry is replaced in place instead of duplicated).
const HOOK_SCRIPT = ic.BIN_PATH;
const USAGE = 'usage: koda-codex-source install (--user | --settings <abs path>) [--remove] [--apply]\n'
  + '  Installs the Codex PermissionRequest hook with timeout 120 (fixed) into ~/.codex/hooks.json or the given file,\n'
  + '  reusing the Koda hook installer. Without --apply it is a dry run: nothing is written. Codex marks new or changed\n'
  + '  hooks untrusted until you review them: after installing, open Codex, run /hooks and trust the Koda hooks again.\n'
  + '  An applied change prints its backup and a Rollback command (how to undo).\n';

/** Maps our argv onto the existing installer's grammar (`['codex', ...]`), with the timeout fixed at 120. */
function buildInstallArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const parsed = ic.parseInstallArgs(['codex', ...argv], 'codex');
  // A caller-supplied --timeout-sec is a usage error: the entry timeout is always 120 (S6).
  if (!parsed || parsed.timeoutSec !== null) return null;
  return parsed.remove ? ['codex', ...argv] : ['codex', ...argv, '--timeout-sec', String(TIMEOUT_SEC)];
}

/** The exact plan the existing installer would apply for the Codex source (preview-only callers). */
function planCodexSource({ hooksPath, uid, remove = false, binPath = HOOK_SCRIPT, execPath = process.execPath } = {}) {
  return cx.planCodexHooks({ settingsPath: hooksPath, timeoutSec: TIMEOUT_SEC, remove, binPath, execPath, uid });
}

/** Runs the existing Codex installer with our fixed timeout. `argv` is what follows `install` on the CLI. */
async function runCodexSourceInstall(argv, opts = {}) {
  const err = opts.err || (s => process.stderr.write(s));
  const args = buildInstallArgv(argv);
  if (!args) { err(USAGE); return 64; }
  return cx.runInstallCodex(args, opts);
}

module.exports = { TIMEOUT_SEC, HOOK_SCRIPT, USAGE, buildInstallArgv, planCodexSource, runCodexSourceInstall };
