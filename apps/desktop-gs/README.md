# Gentle Shell source producer for the Koda island (AVISOS-03 T2)

This directory is a **Node producer**, not a desktop app: it carries **no dependencies** (Node builtins only)
and emits QP/1 frames to the island using the same client plumbing and config the other producers use
(`apps/desktop-pi`, `apps/desktop-harness`: identity, endpoint discovery and socket checks are required from
`apps/desktop-harness/src/`). It reads a local Gentle Shell server over loopback and is **read-only**: every
request it sends to Gentle Shell is a `GET`. Answering (`/api/answer`, `/api/approve`) is T3.

**T2 scope:** normalize Gentle Shell sessions and dialogs into the island's model, send `attention` for
«te necesita» and `question`/`question_cancel` for pending dialogs, and hand the island's `answer` frame to
`onAnswer(handler)`. The `bin/koda-gs-source.cjs` daemon registers a handler that only logs
`answer received (T3)`; nothing is posted back to Gentle Shell.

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
| `XDG_STATE_HOME` / `HOME` | Fallback resolution: `<state>/web.json` (`enabled: true`, `port`) and `<state>/web-prefix` (owner-only 0600) under `gentle-shell-server/`. |
| `KODA_SOCKET_DIR` / `KODA_DESKTOP_SOCKET` | Same island endpoint settings as `apps/desktop-pi` and `apps/desktop-harness` (`<runtime>/p-XXXXXX/s` or its `endpoint.json` handoff). Resolved on every island connection. |

## What it reads and sends

- `GET /<prefix>/api/events` (SSE `machines`): a `waiting` session is «te necesita». It sends one `attention`
  notice per waiting session (title `Gentle Shell te necesita`, no question detail) and opens
  `GET /<prefix>/api/session?machine=&session=` (SSE) for that session only.
- Session SSE: `snapshot.questions` and dialog `record`s (`select`/`confirm`/`input`/`editor` only; `notify`
  and other fire-and-forget records are ignored), `resolved` and `ended`. Every reconnect resyncs from
  `snapshot.questions`; a question is emitted once per `(machine, session, question id)`.
- Frames to the island (`agent: gentle-shell`): `question` (select options become wire tokens `opt-N` with the
  GS label; `confirm` becomes an Allow/Deny card; `input`/`editor` are free text; a select with fewer than 2 or
  more than 4 options is offered as free text listing them), `question_cancel` when GS resolves/ends the
  dialog elsewhere, `attention_clear` when the session stops waiting. One island question is in flight at a
  time (the island keeps one global slot); the rest wait in order.
- Reconnect backoff for both SSE streams: 1, 2, 4, 8, 16, 30 s (capped), reset after a 200 response. The
  SSE idle timeout is 30 s, above Gentle Shell's 15 s `: keep-alive`.
- Bot vs session identity is **not** in the Gentle Shell web payloads; it is never invented here.

## Tests

```sh
cd apps/desktop-gs && npm test    # node --test test/*.test.cjs, no network, no real GS/island
```

`test/fake-gs.cjs` is an in-process HTTP+SSE Gentle Shell (same shapes as the T1 spike RESULT.md, records
every request so tests prove GET-only) and `test/fake-receiver.cjs` is the QP/1 island receiver. The fake
receiver's socket lives in an excluded `.test-*` directory inside this package (the island endpoint checks
refuse a world-writable directory chain like `/tmp`); each test removes it in teardown.

**UNVERIFIED:** a real Gentle Shell server (only the T1 spike's isolated server was used), the real Koda
island/Tauri receiver and UI, Windows/macOS (endpoint/pipe transport), Tailscale-serve HTTPS, and T3's
answer path (`/api/answer`, `/api/approve`) which is not implemented here.
