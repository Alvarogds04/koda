'use strict';
/* M4 format A (user-local, no root, no download, system WebKitGTK): pure
   checks shared by build.cjs and verify.cjs. Contract:
   docs/desktop-packaging-plan.md §2/§4/§5. Nothing here installs anything or
   launches the app. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const R6_PREFIX = '40625d7f';
const IDENTIFIER = 'com.abitog.Koda';
const RESERVED = ['com.abitog.Abito', 'com.abitog.Abito.Preview', 'abito-desktop', 'abito-desktop-preview'];
const FRONTEND_FILES = ['DESIGN.md', 'avatar-colors.js', 'character-desktop-logic.js', 'character-minibots.js', 'character-motion.js', 'chat-cards.js', 'chat-markdown.css', 'chat-markdown.js', 'chat-view.js', 'chat.js', 'clay-engine.js', 'desktop-character.css', 'desktop-character.html', 'desktop-character.js', 'desktop.js', 'gmail-view.css', 'gmail-view.js', 'icons.js', 'index.html', 'integrations-deployments.js', 'integrations-finance.js', 'integrations-mail.js', 'integrations-n8n.js',
  'integrations-notion.js', 'integrations-payments.js', 'integrations-view.js', 'minikodas-settings.js', 'island-idle.js', 'island-integrations.js', 'island-integrations.css', 'island-header.js', 'island-github.js', 'island-shortcuts.js', 'island-desktop.js', 'island-dictation.js', 'island-voice.js', 'island-voice.css', 'island-plan.js', 'island-interaction.js', 'island.js', 'notify-view.js', 'notify.js', 'overview-view.js', 'pill-catalog.js', 'pill-settings.js', 'pills-view.js', 'paused.js', 'spotify-view.js', 'pills.js', 'sessions-ticker.js', 'settings-view.js', 'settings.js', 'sound-engine.js', 'sound-wiring.js', 'specialists-view.js', 'specialists.js', 'style.css', 'theme.js'];
FRONTEND_FILES.push('koda-catalog.js', 'koda-logic.js', 'koda-driver.js', 'koda-skin.js', 'koda-skin.css', 'koda/koda-chibi-24.png', 'koda/koda-chibi-32.png');
// K2-11 S2/S6: the calendar card of the island's shortcuts row (its own line, next to the GitHub one).
FRONTEND_FILES.push('calendar-view.js');
FRONTEND_FILES.push('desktop-highlight.html', 'desktop-highlight.css', 'question-toast.css', 'question-toast.js', 'island-layout.js', 'island-nusa.js', 'island-nusa-bodies.js', 'island-nusa-mount.js', 'island-nusa.css', 'island-shortcuts-mount.js', 'island-minikodas.js', 'settings-nusa.css', 'settings-nusa.js', 'settings-nusa-mount.js', 'settings-isla.js', 'settings-isla-mount.js');
// K3-15 T4a (S6): the «+» menu of the composer, a list of rows drawn from a closed descriptor (never from data).
FRONTEND_FILES.push('composer-menu.js');
// K3-15 T1 (S1/S3): the island's two rails and the fold to Koda — the pure model first (it takes its widths from island-layout.js), then its mount.
FRONTEND_FILES.push('island-rails.js', 'island-rails-mount.js');
// K3-15 T6 (S8): the Abitobot page (Finanzas) — interface with marked test data, its own entry point and no host verb.
FRONTEND_FILES.push('finanzas-page.js');
// K3-15 T5a (S1/S2, ODD L16): the Abitobots slice imported verbatim from bca0437 — its pure model (the ONE source of the
// Abitobots list) and its own K3-12 view, which stays inert until that view exists in the island.
FRONTEND_FILES.push('island-abitobots.js', 'island-abitobots-mount.js');
// Every embedded vendor source, generated module and license is a closed input.
FRONTEND_FILES.push(
  'vendor/coucou/LICENSE', 'vendor/coucou/bridge-abito.js', 'vendor/coucou/package.json',
  'vendor/coucou/core/pill-colors.js', 'vendor/coucou/core/pill-colors.ts',
  'vendor/coucou/core/pills.js', 'vendor/coucou/core/pills.ts',
  'vendor/coucou/core/shortcuts.js', 'vendor/coucou/core/shortcuts.ts',
  'vendor/coucou/core/providers.js', 'vendor/coucou/core/providers.ts',
  'vendor/coucou/core/state.js', 'vendor/coucou/core/state.ts',
  'vendor/coucou/i18n/i18n.js', 'vendor/coucou/i18n/i18n.ts',
  'vendor/coucou/settings/colors.js', 'vendor/coucou/settings/colors.ts',
  'vendor/coucou/settings/parts.js', 'vendor/coucou/settings/parts.ts',
  'vendor/coucou/settings/settings.css',
  'vendor/coucou/island/island.css',
  'vendor/coucou/settings/toggle.js', 'vendor/coucou/settings/toggle.ts',
  'vendor/coucou/views/dom.js', 'vendor/coucou/views/dom.ts',
  'vendor/coucou/views/icons.js', 'vendor/coucou/views/icons.ts',
  'vendor/coucou/views/ticker.js', 'vendor/coucou/views/ticker.ts',
  'vendor/coucou/core/anim.js', 'vendor/coucou/core/anim.ts',
  'vendor/coucou/core/diff.js', 'vendor/coucou/core/diff.ts',
  'vendor/coucou/core/github.js', 'vendor/coucou/core/github.ts',
  'vendor/coucou/views/github.js', 'vendor/coucou/views/github.ts',
  'vendor/coucou/core/plan.js', 'vendor/coucou/core/plan.ts',
  'vendor/coucou/views/usage.js', 'vendor/coucou/views/usage.ts',
  'settings.html', 'settings-app.js',
  'vendor/coucou/hub/hub.css', 'vendor/coucou/hub/abito.css',
  'vendor/coucou/hub/ui.ts', 'vendor/coucou/hub/ui.js',
  'vendor/coucou/hub/shell.ts', 'vendor/coucou/hub/shell.js',
  'vendor/coucou/hub/hero.ts', 'vendor/coucou/hub/hero.js',
  'vendor/coucou/hub/flow-shim.ts', 'vendor/coucou/hub/flow-shim.js',
  'vendor/coucou/hub/bridge-shim.ts', 'vendor/coucou/hub/bridge-shim.js',
  'vendor/coucou/hub/i18n-es.ts', 'vendor/coucou/hub/i18n-es.js',
  'vendor/coucou/hub/general.ts', 'vendor/coucou/hub/general.js',
  'vendor/coucou/hub/runtime.ts', 'vendor/coucou/hub/runtime.js',
  'vendor/coucou/hub/accounts.ts', 'vendor/coucou/hub/accounts.js',
  'vendor/coucou/hub/personalization.ts', 'vendor/coucou/hub/personalization.js',
  'vendor/coucou/hub/pages.ts', 'vendor/coucou/hub/pages.js',
  'vendor/coucou/hub/dictation-pages.ts', 'vendor/coucou/hub/dictation-pages.js',
  'vendor/coucou/hub/data-pages.ts', 'vendor/coucou/hub/data-pages.js', 'vendor/coucou/hub/keyaccounts.ts', 'vendor/coucou/hub/keyaccounts.js', 'vendor/coucou/hub/voice-page.ts', 'vendor/coucou/hub/voice-page.js', 'vendor/coucou/hub/privacy-page.js',
  'vendor/coucou/hub/notch.ts', 'vendor/coucou/hub/notch.js',
  'vendor/coucou/hub/agents.ts', 'vendor/coucou/hub/agents.js',
  'vendor/coucou/hub/chat.ts', 'vendor/coucou/hub/chat.js',
  'vendor/coucou/hub/integrations.ts', 'vendor/coucou/hub/integrations.js',
  'vendor/coucou/hub/shortcuts.ts', 'vendor/coucou/hub/shortcuts.js',
);
const EXPECTED_WINDOWS = ['main', 'settings'];
const EXPECTED_PERMISSIONS = ['core:event:allow-listen', 'core:event:allow-unlisten'];
// Inverted logic: EVERY KODA_* variable is refused except the one the
// installed app is meant to receive (KODA_PROJECT_ROOT); plus the whole LD_*
// loader family and the GTK/GDK/WebKit debug + inspector variables.
const FORBIDDEN_ENV_PATTERN = '^(LD_[A-Za-z0-9_]*|GDK_(DEBUG|SYNCHRONIZE|RENDERING)|GTK_(DEBUG|MODULES|PATH|EXE_PREFIX|DATA_PREFIX)|WEBKIT_INSPECTOR_[A-Za-z_]*|KODA_[A-Za-z0-9_]*)=';
const ALLOWED_ABITO = 'KODA_PROJECT_ROOT';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const sha256File = file => sha256(fs.readFileSync(file));

// ---- source checks (before building) ------------------------------------
function checkR6(crate) {
  const hash = sha256File(path.join(crate, 'frontend', 'clay-engine.js'));
  if (!hash.startsWith(R6_PREFIX)) throw new Error(`R6 pin failed: clay-engine.js is ${hash.slice(0, 8)}, expected ${R6_PREFIX}`);
  return hash;
}
function checkFrontend(crate) {
  const root = path.join(crate, 'frontend');
  const walk = (prefix = '') => fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const rel = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return walk(rel + '/');
    if (!entry.isFile()) throw new Error(`frontend/${rel} is not a regular file or directory`);
    return [rel];
  });
  const found = walk().sort();
  const extra = found.filter(f => !FRONTEND_FILES.includes(f));
  const missing = FRONTEND_FILES.filter(f => !found.includes(f));
  if (extra.length || missing.length) throw new Error(`frontend/ differs from the curated list: extra=[${extra}] missing=[${missing}]`);
  return found;
}
// The gate's contract is to FAIL on drift, but a bare SyntaxError does not say
// WHICH file drifted, and these fixtures are copied around by the tests. Read,
// name the file, rethrow: fail-fast stays, the message becomes actionable.
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`cannot read ${file}: ${e.message}`); }
  try { return JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
}

function checkConfig(crate) {
  const conf = readJson(path.join(crate, 'tauri.conf.json'));
  if (conf.identifier !== IDENTIFIER) throw new Error(`identifier must be ${IDENTIFIER}`);
  if (RESERVED.includes(conf.identifier)) throw new Error('identifier collides with an installed app');
  const csp = (conf.app && conf.app.security && conf.app.security.csp) || '';
  if (!/default-src 'self'/.test(csp)) throw new Error("CSP must start from default-src 'self'");
  if (/unsafe-(eval|inline)|https?:\/\/(?!ipc\.localhost)|\*/.test(csp)) throw new Error('CSP allows unsafe or remote sources');
  const connect = (/connect-src ([^;]*)/.exec(csp) || [])[1];
  if (connect !== "'self' ipc: http://ipc.localhost") throw new Error(`connect-src must be exactly 'self' ipc: http://ipc.localhost, got: ${connect}`);
  if (!/(^|;)\s*object-src 'none'/.test(csp) || !/frame-src 'none'/.test(csp) || !/base-uri 'none'/.test(csp)) throw new Error('CSP must keep object-src/frame-src/base-uri none');
  if (conf.app.withGlobalTauri !== true) throw new Error('withGlobalTauri expected (the page uses window.__TAURI__)');
  const cap = readJson(path.join(crate, 'capabilities', 'main.json'));
  const perms = [...cap.permissions].sort();
  if (JSON.stringify(perms) !== JSON.stringify([...EXPECTED_PERMISSIONS].sort())) throw new Error(`capabilities drifted: ${perms}`);
  if (JSON.stringify([...(cap.windows || [])].sort()) !== JSON.stringify([...EXPECTED_WINDOWS].sort())) throw new Error(`capability windows drifted: ${cap.windows}`);
  const cargo = fs.readFileSync(path.join(crate, 'Cargo.toml'), 'utf8');
  const tauriLine = /^tauri = \{[^}]*\}/m.exec(cargo);
  if (!tauriLine) throw new Error('tauri dependency line not found');
  if (/devtools/.test(tauriLine[0]) || /devtools/.test(cargo)) throw new Error('the devtools feature must stay off');
  if (/shell|process|fs|http/.test(tauriLine[0])) throw new Error('no extra tauri features/plugins in the packaged app');
  if (/tauri-plugin-(shell|fs|http|process|opener)/.test(cargo)) throw new Error('forbidden plugin dependency');
  // law: no synthetic input (XTest) in production. It may live ONLY in a
  // dev-dependencies table. Since the Windows port (U1a) the Unix-only crates
  // sit in target-specific tables, so the section name can be either
  // `[dev-dependencies]` or `[target.'cfg(unix)'.dev-dependencies]`: walk the
  // file by table and drop every dev table wherever it appears, keeping all
  // production tables (plain `[dependencies]` AND `[target.'...'.dependencies]`)
  // in `prod` so a target-specific smuggling of xtest still trips the law.
  const DEV_TABLE = /^(?:target\.'[^']*'\.)?dev-dependencies$/;
  const prodLines = [];
  let table = '';
  for (const line of cargo.split('\n')) {
    const head = /^\s*\[([^\]]+)\]/.exec(line);
    if (head) table = head[1].trim();
    if (DEV_TABLE.test(table)) continue;
    if (line.trim().startsWith('#')) continue;
    prodLines.push(line);
  }
  const prod = prodLines.join('\n');
  if (/xtest/i.test(prod)) throw new Error('xtest (synthetic input) must not be a production dependency: keep it in [dev-dependencies]');
  return { version: conf.version, identifier: conf.identifier, csp };
}

