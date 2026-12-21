'use strict';
// Claude Code source for the Koda island (AVISOS-03 T8, S5/S8): the installer entry with timeout 600.
// It reuses the existing Koda Claude installer core (`apps/desktop-harness/src/install-claude.cjs`: preview, byte-exact
// patch of the top-level `hooks` member, backup, plan-hash re-check, verify + restore) and the existing hook adapter
// (`apps/desktop-harness/bin/koda-hook.cjs claude permission-request`). No settings.json writer is duplicated here.
// The installed PermissionRequest entry has `timeout: 600` and `--timeout-sec 600`; its hook asks the island over the
// QP/1 question lane and returns only an exact allow/deny decision (never `updatedInput`/`updatedPermissions` here).
const ic = require('../../desktop-harness/src/install-claude.cjs');

// S5: hooks of Claude Code get 600 s. The installer entry carries this exact timeout; it is not caller-configurable.
const TIMEOUT_SEC = 600;
// The existing Koda hook script the entry runs (recognised by the installer as its own, so an older `abito-hook.cjs`
// entry is replaced in place instead of duplicated).
const HOOK_SCRIPT = ic.BIN_PATH;
const USAGE = 'usage: koda-claude-source install (--user | --settings <abs path>) [--remove] [--apply]\n'
  + '  Installs the Claude Code PermissionRequest hook with timeout 600 (fixed) into ~/.claude/settings.json or the\n'
  + '  given settings file, reusing the Koda hook installer. Without --apply it is a dry run: nothing is written.\n'
  + '  An applied change prints its backup and a Rollback command (how to undo).\n';

/** Maps our argv onto the existing installer's grammar (`['claude', ...]`), with the timeout fixed at 600. */
function buildInstallArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const parsed = ic.parseInstallArgs(['claude', ...argv]);
  // A caller-supplied --timeout-sec is a usage error: the entry timeout is always 600 (S5).
  if (!parsed || parsed.timeoutSec !== null) return null;
  return parsed.remove ? ['claude', ...argv] : ['claude', ...argv, '--timeout-sec', String(TIMEOUT_SEC)];
}

/** The exact plan the existing installer would apply for the Claude Code source (preview-only callers). */
function planClaudeSource({ settingsPath, uid, remove = false, binPath = HOOK_SCRIPT, execPath = process.execPath } = {}) {
  return ic.planClaudeSettings({ settingsPath, timeoutSec: TIMEOUT_SEC, remove, binPath, execPath, uid });
}

/** Runs the existing Claude installer with our fixed timeout. `argv` is what follows `install` on the CLI. */
async function runClaudeSourceInstall(argv, opts = {}) {
  const err = opts.err || (s => process.stderr.write(s));
  const args = buildInstallArgv(argv);
  if (!args) { err(USAGE); return 64; }
  return ic.runInstall(args, opts);
}

module.exports = { TIMEOUT_SEC, HOOK_SCRIPT, USAGE, buildInstallArgv, planClaudeSource, runClaudeSourceInstall };
