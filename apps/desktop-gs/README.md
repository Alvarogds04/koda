# Gentle Shell source producer for the Koda island (AVISOS-03 T2 + T3)

This directory is a **Node producer**, not a desktop app: it carries **no dependencies** (Node builtins only)
and emits QP/1 frames to the island using the same client plumbing and config the other producers use
(`apps/desktop-pi`, `apps/desktop-harness`: identity, endpoint discovery and socket checks are required from
`apps/desktop-harness/src/`). It reads a local Gentle Shell server over loopback with `GET` and posts an
answer back to Gentle Shell only when the island answers a question this producer asked.

**T2 scope (read):** normalize Gentle Shell sessions and dialogs into the island's model, send `attention` for
«te necesita» and `question`/`question_cancel` for pending dialogs, and hand the island's `answer` frame to
`onAnswer(handler, { deadline })`.

**T3 scope (answer):** `bin/koda-gs-source.cjs` registers `GsAnswerer` (`src/answer.cjs`) as that handler.

## Run

```sh
# Gentle Shell must be the host with phone access enabled AND started with --web-local
# (gentle-shell-server start --web=<port> --web-local). Koda never forges Tailscale-User-Login.
KODA_GS_WEB_URL="http://127.0.0.1:<port>/<prefix>" \
KODA_SOCKET_DIR=/absolute/private/new-root \
node apps/desktop-gs/bin/koda-gs-source.cjs
```

`SIGTERM`/`SIGINT` stop all streams and exit 0. Logs go to stdout, always redacted (`<prefix>`); the web
prefix never appears in a log line or an error. An HTTP 403 means the server was started without
`--web-local` (or the caller is not on its pages) and is reported with that instruction.

## Configuration

| Variable | Meaning and default |
| --- | --- |
| `KODA_GS_WEB_URL` | Full URL **including** the secret prefix: `http://127.0.0.1:<port>/<prefix>`. A tailscale-serve `https://<machine>.<tailnet>.ts.net/<prefix>` URL is also accepted (its own Host name). When absent, the state dir is read instead. |
| `XDG_STATE_HOME` / `HOME` | Fallback resolution: `<state>/web.json` (`enabled: true`, `port`) and `<state>/web-prefix` (owner-only 0600) under `gentle-shell-server/`; re-read before every request that carries the prefix (see below). |
| `KODA_SOCKET_DIR` / `KODA_DESKTOP_SOCKET` | Same island endpoint settings as `apps/desktop-pi` and `apps/desktop-harness` (`<runtime>/p-XXXXXX/s` or its `endpoint.json` handoff). Resolved on every island connection. |

## State re-read before every request that carries the prefix (state-dir source)

Before every SSE connect/reconnect and every island answer POST, retry POST and recovery GET /api/session the daemon re-reads the state dir
(`web.json` + `web-prefix`) and uses the CURRENT port and prefix (a rebound server on a new port is
followed). `web.json` carries only `{enabled, port}` (no pid or owner field), so liveness is the
server's own local endpoint in that state dir: `server.sock` on Unix (removed on clean exit, refuses a
connect when stale) or `server.port` + loopback TCP on Windows; the probe sends no bytes and never
the prefix. If the state says Gentle Shell is not running (missing/invalid state or no live endpoint)
the daemon does not send the prefix: it logs a redacted line and retries on the 1..30 s backoff.

**Residual risk:** an explicit `KODA_GS_WEB_URL` is resolved once, never re-checked, so a process
that takes that port would still receive the prefix on an SSE reconnect (a known read-side limit).
For answers, explicit-URL mode keeps the stream-liveness proof (see T3 below) and the accepted limit
**R1-001**: explicit-URL mode cannot prove the POST recipient is the same server instance (the small
check-to-POST window and port reuse), acceptable for a single-user loopback tool. There is also a
small check-to-request window in state mode. The answer side awaits the same refresher before every
POST, retry POST and recovery GET: when Gentle Shell is not running nothing is sent and the pending
answer is retried until the dialog deadline (never dropped on a transient probe failure).

## What it reads and sends