// ---- launcher / desktop entry (content is closed and hashed) -------------
function launcherText() {
  return `#!/bin/sh
# Koda launcher — M4 format A. Accepts no arguments, refuses the
# whole LD_* family, GTK/GDK/WebKit debug and inspector variables and every
# KODA_* test/probe/override knob (only KODA_PROJECT_ROOT passes), forces
# X11/XWayland (absolute positioning and always-on-top). Never touches the
# Preview's roots.
set -eu
[ "$#" -eq 0 ] || { echo "koda: no arguments accepted" >&2; exit 64; }
# The GNOME session itself exports GTK_MODULES=gail:atk-bridge (accessibility bridge): only that exact value is dropped (not
# loaded), so the menu entry opens Abito; any other GTK_MODULES value is still refused below.
if [ "\${GTK_MODULES:-}" = "gail:atk-bridge" ]; then unset GTK_MODULES; fi
bad="$(env | grep -E '${FORBIDDEN_ENV_PATTERN}' | grep -v '^${ALLOWED_ABITO}=' | cut -d= -f1 | head -n 1 || true)"
[ -z "$bad" ] || { echo "koda: refusing $bad" >&2; exit 64; }
here="$(cd "$(dirname "$0")" && pwd)"
export GDK_BACKEND=x11
exec "$here/koda"
`;
}
function desktopText() {
  return `[Desktop Entry]
Type=Application
Name=Koda
Comment=Koda
Exec="@INSTALL_DIR@/koda-launcher"
Icon=@INSTALL_DIR@/koda.png
Terminal=false
Categories=Utility;
StartupWMClass=Koda
`;
}

// ---- receipt verification (no launch) -------------------------------------
const DAEMON_FILES = Object.freeze(['package.json', 'identity.md', 'THIRD-PARTY-NOTICES.md',
  'src/agent-hooks.cjs', 'src/agents.cjs', 'src/auth.cjs', 'src/cli.cjs', 'src/config.cjs',
  'src/connectors.cjs', 'src/connector-host.cjs', 'src/connector-host-client.cjs', 'src/conversations.cjs', 'src/custom-provider.cjs', 'src/custom-provider-extension.cjs',
  'src/daemon.cjs', 'src/interrupt.cjs', 'src/isolation.cjs', 'src/mcp-import.cjs', 'src/profiles.cjs',
  'src/protocol.cjs', 'src/rotation.cjs', 'src/runtime.cjs', 'src/sdk-helper.mjs', 'src/server.cjs',
  'src/sessions.cjs', 'src/procinfo.cjs', 'src/spaces.cjs', 'src/uploads.cjs', 'src/white-label.cjs', 'src/win-fs.cjs', 'src/window-capture.cjs',
  // K2-13 Minikodas: required by daemon.cjs; kit-extension.js is loaded by Pi through its path (-e).
  'src/minikodas/credentials.cjs', 'src/minikodas/hoy.cjs', 'src/minikodas/index.cjs', 'src/minikodas/kit-extension.js', 'src/minikodas/model.cjs',
  'src/minikodas/recipe.cjs', 'src/minikodas/runner.cjs', 'src/minikodas/scheduler.cjs', 'src/minikodas/service.cjs',
  'src/minikodas/summary.cjs',
  // K2-13 T1b (S10/S20): the Telegram session. The library it loads (`@mtcute/node`) rode inside the bundled runtime folder
  // (L41), never in this package; M6c-1 retires the file with the rest of the daemon tree.
  'src/minikodas/telegram.cjs', 'src/minikodas/telegram-source.cjs',
  // K2-13 T2c-2: video/audio transcription (bundled ffmpeg + koda-transcribe) and its global setting.
  'src/minikodas/transcribe.cjs', 'src/minikodas/transcribe-setting.cjs',
  // K2-13 T2c-8 (S19): YouTube video links, read with the bundled yt-dlp inside the runtime folder.
  'src/minikodas/youtube.cjs']);