- `GET /<prefix>/api/events` (SSE `machines`): a `waiting` session is «te necesita». It sends one `attention`
  notice per waiting session (title `Gentle Shell te necesita`, no question detail) and opens
  `GET /<prefix>/api/session?machine=&session=` (SSE) for that session only. An `attention` counts as sent
  only after its socket write succeeds; a receiver that closes right after `READY` is treated as unavailable
  and the notice is retried.
- Session SSE: `snapshot.questions` and dialog `record`s (`select`/`confirm`/`input`/`editor` only; `notify`
  and other fire-and-forget records are ignored), `resolved` and `ended`. Every reconnect resyncs from
  `snapshot.questions`; a question is emitted once per `(machine, session, question id)`.
- Frames to the island (`agent: gentle-shell`): `question` (select options become wire tokens `opt-N` with the
  GS label, colliding truncated labels keep their tail; options whose visible text cannot be told apart
  (no index suffix) are not offered and are left to Gentle Shell; `confirm` becomes an Allow/Deny card; `input`/`editor` are free text; a select with fewer than 2 or
  more than 4 options is offered as free text listing them), `question_cancel` when GS resolves/ends the
  dialog elsewhere, `attention_clear` when the session stops waiting. An `attention_clear` is retried with
  the same 1..30 s backoff until the island accepts it (one pending clear per session key, at most 256,
  oldest evicted first); it is dropped if the session starts waiting again before it lands or the producer
  stops. One island question is in flight at a time (the island keeps one global slot); the rest wait in order.
- Reconnect backoff for both SSE streams: 1, 2, 4, 8, 16, 30 s (capped), reset after a 200 response. The
  SSE idle timeout is 30 s, above Gentle Shell's 15 s `: keep-alive`.
- Bot vs session identity is **not** in the Gentle Shell web payloads; it is never invented here.
- **The session folder (AVISOS-03 T7):** the local (`id: "this"`) session `cwd` rides the QP/1 `attention`/`question` frames as the additive, optional `cwd` field (absolute, ≤2048 UTF-8 bytes, no control characters — `wireCwd`). The capability is negotiated, not guessed: the producer opts in with `"cwd":1` in `hello` (notice lane) or `questions_hello` (question lane) and sends `cwd` only when the ready reply grants it with `"cwd":true`; a plain reply gets baseline frames. An old island that refuses the unknown opt-in key closes the socket before any notice or question is sent, so the producer reconnects ONCE with the baseline handshake and remembers the resolved socket path (`p-XXXXXX/s`) as cwd-less until a new socket appears.

## What it answers (T3)

An island `answer` for a question this producer asked is posted to Gentle Shell's `/<prefix>/api/answer` or
`/<prefix>/api/approve` with the exact bodies from the T1 RESULT.md §4 (same loopback Host, `application/json`,
never a forged `Tailscale-User-Login`, prefix never logged):

| Island answer | GS request |
| --- | --- |
| `select` option (including GS permission selects with Allow/Deny labels) | `POST /api/answer` `{"machine","session","id","value":"<exact option>"}` |
| `confirm` Allow / Deny | `POST /api/approve` `{"machine","session","id","confirmed":true\|false}` (`/api/approve` refuses non-confirm questions) |
| `input` / `editor` text | `POST /api/answer` `{"machine","session","id","value":"<text>"}` |
| island cancels the dialog | `POST /api/answer` `{"machine","session","id","cancelled":true}` |

- Success is **only** HTTP 200 `{"ok":true}`. HTTP 200 with `{"error":...}` is a refusal (expired, already
  answered, wrong id): the question is dropped silently (never re-posted, never asked again on a snapshot
  resync) and a redacted line is logged.
- An answer goes only to the Gentle Shell server instance that asked the dialog: its identity is
  `state:<port>:<server.sock inode>:<ctimeMs>` (Windows `server.port`) or `env:<protocol>//<hostHeader>`,
  captured inside `GsSource` when the SSE/session stream that carried the dialog was opened (never read from
  the shared mutable web config afterwards), so a record from an old draining stream keeps the old identity;
  on a mismatch (restart, same or new port) it is dropped, redacted log line and status `refused` (never
  retargeted).