// L42 F1 (retired by K3-09 M6c-1): the hook installer (apps/desktop-harness) used to ship NEXT TO the daemon so Ajustes
// could install the Claude/Codex/status-line hooks. Neither the daemon nor the harness ships any more; the list stays as
// frozen data because an update retires exactly those paths.
const HARNESS_FILES = Object.freeze(['bin/koda-hook.cjs', 'bin/koda-statusline.cjs', 'package.json',
  'src/claude-ask.cjs', 'src/claude-suggestions.cjs', 'src/claude.cjs', 'src/client.cjs', 'src/codex-reviewer.cjs', 'src/codex.cjs', 'src/config.cjs', 'src/copilot.cjs', 'src/deadline.cjs', 'src/file-permission.cjs', 'src/hook-common.cjs', 'src/identity.cjs',
  'src/install-claude.cjs', 'src/install-codex.cjs', 'src/install-copilot.cjs', 'src/install-opencode.cjs', 'src/install-pi.cjs', 'src/install-pi-win.cjs', 'src/win-fs.cjs', 'src/install-recap.cjs', 'src/install-statusline.cjs', 'src/install-ui.cjs', 'src/installer-platform.cjs',
  'src/opencode.cjs', 'src/projection.cjs', 'src/redact.cjs', 'src/security.cjs', 'src/statusline.cjs', 'src/title-cache.cjs', 'src/windows-transport.cjs']);
// Host modules came from Pi; no npm payload or dependency installation (M6c-1: the payload is retired, see below).
const PI_FILES = Object.freeze(['pi-extension.ts', 'adapter.cjs', 'config.cjs', 'native-ask.cjs', 'questions.cjs', 'security.cjs', 'windows-transport.cjs']);
// The three trees above, as the stage-relative paths an installed 0.2.x prefix holds. FROZEN, and derived from the
// frozen literals — never from STAGED, which no longer contains them: this is the list an update tolerates and retires
// file by file (regular file at exactly that path only) and the list --uninstall takes away.
// K3-09 M6c-2: DAEMON_FILES/HARNESS_FILES/PI_FILES are MODULE-PRIVATE and no longer exported — every packager stages
// L.STAGED and RETIRED_LEGACY_FILES is the only view of these paths (a test-node guard reads for re-imports).
const RETIRED_LEGACY_FILES = Object.freeze([
  ...DAEMON_FILES.map(f => `desktop-daemon/${f}`),
  ...HARNESS_FILES.map(f => `desktop-harness/${f}`),
  ...PI_FILES.map(f => `desktop-pi/${f}`),
]);
// The directories the 0.2.x stage created, DEEPEST FIRST. An update only tolerates them (a real directory at exactly
// that path, never a link); --uninstall rmdir's them in this order, and only when they are real and empty: it never
// uses rm -r, so a file somebody else put there (or a symlink) keeps the directory and prints a warning.
const RETIRED_LEGACY_DIRS = Object.freeze(['desktop-daemon/src/minikodas', 'desktop-daemon/src', 'desktop-daemon',
  'desktop-harness/bin', 'desktop-harness/src', 'desktop-harness', 'desktop-pi']);