- Second condition, **explicit-URL mode only**: each session stream connection has an epoch (incremented
  on every (re)connect) recorded with the dialog, and the answer is delivered only while that same
  connection is still live at send time. If the stream dropped or reconnected since the dialog was seen,
  the answer is refused (status `refused`, redacted log line, no request): in explicit-URL mode the
  identity is address-only and the live stream is the only instance proof (accepted limit **R1-001**:
  it cannot cover the check-to-POST window or port reuse, acceptable for a single-user loopback tool).
  A snapshot resync after a reconnect to the SAME server instance re-binds a pending dialog to the new
  epoch, so it can still be answered; a different instance never inherits it. In **state-dir mode** a
  dropped or reconnected stream alone never refuses: `refresh()` is awaited first and the answer is
  refused only when the refreshed `state:<port>:<ino>:<ctime>` identity differs from the one recorded
  for the dialog (the identity check, never the epoch); when it matches, delivery continues through the
  pause/retry/recovery path (a recovery GET before any new POST when the outcome is unknown).
- HTTP 502 or a POST timeout is outcome **unknown**: the producer re-reads `GET /<prefix>/api/session` and
  its first `snapshot` before any retry, also after a failed probe (unknown state kept: no blind POST; that
  recovery counts as an attempt). If the dialog is gone it is treated as answered; otherwise it retries at
  most twice (1000 ms then 2000 ms via the injectable clock) and then logs outcome unknown.
- The dialog `deadline` is re-checked before each request and after every awaited refresh/snapshot.
- Answers are serialized per machine+session (one in flight) and a repeated question id is never posted twice:
  the posted question keys are never evicted for the producer's lifetime.
- A dialog's optional `timeout` is honoured: after it nothing is posted and the question is cleared (the
  island gets `question_cancel` with reason `expired`).

## Claude Code source (T8, S5/S8)

`bin/koda-claude-source.cjs` is the installer entry for the Claude Code source: it writes the existing Koda
`PermissionRequest` hook into `~/.claude/settings.json` (`--user`) or an explicit `--settings <abs path>` with
**timeout 600** (fixed; a caller `--timeout-sec` is a usage error, exit 64). It reuses the existing Koda installer core
and hook adapter (`apps/desktop-harness/src/install-claude.cjs`, `apps/desktop-harness/bin/koda-hook.cjs`): no second
settings.json writer exists, so the patch is byte-exact outside `hooks`, the file is backed up, and an older Koda entry
(`abito-hook.cjs ... --timeout-sec 35`) is replaced in place rather than duplicated. Besides `PermissionRequest`
(timeout 600) the reused installer also adds Koda's existing `SessionStart` (timeout 5) and `Stop` (timeout 15) hook
groups; other user hooks and events stay untouched. Dry run by default; `--apply` asks for the typed confirmation word
and prints `Backup:` and a `Rollback:` command (how to undo). `--remove` (with `--apply`) removes only the Koda entries.

```sh
node apps/desktop-gs/bin/koda-claude-source.cjs install --user              # preview; nothing is written
node apps/desktop-gs/bin/koda-claude-source.cjs install --user --apply      # asks for the typed word
node apps/desktop-gs/bin/koda-claude-source.cjs install --user --remove --apply
```

The installed entry runs `node <abs>/bin/koda-hook.cjs claude permission-request --timeout-sec 600`, which asks the
island over the QP/1 question lane and answers with the exact `allow` / `deny` decision only (no `updatedInput` or
`updatedPermissions` is emitted for a permission). The entry uses Claude's exec form (`command` + `args`), which
Claude Code runs as `command` with `args` as argv (docs: "Exec form runs when `args` is present." —
https://code.claude.com/docs/en/hooks; verified on 21-dic with real Claude Code 2.1.351 in an isolated HOME: both a
`UserPromptSubmit` and a `PermissionRequest` hook written as `command` + `args` executed the script with its exact
argv). The existing Claude adapter still caps the island card at 60 s under that 600 s hook budget. Tests use an isolated fake QP/1 island (`test/fake-receiver.cjs`) and a fresh 0700
HOME under `/run/user/<uid>`; the real `~/.claude/settings.json` is never touched. **UNVERIFIED:** the real Claude
desktop app, macOS and Windows, and cloud sessions (they do not read local hooks).