// K2-02 T2 (decision A): the bundled runtime ships as ONE tar.gz, staged and hashed like every
// other file; the Linux installer verifies its sha256 and its members before extracting it to
// PREFIX/runtime. Windows stages the same archive; macOS ships the extracted folder instead.
const RUNTIME_ARCHIVE = 'koda-runtime-linux-x64.tar.gz';
// K2-13 T2c-2 (S8, S15): `koda-transcribe` (the island crate's sherpa-onnx batch helper the daemon spawns for Minikoda
// transcriptions) ships beside the island binary; the daemon finds it at <prefix>/koda-transcribe, never on PATH. The pinned
// LGPL ffmpeg travels inside the runtime archive (PREFIX/runtime/ffmpeg).
const TRANSCRIBE_BIN = 'koda-transcribe';
// K3-09 M6c-1: the stage is six flat files plus the runtime archive, and creates NO directory: the daemon, harness and
// Pi trees above no longer ship (M6a/M6b removed every spawn).
const STAGED = ['koda', 'koda-launcher', TRANSCRIBE_BIN, 'koda.png', `${IDENTIFIER}.desktop`, RUNTIME_ARCHIVE];
const STAGED_DIRS = Object.freeze([]);
// Enumerate the complete tree without following links, including empty directories.
// `prune` names ONE top-level directory whose contents are not enumerated: only PREFIX/runtime
// uses it (K2-02 T2). Its integrity comes from the hash-verified runtime archive, not from the
// per-file walk; the directory itself must still be a real, non-linked, non-writable directory.
// POSIX permission rules (group/world writable, executable binary) are unix rules: NTFS has no such bits and Node
// reports every Windows file and directory as 0o666 with no exec bits. On Windows they would refuse every valid stage,
// so they apply on unix only; hashes, links, the closed file set and the templates hold on every OS (K2-02).
const POSIX_MODES = () => process.platform !== 'win32';
function stageEntries(dir, problems, prefix = '', prune = '') {
  const files = [], dirs = [];
  for (const name of fs.readdirSync(dir)) {
    const rel = prefix + name;
    const stat = fs.lstatSync(path.join(dir, name));
    if (stat.isSymbolicLink()) { problems.push(`${rel} is a symlink`); continue; }
    if (POSIX_MODES() && (stat.mode & 0o022)) problems.push(`${rel} is group/world writable`);
    if (prune && rel === prune) {
      if (stat.isDirectory()) dirs.push(rel);
      else problems.push(`${rel} is not a directory`);
      continue;
    }
    if (stat.isDirectory()) {
      dirs.push(rel);
      const nested = stageEntries(path.join(dir, name), problems, `${rel}/`);
      files.push(...nested.files); dirs.push(...nested.dirs);
    } else if (stat.isFile()) files.push(rel);
    else problems.push(`${rel} is not a regular file or directory`);
  }
  return { files: files.sort(), dirs: dirs.sort() };
}
// K3-09 M-INST: files an EARLIER Koda release (0.2.0-0.2.2) staged and a later one retired. An update over such an install
// meets them in the prefix: they are tolerated ONLY as regular files and ONLY at these exact relative paths, and
// install.sh/--uninstall remove exactly these (never a pattern, never a directory; a link at the path is left alone, and --uninstall lstat-checks EVERY directory component below the prefix first and aborts untouched if one is a link). A new
// retirement is one more line here, with the release that dropped the file.
//   desktop-daemon/src/agents-direct.cjs  K3-09 M1  (Ajustes → Agentes runs the engine's agents-direct)
//   desktop-pi/ask-tool.cjs               AC-08/K-F (Koda stopped shipping the Pi ask tool)
const RETIRED_FILES = Object.freeze(['desktop-daemon/src/agents-direct.cjs', 'desktop-pi/ask-tool.cjs']);
// What an update retires per file and --uninstall takes away: the two named retirements plus the 0.2.x package trees
// (K3-09 M6c-1). One closed list, so install.sh reads it once from the runtime's node (or, for --uninstall, the
// installed runtime's node) and never carries a copy of its own.
const RETIRED_ALL_FILES = Object.freeze([...RETIRED_FILES, ...RETIRED_LEGACY_FILES]);
function checkInstalledLayout(dir) {
  const problems = [];
  // Do not write through a symlink anywhere in the destination's ancestor chain.
  for (let p = path.resolve(dir); ; p = path.dirname(p)) {
    if (fs.existsSync(p) || (() => { try { fs.lstatSync(p); return true; } catch { return false; } })()) {
      const stat = fs.lstatSync(p);
      if (stat.isSymbolicLink()) problems.push(`${p} is a symlink`);
      else if (!stat.isDirectory()) problems.push(`${p} is not a directory`);
    }
    if (path.dirname(p) === p) break;
  }
  if (problems.length || !fs.existsSync(dir)) return problems;
  const audit = path.join(dir, USER_AUDIT_DIR);
  let keepAudit = false;
  try { keepAudit = isUserAuditDir(audit); } catch { keepAudit = false; }
  const entries = stageEntries(dir, problems, '', 'runtime'); // PREFIX/runtime is the one unenumerated dir
  const ours = file => keepAudit && (file === USER_AUDIT_DIR || file.startsWith(`${USER_AUDIT_DIR}/`));
  // K3-09 M6c-1: an install laid down by 0.2.0-0.2.2 also holds the retired package trees. They are tolerated — the files
  // only as regular files at those exact paths, the directories only as REAL directories at those exact paths (stageEntries
  // already refused a symlink or a special file above) — so an update can run and retire them. Anything else under them
  // is still an unexpected entry and refuses the install.
  for (const file of entries.files) if (![...STAGED, 'receipt.json', ...RETIRED_ALL_FILES].includes(file) && !ours(file)) problems.push(`unexpected installed file: ${file}`);
  for (const sub of entries.dirs) if (![...STAGED_DIRS, ...RETIRED_LEGACY_DIRS].includes(sub) && sub !== 'runtime' && !ours(sub)) problems.push(`unexpected installed directory: ${sub}`);
  return problems;
}
// Abito 0.1.2 wrote its hook-install audit log into the install prefix (`<prefix>/audit/*.jsonl`). An upgrade keeps those
// records instead of refusing to install: tolerated ONLY as a private folder (0700, ours, not a link) of private regular
// files (0600, ours, single link, no subfolders). Anything else there is still an unsafe layout.
const USER_AUDIT_DIR = 'audit';
function isUserAuditDir(dir) {
  const me = process.getuid ? process.getuid() : null;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077) || (me !== null && st.uid !== me)) return false;
  for (const name of fs.readdirSync(dir)) {
    const f = fs.lstatSync(path.join(dir, name));
    if (!f.isFile() || f.isSymbolicLink() || f.nlink !== 1 || (f.mode & 0o077) || (me !== null && f.uid !== me)) return false;
  }
  return true;
}
// ---- K2-13 (S8, S15; decisions L22/L23): no TTS path in a shipped binary -----------------------
// sherpa-onnx's default libraries carry the text-to-speech path: piper_phonemize and espeak-ng (GPL-3.0). Koda only
// recognises speech, so `build.rs` stages the upstream libraries built with -DSHERPA_ONNX_ENABLE_TTS=OFF and the crate
// links those. A silent fallback to the TTS build (a build started outside apps/desktop-tauri, so .cargo/config.toml is
// not read) used to happen without a trace; the bytes of the shipped binaries are the last word on it.
const TTS_SYMBOLS = ['espeak_', 'piper_phonemize', 'piper-phonemize'];
/**
 * Streams a binary and returns the first TTS symbol it carries, or null. The file is read in chunks with an
 * overlap (a release binary is hundreds of megabytes: it is never loaded whole).
 */