## Codex source (T9, S6/S8)

`bin/koda-codex-source.cjs` is the installer entry for the Codex source: it writes the existing Koda Codex hooks into
`~/.codex/hooks.json` (`--user`) or an explicit `--settings <abs path>` with **timeout 120** (fixed; a caller
`--timeout-sec` is a usage error, exit 64). It reuses the existing Koda Codex installer core and hook adapter
(`apps/desktop-harness/src/install-codex.cjs`, `apps/desktop-harness/bin/koda-hook.cjs`): no second hooks.json writer
exists, so the patch is byte-exact outside `hooks`, the file is backed up, and an older notice-era Koda entry
(`abito-hook.cjs ... codex permission-request`, timeout 5) is replaced in place rather than duplicated. Besides
`PermissionRequest` (timeout 120, statusMessage «Esperando tu respuesta en Koda») the reused installer also adds Koda's
`PreToolUse` (`request_user_input`, timeout 5), `PostToolUse` (timeout 5) and `Stop` (timeout 15) groups; other user hooks
and events stay untouched. **Trust review:** Codex trusts a hook by its hash, so every new or changed entry stays untrusted
(«Hooks need review») until it is reviewed: the preview and the applied install print that guidance — open Codex, run
`/hooks` and trust the Koda hooks again (the installer never touches `~/.codex/config.toml`). Dry run by default;
`--apply` asks for the typed confirmation word and prints `Backup:` and a `Rollback:` command (how to undo). `--remove`
(with `--apply`) removes only the Koda entries.

```sh
node apps/desktop-gs/bin/koda-codex-source.cjs install --user              # preview; nothing is written
node apps/desktop-gs/bin/koda-codex-source.cjs install --user --apply      # asks for the typed word
node apps/desktop-gs/bin/koda-codex-source.cjs install --user --remove --apply
```

The installed entry runs `<node> <abs>/bin/koda-hook.cjs codex permission-request --timeout-sec 120` as a shell command
string (Codex entries have no `args` array), which asks the island over the QP/1 question lane and answers with the exact
wrapped `hookSpecificOutput` `allow` / `deny` decision only (no `updatedInput` or `updatedPermissions`; the existing
Codex adapter caps the island card at 115 s under that 120 s hook budget). Verified on 21-dic with real codex-cli 0.171.0
in an isolated `CODEX_HOME` (copied `auth.json` shredded afterwards): `hooks/list` reported the four entries untrusted
with their hashes; after trusting them in the isolated `config.toml`, a `codex app-server` turn whose `PermissionRequest`
hook answered `allow` from a fake QP/1 island ran the command (marker file created), one that answered `deny` blocked it
(no marker), and the app-server client received no approval request. Tests use an isolated fake QP/1 island
(`test/fake-receiver.cjs`) and a fresh 0700 HOME under `/run/user/<uid>`; the real `~/.codex` is never touched.
**UNVERIFIED:** the real Codex desktop app, the interactive Codex TUI (managed daemon), Codex `exec` (never asks
approvals in 0.171.0), macOS and Windows, and cloud sessions.

## Tests

```sh
cd apps/desktop-gs && npm test    # node --test test/*.test.cjs, no network, no real GS/island
```

`test/fake-gs.cjs` is an in-process HTTP+SSE Gentle Shell (same shapes as the T1 spike RESULT.md: records
every request and POST body, scripts success/200-error/502/held responses and the pending-dialog snapshot set)
and `test/fake-receiver.cjs` is the QP/1 island receiver. The fake
receiver's socket lives in an excluded `.test-*` directory inside this package (the island endpoint checks
refuse a world-writable directory chain like `/tmp`); each test removes it in teardown.

**UNVERIFIED:** a real Gentle Shell server (only the T1 spike's isolated server was used), the real Koda
island/Tauri receiver and UI, Windows/macOS (endpoint/pipe transport), Tailscale-serve HTTPS, and a real
answer against a live GS permission dialog (only the isolated fake GS here).