function ttsSymbolsIn(file) {
  const needles = TTS_SYMBOLS.map((s) => Buffer.from(s, 'latin1'));
  const overlap = Math.max(...needles.map((n) => n.length)) - 1;
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024 + overlap);
    let carry = Buffer.alloc(0);
    for (let offset = 0; offset < size; offset += 4 * 1024 * 1024) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, offset);
      if (read <= 0) break;
      const window = Buffer.concat([carry, chunk.subarray(0, read)]);
      for (let i = 0; i < needles.length; i += 1) if (window.includes(needles[i])) return TTS_SYMBOLS[i];
      carry = window.subarray(window.length - overlap);
    }
  } finally {
    fs.closeSync(fd);
  }
  return null;
}
/**
 * The TTS-free problems of `[{name, file}]`: empty when every named binary is clean. A missing file is the caller's
 * problem (existence is checked where the file set is checked), so it is skipped here.
 */
function verifyTtsFree(entries) {
  const problems = [];
  for (const { name, file } of entries) {
    const found = ttsSymbolsIn(file);
    if (found) problems.push(`${name} contains «${found}»: it carries sherpa-onnx's TTS path (espeak-ng GPL-3.0 / piper_phonemize); build from apps/desktop-tauri, where .cargo/config.toml links the TTS-free archives`);
  }
  return problems;
}

function verifyStage(dir, { sourceCrate } = {}) {
  const problems = [];
  const receiptPath = path.join(dir, 'receipt.json');
  if (!fs.existsSync(receiptPath)) return ['receipt.json missing'];
  if (fs.lstatSync(receiptPath).isSymbolicLink()) return ['receipt.json is a symlink'];
  let receipt;
  try { receipt = readJson(receiptPath); } catch (e) { return [e.message]; }
  if (receipt.identifier !== IDENTIFIER) problems.push('receipt identifier mismatch');
  if (!String(receipt.r6_sha256 || '').startsWith(R6_PREFIX)) problems.push('receipt R6 pin mismatch');
  const prov = receipt.provenance || {};
  if (!/^[0-9a-f]{40}$/.test(prov.head || '')) problems.push('receipt has no git HEAD');
  if (prov.clean !== true) problems.push('receipt does not attest a clean tree');
  const entries = stageEntries(dir, problems);
  if (JSON.stringify(entries.files.filter(f => f !== 'receipt.json')) !== JSON.stringify([...STAGED].sort()) ||
      JSON.stringify(entries.dirs) !== JSON.stringify([...STAGED_DIRS].sort())) problems.push(`unexpected stage entries: ${entries.files}; directories: ${entries.dirs}`);
  if (JSON.stringify(Object.keys(receipt.files || {}).sort()) !== JSON.stringify([...STAGED].sort())) problems.push('receipt lists a different set of files');
  if (problems.some(p => /symlink/.test(p))) return problems; // never read through a linked ancestor
  for (const name of STAGED) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) { problems.push(`${name} missing`); continue; }
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) problems.push(`${name} is not a regular file`);
    if (POSIX_MODES() && (stat.mode & 0o022)) problems.push(`${name} is group/world writable`);
    if (sha256File(file) !== (receipt.files || {})[name]) problems.push(`${name} hash differs from the receipt`);
  }
  if (fs.existsSync(path.join(dir, 'koda-launcher')) && fs.readFileSync(path.join(dir, 'koda-launcher'), 'utf8') !== launcherText()) problems.push('launcher differs from the closed template');
  const desk = path.join(dir, `${IDENTIFIER}.desktop`);
  if (fs.existsSync(desk) && fs.readFileSync(desk, 'utf8') !== desktopText()) problems.push('desktop entry differs from the closed template');
  const bin = path.join(dir, 'koda');
  if (fs.existsSync(bin)) {
    const bytes = fs.readFileSync(bin);
    if (sourceCrate && bytes.includes(Buffer.from(sourceCrate))) problems.push('binary embeds the source-tree path');
    for (const marker of ['--remote-debugging', 'devtools://', 'Prueba M3: propuesta servida por el backend falso', 'KODA_PROBE', 'XTEST', 'abito-validator-fake-terminal-launcher']) if (bytes.includes(Buffer.from(marker))) problems.push(`binary contains «${marker}» (devtools/probe/fake)`);
    for (const prefix of [process.env.HOME && `${process.env.HOME}/.cargo`, process.env.HOME && `${process.env.HOME}/Apps`].filter(Boolean)) if (bytes.includes(Buffer.from(prefix))) problems.push(`binary embeds the build machine path ${prefix}…`);
    if (POSIX_MODES() && !(fs.statSync(bin).mode & 0o100)) problems.push('binary is not executable');
  }
  const helper = path.join(dir, TRANSCRIBE_BIN);
  if (fs.existsSync(helper)) {
    const bytes = fs.readFileSync(helper);
    if (sourceCrate && bytes.includes(Buffer.from(sourceCrate))) problems.push(`${TRANSCRIBE_BIN} embeds the source-tree path`);
    if (POSIX_MODES() && !(fs.statSync(helper).mode & 0o100)) problems.push(`${TRANSCRIBE_BIN} is not executable`);
  }
  // K2-13: the two shipped binaries must not carry espeak-ng or piper_phonemize (see verifyTtsFree).
  problems.push(...verifyTtsFree([['koda', bin], [TRANSCRIBE_BIN, helper]]
    .filter(([, file]) => fs.existsSync(file))
    .map(([name, file]) => ({ name, file }))));
  return problems;
}

// ---- provenance ------------------------------------------------------------
const cp = require('node:child_process');
function git(crate, args) {
  const r = cp.spawnSync('git', args, { cwd: crate, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}
/** The build must come from committed bytes: any tracked change OR untracked
 *  (non-ignored) file under the crate fails the gate. */
function provenance(crate) {
  const dirty = git(crate, ['status', '--porcelain', '--untracked-files=all', '--', '.']).split('\n').filter(Boolean);
  return { head: git(crate, ['rev-parse', 'HEAD']).trim(), clean: dirty.length === 0, dirty };
}
function requireClean(crate) {
  const p = provenance(crate);
  if (!p.clean) throw new Error(`working tree is not clean under the product paths (${p.dirty.length} entries); build from a clean checkout:\n  ${p.dirty.slice(0, 8).join('\n  ')}`);
  return p;
}

module.exports = { provenance, requireClean, FORBIDDEN_ENV_PATTERN, ALLOWED_ABITO, R6_PREFIX, IDENTIFIER, FRONTEND_FILES, EXPECTED_PERMISSIONS, RUNTIME_ARCHIVE, TRANSCRIBE_BIN, STAGED, STAGED_DIRS, checkInstalledLayout, RETIRED_FILES, RETIRED_LEGACY_FILES, RETIRED_LEGACY_DIRS, RETIRED_ALL_FILES, sha256, sha256File, verifyTtsFree, ttsSymbolsIn,
  checkR6, checkFrontend, checkConfig, launcherText, desktopText, verifyStage };
