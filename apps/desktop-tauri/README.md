# Abito island — Electron → Rust + Tauri, units M1b (host/bridge) + M2 (Pi transport) + M3 (approval lane)

Skeleton of the Abito desktop island as a normal Cargo project with Tauri v2
(`tauri-build` in `build.rs`, static `frontendDist`, **no npm, no
node_modules, no cargo-tauri CLI**). Transparent, undecorated, always-on-top
X11 window hosting Abito's own R7 clay character with free drag and edge docking.

## R7 character states (#347)

The seven R6 public names/order and existing looks remain, with eight own clay states appended
(15 total). Real pending approvals/questions outrank active chat, existing errors, a neutral
1800 ms new-turn-finished presentation, and 60 s idle sleep. Sending a decision is never success.
`working/searching/ratelimit` are preview-only until real producers exist. #304's explicit
opt-in system-motion preference remains; honored reduction shows the correct static pose.
See [state/producer contract](../../docs/r6-states-mapping.md) and the coordinator-owned T6
native evidence gate. No Mochi assets/design/sounds, new dependencies or native drag edits.

Focused check: `node test-node/character-states-check.cjs`. Debug-only browser preview:
`tests/character-preview.html` (not shipped); use its manual next-frame control or each static pose.
Node tests are not native clipping, motion/CPU or real producer-roundtrip proof.

Every check at once, from the repo root: `node run-node-checks.cjs` — `--jobs N` runs N checks at once (default 1, in the
selected order; each check keeps its own process, wall-clock cap and process-tree kill), and `--shard i/N` splits the set
for CI. Exit code = number of failed checks. `--balanced` (with `--shard`) splits it by MEASURED time instead of position,
over `test-node/check-timings.json` (check → seconds, 5 s for a check the table does not know), so the CI shards finish
together: refresh the table with `node run-node-checks.cjs --jobs 1` on a 32-core Linux machine and turn each
`ok   test-node/<file> (<secs>s)` line into `<file>: <ceil(secs)>`. `--no-browser` drops the checks that drive a real
browser (except the platform-specific ones) — CI runs those on Linux only (human decision, 20-nov-2026).

Unit **M1b** adds the host/bridge layer on top of the M1a skeleton: the
`window.desktop.*` facade over Tauri invoke/events, the Electron validation
gate ported to Rust with unit tests, lifecycle (single instance, work-area
re-clamp, clean quit), a least-privilege capability and a strict CSP.

Unit **M2** adds the Pi → desktop notice transport: the Unix-domain-socket
receiver ported from `transport.cjs`/`core.cjs` with the SAME wire format and
limits, tested first (RED → GREEN) and integration-tested over real sockets,
the now-wired `dismiss` verb, and display-only Sileo-style notice text in the
island. The Node producer (`pi-extension.ts`/`adapter.cjs`) is unchanged.

The least-privilege capability (`capabilities/main.json`) covers both native
webviews: `"main"` (the island) and `"settings"` (created in Rust by
`src/settingswindow.rs`). Both get exactly two permissions —
`core:event:allow-listen` and `core:event:allow-unlisten` — so the settings
window can subscribe to live state events; everything else stays denied. The
packaging gate pins the exact window list and permission set
(`packaging/lib.cjs`, `EXPECTED_WINDOWS`/`EXPECTED_PERMISSIONS`).

Unit **M3** ports the approval lane — Electron's `main.cjs` HTTP authority —
to Rust: the `bridge.json` credential read, the in-memory session cookie, the
5 s-deadline HTTP client with manual redirects and abort-on-quit, the
"only known rejected requests may be retried, never a network failure"
auth ladder, polling (health + proposals), the pinned proposal card, and the
wired `allow`/`deny`/`choose` verbs. The WebView only ever sends the human's
click; Rust re-validates card id, expiry and `payload_hash` before `/execute`.

## Blob catalog (#345, F031/F032)

The [blob model](../../docs/pills.md) contains 25 stable identities, one main
workspace choice and up to four declarations. Choices are local, explicitly
**not connections**; services remain unavailable without a real producer.
Run `node apps/desktop-tauri/test-node/pill-catalog-check.cjs` from the repo root
for the offline model checks; `node apps/desktop-tauri/test-node/pills-check.cjs`
executes the actual overview/settings scripts against a local fake DOM/IPC.
Use **Ajustes → Blobs** to set the main and declare/remove choices. The overview
shows main plus declarations in catalog order and keeps its existing host
connection, notices and decision controls. Per-blob colour overrides are
documented in the next section (#346). The UI copy calls these choices
**blobs** (the main one is the blob principal); the stored keys, wire fields,
file names and test ids keep their shipped `pill` names (#415).

## #346 — per-blob colours (F033 palette override)

Every visible blob may wear one of the five palette colours, chosen by the human
in **Ajustes → Blobs**. The mechanism is closed end to end and the model lives
with the rest of the blob docs in [docs/pills.md](../../docs/pills.md).

- **One vocabulary, no raw values.** The only accepted colours are the five names
  `green | blue | mint | orange | purple`: `COLORS` in `src/prefs.rs` and
  `PALETTE` in `frontend/avatar-colors.js` — the same set the Dot uses. No hex,
  rgb, CSS text or user string is ever stored, transported or painted; the model
  answers only an already-validated name or the empty string (`colorOf`).
- **Typed field.** `prefs.json` gains an optional `pill_colors` map
  (blob id → palette name). Unknown blob ids and off-set colours drop on load —
  the `main_pill` reading rule mirrored — and absent or empty never writes the
  key, so untouched files keep their bytes and a hostile value can never destroy
  the stored catalogue or any other known field.
- **Two closed commands.** `{"action":"set_pill_color","id":"agent_amp","color":"purple"}`
  (exactly three keys) and `{"action":"clear_pill_color","id":"agent_amp"}` (exactly
  two). Both validate the offered catalog id and the palette name in
  `parse_command` and again in `apply`; wrong arity, an unoffered id (Apple Music,
  Claude Desktop on Linux), a sixth name, `""`, a prototype key or a non-string is
  `invalid_schema` with no persistence and no publication.
- **Projection.** The `prefs_action` view and the `prefs:state` event carry
  `pillColors` beside `avatarColors`: already-validated names only, nothing new or
  sensitive crosses the wire.
- **UI.** Each offered row in **Ajustes → Blobs** gets a closed select with the
  five colour names plus a selectable **Sin color**, which dispatches
  `clear_pill_color` — the escape hatch the avatar does not need, because there
  the default is itself one of the five while a colourless blob must stay
  reversible. The overview paints `data-color` only from the validated name, and
  `style.css` maps the five names to the never-themed `--dot-*-2` identity tokens
  as borders: both #380 palettes show the same colour, hover/pressed blob rules
  stay untouched, and the blob keeps its name text and aria — colour never
  carries meaning alone.
- **Checks.** `pill-catalog-check.cjs` and `pills-check.cjs` pin the model gates
  and the DOM/event boundary (set/clear writes, hostile values never paint);
  `settings-view-check.cjs`, `theme-check.cjs` and `avatar-colors-check.cjs` stay
  green as regression evidence; `sound-wiring-check.cjs` pins the `pillColors`
  DTO shape beside `avatarColors`; `cargo test --lib f033_` (from
  `apps/desktop-tauri`) pins catalogue survival, arity and field isolation. Only
  a human on a real preview can prove legibility of each colour on both palettes.

## #415 — the human reads «blobs»; creatable blobs (WU1/WU2)

Every visible word the UI speaks is **blob** (Ajustes tab «Blobs», «Blob
principal», notes, toasts, overview aria): WU1 renamed the copy only — the
stored keys (`main_pill`, `declared_pills`, `pill_colors`), wire fields, closed
actions, file names and test ids keep their shipped `pill` names, pinned by
`blobs-copy-check.cjs`.

WU2 lets the human create additional named blobs (e.g. «Abito GitHub»,
«Abito Reviewer», «Abito correo») in **Ajustes → Blobs → Tus blobs**. A created
blob is a label + optional #346 palette colour entry, in creation order — no new
agent behaviour, choosing never connects anything. The principal «Abito» is the
main blob: it can never be created or deleted.

- **Typed field.** `prefs.json` gains an optional `custom_blobs` list of
  `{name, color?}` — absent from a file nobody created a blob in, so untouched
  files keep their bytes. Names are bounded plain text (≤40 scalars, trimmed,
  no controls, never «Abito», unique case-insensitively, at most eight blobs);
  colours are `COLORS` names only; hostile stored entries drop on load like
  every hostile input.
- **Three closed commands.** `create_blob` (action + name + optional colour),
  `delete_blob` (action + name) and `set_blob_color` (action + name + colour or
  `""` to clear). The model gates mirror them pure (`createBlob`, `deleteBlob`,
  `setBlobColor` in `frontend/pills.js`): a refused write returns null and
  mutates nothing.
- **Projection.** `prefs_action` and `prefs:state` carry `customBlobs`
  (validated names + palette names or null); the overview renders them after
  the catalog order as label+colour buttons.
- **Relation to #327 specialists.** Specialists are CHAT roles (name +
  instructions + model, own `specialists.json` store and command set); blobs
  are overview/settings entries in `prefs.json`. No shared storage, no shared
  commands — only the same validation philosophy (bounded plain name, reserved
  principal identity refused).
- **Checks.** `pills-check.cjs` drives the real scripts: model gates (the three
  human examples accepted, duplicates/principal/cap refused without change),
  overview render, Ajustes create/delete/colour dispatch through the closed
  commands, synthetic-gesture refusals and failed-save recovery;
  `cargo test --lib prefs::` + `settingshost::settings_view_tests::f415_` pin
  round trips, byte preservation, hostile drops and the projection.

## Validador de pantalla y puerta de preview (#502)

**Antes de entregar una preview, usar esta puerta** desde `apps/desktop-tauri`:

```sh
node packaging/preview.cjs --out /tmp/abito-preview-nueva
# Repetir sin recompilar la variante de validación, sólo si sus fuentes no cambiaron:
node packaging/preview.cjs --skip-build --out /tmp/abito-preview-otra
```

El destino debe ser nuevo y estar bajo `/tmp`; nunca se sobrescribe una preview.
Primero se ejecuta el validador. Si alguna escena falla, imprime el informe español,
sale con código distinto de cero y **no crea el destino ni ofrece un comando de
lanzamiento**. Si no hay fallos, Cargo reutiliza la compilación offline de producción
(sin `probe`), se rechazan marcadores de validación en el binario, se prepara una
preview con sus helpers y se imprime su comando. No la inicia ni instala nada.
Esto es una preview de candidato con procedencia y huella en `preview.json`, **no un
paquete de distribución**: las puertas de árbol limpio y receipt de
`packaging/build.cjs` siguen intactas. Los scripts antiguos de desarrollo no son
esta puerta y no deben usarse para entregar una preview validada.

Para obtener sólo el informe y las capturas:

```sh
node packaging/validate.cjs
node packaging/validate.cjs --skip-build
node test-node/validate-gate-check.cjs
```

Requisitos locales: toolchain Cargo y dependencias ya disponibles offline, Node,
Xvfb, openbox, dbus-daemon, xprop, ffmpeg, Python 3 con Xlib y `/usr/bin/python3`
con PyGObject/Gio. Usar la configuración `SHERPA_ONNX_LIB_DIR` de la compilación
local. `--skip-build` rechaza binarios obsoletos por HEAD, huella de fuentes y hash.

### Qué demuestra

41 escenas con un PNG por escena e informe `report.json` y `probe.jsonl` en
`/tmp/abito-validate-*`. Cada línea dice **anda**, **falla (motivo)** o
**no verificable aquí (motivo)**. La última categoría no se cuenta como éxito ni
bloquea por sí sola la puerta; una escena ausente, un error de consola o una captura
ausente sí la bloquean.

| Área | Evidencia |
| --- | --- |
| Isla | Compactar, expandir, minimizar por clic y ocultar/mostrar sobre una ventana rival; siempre encima. |
| Chat y Pi | Dos turnos con modelo HTTP falso; snapshot tardío; sesiones, etiqueta de conexión, aviso y respuesta a pregunta por el socket real. |
| Ajustes | Engranaje público y las 15 páginas; controles reales y efectos observados. |
| GitHub | `gh` privado en PATH llama a un HTTP falso loopback; dato recibido y pill visible exigidos, nunca una cuenta real. |
| Spotify | MPRIS falso en el bus privado; título y estado en pantalla, dos clics play/pausa que llegan al falso. |
| Sonidos | `sound_action` list/reload y recepción de `sounds:changed`, sin errores de consola. |
| Dictado y voz | Estado de modelos ausentes y botón Descargar en sus páginas de Ajustes; no se descargan modelos. |
| Bandeja y autoinicio | Menú D-Bus real: Mostrar/Ocultar, cuatro opciones; toggle escribe y retira `.desktop` privado con `Name=Abito`. No pulsa Salir. |
| Personaje | Salida/regreso por los comandos compartidos con el toggle; ventana visible encima y luego oculta. |

El validador usa **otra pantalla Xvfb, nunca `DISPLAY=:0`**, con WM, bus D-Bus,
HOME y XDG privados. Los sockets Pi viven sólo en
`/run/user/1000/abito-validator-pi/<aleatorio>` (0700, retirado al terminar);
no toca `/run/user/1000/koda`. Los clics XTest pertenecen al proceso de
validación, nunca al binario entregado. El atajo comprueba el callback compartido,
no la entrega física de teclas por GNOME; el menú se activa por su exportación
D-Bus, no por un panel GNOME.

### Qué significa «no verificable aquí»

- **Correo y cuentas:** no hay keyring privado. `gmail_action` (`status`) solo tiene que
  responder con su forma cerrada (`{ok:false, reason:"keychain"}` sin llavero); no se leen
  claves reales ni se afirma que Gmail funcione.
- **Audio audible:** list/reload no demuestra que una persona oye el sonido.
- **Reconocimiento y micrófono:** sin modelos ni micrófono privado no se demuestra
  transcripción, wake word ni voz hablada. El portal de GNOME y la integración
  con su panel requieren una sesión de escritorio real.
- **Notas y teléfono:** la página se comprueba, pero sus controles están deshabilitados
  por el producto y no se atribuye funcionamiento a esas capacidades.

Un fallo real del producto permanece rojo con PNG y motivo; no se rebaja a
«no verificable» para entregar la preview. Por ejemplo, una pill declarada que no
aparece pese a recibir datos del servicio falso bloquea la puerta.

## HU-015 — Ajustes → Agentes without the engine (daemon-free hook route)

Each agent row (Claude Code, Codex, OpenCode, Copilot CLI, status-line relay) depends only on **its own hooks**.
Pi and the daemon are not involved: with no Pi (or no daemon) Claude Code and Codex are listed, installable and removable.

- `agent_action` takes `agents_list`, `hooks_preview`, `agent_connect`, `agent_disconnect` in `src/agents_direct.rs`
  (the page never asks the daemon for these; one owner, no daemon/direct race). Validation is the existing closed grammar
  (`agentclient::parse_ui_command`: allowlisted id, 64-hex plan hash).
- Rust runs the ENGINE's entry (`jesscore`), never a Koda copy: `<lib>/engine/src/agents-direct.cjs` with the node the
  engine ships, `<lib>/runtime/node` (K3-09 M1). `<lib>` is `ABITO_ENGINE_DIR` when it is an absolute path, else the
  documented prefix `~/.local/lib/abito-core` (`engine/docs/PROTOCOL.md`, «Engine locator and island directory»); a relative
  or empty override is ignored rather than resolved against the CWD. Nothing here is a path from PATH, the CWD or the page,
  and the engine derives its own hooks installer, so Koda passes none. No shell; cleared environment.
  It drives the engine's `AgentsManager` (preview → human confirm → plan-hash check → backup → apply → audit) and prints two
  closed frames, folded by `agentclient::fold_direct` into `directAgents` / `directHooks` / `agentsRuntime`.
- Bounds: 60 s, 512 KiB of stdout, whole process tree killed on timeout, oversize, or a descendant keeping stdout open.
- Missing engine reads a closed `agentsRuntime` value the page already renders: `node_missing` when `<lib>/runtime/node` is not
  there, `failed` when it is but the entry is not. `node_missing` reads «Falta jesscore» on every Agentes row (and «Falta jesscore para
  cambiar los hooks…» after an action): Koda and jesscore ship together, so the person is never sent to install Node.js. A failed
  run reads «No se pudo». Never «Falta Pi» on this screen. The chat/engine diagnostics (`connectionView`, which still speak of
  Koda's own daemon) are unchanged.
- AC-08/K-F stays Koda's: the engine has no Pi policy (`PROTOCOL.md`, «Pi policy»), so while `KODA_LEGACY_PI_EXTENSION` is off
  (the default) a `pi` connect/disconnect runs NOTHING and the Pi row always reads `unavailable` / `legacy_pi_extension_off`.
  That shim is retired with AC-08b (`abito-island` → `abito-pi`).

## Run

```sh
./run.sh                                # exports GDK_BACKEND=x11, runs `cargo run`
# or directly:
cargo run --manifest-path apps/desktop-tauri/Cargo.toml
# needs a display, e.g.:
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 ./run.sh
```

`main()` also forces `GDK_BACKEND=x11` when the variable is unset (before GTK
initialises), because the launcher alone cannot cover every entry point.

## Read-back probe

```sh
cd apps/desktop-tauri
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 \
  GDK_BACKEND=x11 KODA_PROBE=1 timeout 120 cargo run
# (equivalent: cargo run -- --probe)
```

The probe runs the scripted sequence **start → simulated drag near the bottom →
release/snap → expand → collapse → drag to the top → facade evidence →
frontend evidence → transport evidence → approval evidence** and,
after each step, waits for the window manager to apply, then prints one JSON
line per step with:

- `actual`: the real getters — `outer_position`, `inner_size`, `scale_factor`,
  `is_always_on_top`, `is_decorated`, `work_area` (+ `work_area_source`), and
- `requested`: the values Rust asked for, plus `match.position` / `match.size`
  so any discrepancy is visible in the line itself,
- every line carries `"pointer_input": "… the probe drives the same core
  handlers programmatically; no real pointer events are used"` — the probe
  never synthesises input events, it calls `Core::press/drag/release/toggle`,
  the exact handlers the webview's pointer commands call.
- the `frontend_evidence` line reports the SVG element count rendered by
  clay-engine and the canvas count (must be 0 — R6 is SVG-DOM),
- the `facade_evidence` line (M1b) is produced by the webview itself through
  the real `window.desktop` / `desktop_action` path: the 12 preload verbs,
  the snapshot returned by `snapshot`/`expand`/`close`, one typed rejection of
  an invalid call, a 40-call rate-limit burst with its typed rejections,
  `onState` event deliveries, and the `webview_label` / `webview_url` the
  command-side sender gate actually sees,
- the `transport_evidence` line (M2) is the probe acting as the Pi producer
  against the receiver this process owns: one `hello` frame, the byte-exact
  `ready` line, one `settled` frame, then `notice_count` read back through
  the REAL snapshot path, with `connections_while_connected` →
  `connections_after_disconnect`. `preview_roots_detected_only` lists the
  installed Preview's reserved socket roots READ-ONLY — detected and
  reported, never connected, never unlinked (an `KODA_SOCKET_DIR` override
  keeps the probe in its own directory).

Exits only this app (`std::process::exit(0)`).

## Read-back findings (observed, not hidden)

The probe prints Tauri's getters (`actual.*`) **and** raw X11 truth
(`actual.x11_window`, `match_x11.*`). On this stack (Ubuntu 26.04, GNOME
Wayland + XWayland, Tauri 2.12.1, GTK 3.24.52, WebKitGTK 2.52.6):

1. **Placement is exact at the X-server level**: every `match_x11.position`
   and `match_x11.size` is `true` — start top-centre `[831,32]`, drag + snap
   bottom `[934,1036]` (chosen X kept), expand bottom-anchored `[750,904]`
   (904+176 = work-area bottom: grows upward), collapse back to `[934,1036]`,
   drag + snap top `[934,32]`. All sizes land exactly 288x32 (Coucou's bar since L34; it was a 44x44 disc, and 304x44 before #302) / 672x208.
   *Later (island-free-drag S3), compact is only Koda's disc: `geometry::COMPACT_DOT` = 40×32, and the native input
   shape/placement keep that box. This paragraph is the historical probe record of the bar era, not today's geometry.*
2. **Tauri's `outer_position` getter reports a constant Y offset of −37px**
   (X is correct, setters are correct). The drag math therefore reads the
   origin from the X server (`workarea::x11_window_origin`); the getter
   artifact stays visible in `actual.outer_position`, so `match.position`
   remains `false` on purpose — that is the discrepancy, reported not hidden.
3. **`is_always_on_top()` returns `false` while X11 reports
   `_NET_WM_STATE_ABOVE` set** (`net_wm_state_above: true` at every step):
   the window really is above others; the getter does not reflect it.
4. **WebKitGTK inflates the very first map** (it was 304x81 instead of 304x44
   for the old pill; the compact window was 288x32 then, and is Koda’s 40x32 disc now, island-free-drag S3) and
   a plain `set_size(78,78)` is refused until the widget has been grown
   once. The app pins the contract geometry after page load with a silent
   height-only grow→shrink (the island is top-anchored and the width does not
   change, so nothing moves on screen); the probe waits for that settle
   before the `start` readback. The pin aborts on the first real pointer
   press or toggle.
5. **Monitor geometry is unusable before the window is mapped under
   XWayland** (`work_area_monitor_raw: null`); the clamp uses
   `_NET_WORKAREA = [47,32,1873,1048]` (Ubuntu left dock + top bar),
   intersected with the monitor when the latter is valid.
6. Frontend evidence line: `svg_elements_rendered_by_clay_engine: 18`,
   `canvas_elements: 0`, `clay_revision: "R6"`.

## What M1b proves (and what it does not)

Proven by the probe's `facade_evidence` read-back through the REAL webview
IPC path (observed 2026-10-09, this stack):

- **Facade**: `window.desktop` carries exactly the preload.cjs verb list —
  `snapshot, expand, close, hide, quit, dismiss, allow, deny, choose,
  animateAnyway, respectSystemMotion, onState` (`verbs_match_preload: true`).
- **Snapshot shape**: `snapshot`/`expand`/`close` return the exact 13-key
  Electron snapshot (`revision, state, view, anchor, request, motionOverride,
  branding, connections, unavailable, notices, bridgeStatus, card`), e.g.
  `{"revision":4,"state":"expanded","view":"island","anchor":"top",…}`.
- **Rejected invalid call**: `{"code":"denied","message":"Denied: unknown
  action"}` for an action outside the closed set.
- **Rate limit**: 40 concurrent valid calls → 10 rejected with
  `{"code":"rate-exceeded","message":"Rate exceeded"}` (30 per fixed 1 s
  window; validation runs before the gate, so invalid calls cost no budget).
- **Sender gate**: the command saw `webview_label: "main"` and
  `webview_url: "tauri://localhost"` — the exact allowlist entries in
  `bridge::page_url_allowed` (label/URL checked on every call).
- **Events**: `onState` received `desktop:state` deliveries with monotonic
  revisions (`state_events`, `last_event_revision` in the evidence line).
- **CSP**: all of the above runs under the strict CSP in `tauri.conf.json` —
  evidence arrived, so scripts/events/IPC work without `unsafe-eval` and
  without any inline script or style (index.html contains none; nothing to
  justify).
- **No M1a regression**: every geometry step still reports
  `match_x11.position/size: true` (78x78 / 672x176; 304x44 before #302, snap keeps X, expand
  grows upward at the bottom) and `clay_revision: "R6"`, canvas 0,
  `clay-engine.js` sha256 unchanged.

### Verb mapping (Electron → Tauri)

| preload.cjs verb | Tauri path | status |
|---|---|---|
| `snapshot()` | `desktop_action {action:"snapshot"}` | wired — returns the 13-key snapshot |
| `expand()` | `desktop_action {action:"expand"}` | wired — same funnel as the short click (core toggle → apply_plan) |
| `close()` | `desktop_action {action:"close"}` | wired — collapses from expanded, no-op otherwise (Electron `transition`) |
| `hide()` | `desktop_action {action:"hide"}` | wired — window hide, state `hidden` |
| `quit()` | `desktop_action {action:"quit"}` | wired — clean exit through `RunEvent::Exit` |
| `dismiss()` | `desktop_action {action:"dismiss"}` | wired (M2) — drops the FIRST notice (id + sessionId, `main.cjs:461` semantics), publishes and returns the fresh snapshot; a dismissal never approves or decides anything. #373: while a transport-failure notice is present it leads the queue, so this dismisses exactly that failure event (see «Transport failures are notices too») |
| `allow()` / `deny()` | `desktop_action {action:"allow"\|"deny"}` | **wired (M3)** — the explicit human choice; the lane re-validates card id/expiry/`payload_hash` host-side, then `POST /api/proposals/{id}/execute` (body `{"payload_hash":…}`) or `/reject`. Returns the fresh snapshot; the outcome lives in the sticky card reason (`Decisión enviada.` / `No se pudo confirmar la decisión.`) |
| `choose(index)` | `desktop_action {action:"choose",index}` | **wired (M3)** — read-and-consume of the standing request in one synchronous step; no producer of requests exists yet (same as legacy), so every choice answers the typed `denied` (`no standing request`) and nothing is consumed |
| `animateAnyway()` / `respectSystemMotion()` | `desktop_action …` | wired — one machine-wide `motionOverride`, persisted `motion.json` mode 0600, fail-closed read; the island animates only on an explicit `animateAnyway` snapshot |
| `onState(cb)` | `event listen "desktop:state"` | wired — Rust `publish()` with main.cjs dedupe + revision semantics |

### Validation gate (core.cjs67-76 + security.cjs + main.cjs), ported pure

`src/bridge.rs` (no window-system calls; tests written first, RED → GREEN):

- **payload**: size ≤ 512 B first, JSON object, `action` in the closed
  11-entry set, `choose` carries exactly one integer `index`, every other
  verb carries nothing else (a known action cannot smuggle a payload),
- **sender**: exact window label `main` + exact local page URL allowlist
  (`tauri://localhost`, `/`, `/index.html` — no prefix, query or fragment),
- **rate**: 30 calls per fixed 1 s window, rejected attempts keep consuming
  budget, validation runs BEFORE the gate (main.cjs order),
- rejections are typed `{code, message}` objects: `denied` (Electron
  `Denied`), `rate-exceeded` (`Rate exceeded`). No verb is `not-yet-wired`
  since M3 (that code remains in the error type, unused).

### Lifecycle, capabilities, CSP

- **Single instance** (`tauri-plugin-single-instance`, crates.io): a second
  launch hands its argv to the first instance, which restores (→ compact,
  clamp), shows and focuses the island; the second process exits before
  `Builder::run`. Observed: second instance exit 0 in 0.06 s, exactly one
  `koda` process remained.
- **Work-area re-clamp**: Tauri/Tao expose no display events, so
  `workarea::current` (same source Electron's `display-*` handlers used) is
  polled every second and a CHANGED rect re-clamps the window through the
  pure `geometry::clamp_rect` port of `clampBounds`; a live drag is never
  fought (the release snap owns geometry while pressed). The clamp itself is
  unit-tested; a live panel-move was NOT exercised (it would mean changing
  the user's GNOME setup — not done).
- **Clean quit**: `quit` verb, window close (`CloseRequested` →
  `prevent_close` + `app.exit(0)`), `RunEvent::Exit` releases the
  single-instance D-Bus name; the probe calls `single_instance::destroy`
  before `process::exit` so a later launch is never mistaken for a live one.
  SIGINT/SIGTERM handlers landed with M2: they run the same cleanup (socket
  first, then exit) — see *What M2 proves*.
- **Capabilities** (`capabilities/main.json`): `core:default` dropped; the
  webview may only `core:event:allow-listen` / `allow-unlisten`. Host actions
  go through the app's own commands, which Tauri gates by origin (a remote
  origin cannot reach them — enforced by Tauri's ACL, not by us).
- **CSP** (`tauri.conf.json`): `default-src 'self'` plus explicit
  `script-src/style-src/font-src 'self'` and `img-src 'self' data:` (the `data:`
  is for the phone-pairing QR, an `<img>` of an inline SVG: without it the QR is
  a blank box; an SVG used as an image runs no script and loads nothing remote),
  `connect-src 'self' ipc: http://ipc.localhost` (Tauri IPC), `object-src
  'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`. No remote
  origins, no `unsafe-eval`, **no inline script or style at all** (the page
  has none, so no inline exception had to be justified).
- **Navigation**: the `navigation-lock` plugin cancels every top-level
  navigation not on the exact local app page (security.cjs `will-navigate`
  counterpart); no new-window handler is installed, so `window.open` /
  `target=_blank` create nothing.

Not in this unit (later sessions): packaging and replacement of the
installed Preview (M4, needs separate human authorisation). The UDS
transport receiver is no longer "later" — it landed in M2, below; the
approval HTTP lane landed in M3, below.

## What M2 proves (and what it does not)

**Same wire, same limits — parity table.** Legacy values come from the
committed read-only Electron source (`worktrees/legacy-electron/apps/desktop`),
Rust values from this crate; every rule is the same rule, not a
re-interpretation (the receiver tests were written first: RED → GREEN):

| contract | legacy value (file:line) | Rust value (file:line) |
|---|---|---|
| frame size cap | `frameBytes: 512` — `core.cjs:3` | `FRAME_BYTES = 512` — `src/protocol.rs:32` |
| freshness window (no future, no stale) | `freshMs: 15000` — `core.cjs:3` | `FRESH_MS = 15_000` — `src/protocol.rs:33` |
| notice expiry | `expiryMs: 60000` — `core.cjs:3` | `EXPIRY_MS = 60_000` — `src/protocol.rs:34` |
| notice queue bound | `queue: 8` — `core.cjs:3` | `QUEUE = 8` — `src/protocol.rs:35` |
| dedupe entries | `dedupe: 256` — `core.cjs:3` | `DEDUPE = 256` — `src/protocol.rs:36` |
| connection quota | `connections: 4` — `core.cjs:3` | `CONNECTIONS = 4` — `src/protocol.rs:37` |
| frame rate per connection | `framesPerMinute: 120` — `core.cjs:3` | `FRAMES_PER_MINUTE = 120` — `src/protocol.rs:38` |
| handshake deadline | `handshakeMs: 3000` — `core.cjs:3` | `HANDSHAKE_MS = 3_000` — `src/protocol.rs:39` |
| idle deadline (valid frames only) | `idleMs: 30000` — `core.cjs:3` | `IDLE_MS = 30_000` — `src/protocol.rs:40` |
| batch cap | `frameBytes * 8` — `transport.cjs:66` | `BATCH_FACTOR = 8` — `src/protocol.rs:43` |
| ready answer (byte-exact) | `'{"v":1,"type":"ready"}\n'` — `transport.cjs:81` | `READY_LINE` — `src/protocol.rs:48` |
| project id = sha256(realpath) | `core.cjs:5` | `project_id` — `src/protocol.rs:54` |
| session label / event id patterns | `core.cjs:6-7` | `session_token`/`token` — `src/protocol.rs:67,82` |
| frame decode + scope/identity checks | `decode` — `core.cjs:10-33` | `decode`/`validate` — `src/protocol.rs:156,212` |
| notice store (prune/dedupe/queue/dismiss) | `NoticeStore` — `core.cjs:35-60` | `src/protocol.rs:417` (`accept:441`, `snapshot:481`, `dismiss:488`) |
| line framing: split, tail gate | `transport.cjs:69,86` | `Framer::push` — `src/protocol.rs:323` |
| per-connection fixed-minute quota | `transport.cjs:73-75` | `FrameQuota::check` — `src/protocol.rs:379` |
| endpoint naming `<runtime>/p-XXXXXX/s` | `transport.cjs:49,114-115` | `mkdtemp` — `src/transport.rs:557` |
| dir chain: dir, no symlink, root/us, not world-writable | `directoryChain` — `transport.cjs:11-20` | `directory_chain` — `src/transport.rs:239` |
| private dir = exactly 0700 + ours | `transport.cjs:22-26` | `private_directory` — `src/transport.rs:266` |
| endpoint verify (shape/0600/uid/socket/no symlink) | `verifyEndpoint` — `transport.cjs:34-44` | `verify_endpoint` — `src/transport.rs:290` |
| socket chmod 0600 after bind | `transport.cjs:117` | `create_transport` — `src/transport.rs:664` |
| sockaddr_un ≤ 107 bytes | `transport.cjs:112` | `src/transport.rs:640` |
| handshake/idle timers, rate check before decode | `transport.cjs:60-61,74-75` | `handle_connection` — `src/transport.rs:801` |
| connections = handshaked clients only | `transport.cjs:57,82` | `Inner::report` — `src/transport.rs:426` |
| cleanup: dir+socket inode identity, foreign paths untouched | `transport.cjs:91-106` | `cleanup` — `src/transport.rs:508` |
| owner check | file uid + 0600 only — `transport.cjs:34-44` | `SO_PEERCRED` same-uid — `src/transport.rs:588` |
| `onNotice` gated by a store before the app | `transport.cjs:83` | `Inner.store` — `src/transport.rs:801` handler |
| `dismiss` drops the first notice | `main.cjs:461-463` | `main.rs:752` |
| transport wiring + callbacks + publish | `main.cjs:488-491` | `start_transport` — `main.rs:138` |
| `KODA_DESKTOP_SOCKET=…` stdout line | `main.cjs:493` | `main.rs:182` |
| `unavailable = true` only when the receiver fails to start | `main.cjs:495-497` | `start_transport` — `main.rs:138` |
| cleanup refusal line on quit | `main.cjs:383-384` | `main.rs:108,119` |
| SIGINT/SIGTERM run the clean quit | `main.cjs:393` | `install_shutdown_handlers` — `main.rs:71` |

Deliberate, documented deltas (no wire change):

- **Owner check on the wire**: the legacy receiver trusted the 0600 socket
  file; the Rust receiver additionally requires the connecting peer's uid to
  be ours via `SO_PEERCRED` (otherwise the connection is dropped before it is
  counted). Strictly tighter admission, same protocol.
- **`Linux identity required`** (legacy fails closed when `process.getuid`
  is absent) has no Rust counterpart: `libc::getuid` always answers on
  Linux, so the branch cannot exist — documented, not silently dropped.
- **Reserved Preview roots**: `packaged.cjs` maps `com.abitog.Abito` →
  `/run/user/<uid>/abito-desktop`. This receiver REFUSES any runtime root
  that is or contains that directory or `…-preview`
  (`runtime_allowed`, `src/transport.rs:186`): it never binds, unlinks or
  connects there. Detection is read-only (`read_dir` + `lstat`, never a
  connect) and the probe only reports what those roots hold.

### Socket path contract (M2)

- Default runtime root: `apps/desktop-tauri/.runtime` — the dev layout
  `apps/desktop/.runtime` had — created 0700; endpoint
  `<root>/p-XXXXXX/s` (`XXXXXX` = six alphanumerics per launch), generated
  dir 0700, socket 0600. Startup prints `KODA_DESKTOP_SOCKET=<endpoint>`
  (`main.rs:182`), byte-for-byte the legacy line.
- Override: `KODA_SOCKET_DIR=<absolute, normalized dir>` for tests/probe.
  Relative or unnormalized paths fail closed; anything resolving into the
  installed Preview's reserved roots is refused (`resolve_runtime_from`,
  `src/transport.rs:199`). **A socket this process did not create is never
  removed**: cleanup verifies dir + socket dev/ino and `is_socket` first,
  and a non-empty directory aborts it (legacy `close()` semantics).
  Stale `p-XXXXXX` leftovers from earlier runs are never swept — exactly
  like the legacy receiver.
- Cleanup runs on: `quit` verb, window close, SIGINT, SIGTERM, and before
  the probe's hard exit.

### Notices are display text only (M2)

Transport callback → `notices.accept` → snapshot fields `notices`,
`connections`, `unavailable` (fed independently of `bridgeStatus`, which
stays M3's `disabled` — legacy keeps health-failure and Pi-connection state
separate too). The island renders them in the overview as Sileo-style text
(own code, total silence): generic title `Pi terminó su turno`, the generic
detail (never "the task went well", never "tests passed"), the count line,
and a `Descartar aviso` button wired to `dismiss`. **A notice never decides,
approves, focuses, expands or restores anything**; a snapshot never opens the
island by itself. Since M3, `allow`/`deny`/`choose` are wired through the
approval lane — a notice still never decides anything.

### Transport failures are notices too (#373, OD006/GD032)

The notice model carries an INTERNAL `severity` (`info` | `warning` |
`error`) and `kind` (`settled` | `transport`), single-sourced in Rust
(`protocol::Notice`); neither ever reaches the wire. A producer's `settled`
frame is byte-identical to before and still admits exactly one `info`
notice; `hello`/`heartbeat` and engine-facing types (`toast`, unknown) are
rejected at decode AND at `accept()` exactly as before. The page renders
only the kinds Rust admits and maps severity to a tone (error → red strip,
warning → sun, info stays neutral), announcing `Error:`/`Advertencia:` in
the pill's aria instead of relying on color alone.

A transport failure is a state-derived error notice led at the FRONT of the
queue: a connection drop (>0 → 0) shows `Conexión caída`, which clears
itself when a session reconnects, and a receiver that could not start
inserts `Avisos caídos` once (no retry exists — #373 keeps the
`unavailable` flag as the sole source of truth, so the notice persists).
Both go through the same `dismiss` verb, per failure event: a dismissed
event never resurfaces on its own, and the next DISTINCT drop shows a new
one. The failure notice never expires while the failure lasts (settled
notices keep their 60 s TTL) and survives a full queue — the oldest
settled notice is evicted instead. Detection lives in `NoticeStore`
(`connections_changed` / `transport_failed`), fed by exactly two `main.rs`
call sites (the connection-edge callback and the startup `unavailable`
path); `Snapshot`'s 13-key shape is unchanged.

### Unchanged Node producer against the Rust receiver (observed)

Integration test `unchanged_node_producer_connects_and_settles` spawns the
committed `adapter.cjs` + `core.cjs` + `transport.cjs` (read-only, plain
`node`, no npm install, no network, no writes) through
`test-node/producer-check.cjs` against a receiver bound in a private temp
dir: a real `hello → ready → settled` handshake, the adapter's `projectId`
sha256 equals the receiver's, the connection is counted, and the settlement
becomes exactly one notice. `pi-extension.ts` and `adapter.cjs` are
unmodified. (The adapter's own opt-in loader would only accept the legacy
`.runtime` or the Preview's root; the harness passes the runtime explicitly,
which is what a Pi session wiring would do through `KODA_DESKTOP_SOCKET`.)

### AC-08 — the QP/1 question lane is ON by default (one reversible opt-out)

AC-08 (S2, S6; human decision, 21 Nov) disabled the QP/1 question lane, not
deleted it. **AVISOS-03 T5 (S3, S1) flipped the HOST default back to ON** so
producers (`apps/desktop-gs`, `apps/desktop-pi`, the `desktop-harness` hooks)
get `questions_ready` and can ask/answer through the island. The switch
`KODA_LEGACY_AGENT_REQUESTS` decides the QP/1 question lane inside the receiver
(host: `legacy_agent_requests_enabled()` → `TransportOptions::legacy_questions`):

- **On (default).** `questions_hello` is answered with `questions_ready`, the
connection is marked question-ready and a question is admitted. Unset, empty,
`1`, `true`, `false` and every value other than the exact `0` are ON.
- **`KODA_LEGACY_AGENT_REQUESTS=0` (exact value).** A `questions_hello` is never
decoded and is refused exactly like an unsubscribed question — no
`questions_ready`, connection closed — so the producer keeps its own terminal
prompt. At startup the binary prints one line saying the lane is off and naming
that opt-out. The v1 notice lane (`hello` → `ready` → `settled`/`attention`) on
the same socket is untouched either way, so notices keep working.
- **Library default unchanged.** `TransportOptions::new` keeps
`legacy_questions: false` (explicit opt-in for tests and embedders); the host
binary passes the switch result, so the shipped host is ON and the receiver
suite keeps testing both sides of the gate.

**K3-09 M6b-1 — Koda no longer publishes `<runtime>/endpoint.json`.** The
legacy handoff that installed hooks and producers read to discover the island's
socket is **gone** (`handoff.rs`, the non-Unix stub `handoff_unavailable.rs` and
its 28 tests were deleted, and nothing in the startup path writes or clears
that file):

- **The engine is the only publisher** of agent-notice endpoints now, so Koda
never competes for `endpoint.json` and there is no standby watcher any more
(the publication that produced a `Standby` outcome no longer exists).
- **Installed hooks still need an endpoint.** Koda publishes no
`endpoint.json` whichever value the switch has; a hook that only reads that
file finds none and exits `0` silently, leaving the agent on its own terminal
prompt. A producer with an explicit `KODA_DESKTOP_SOCKET` (tests, live kits)
reaches the receiver, where the lane is ON by default since AVISOS-03 T5.
Nothing is uninstalled and nothing on disk is touched.
- **Honest next step:** reinstalling those hooks through the engine is a later
unit (M6b-2), and the QP/1 question lane itself is removed in M7. Until then
the lane above keeps working behind its switch.
- The Windows only `%LOCALAPPDATA%\Koda\notices\endpoint.json` is a **different**
file (pipe discovery for the Windows notices transport) and is untouched by
this change.

### AC-08b (K-F) — Koda no longer installs the Pi extension (same reversible shape)

Human decision (22 Nov, carried from jesscore): Koda stops installing and
managing `~/.pi/agent/extensions/koda-island` (and retiring a 0.1
`abito-island`). **Retired, not deleted**, in the same reversible shape as the
switch above but with its OWN exact-`1` rule: one variable,
`KODA_LEGACY_PI_EXTENSION`, ON only for the exact value `1`:

- **Off (default).** `koda-hook install pi` answers the closed code
  `legacy_pi_extension_off` and produces **no plan**, so no plan hash exists and
  nothing can be applied; install **and** `--remove` are refused, which means
  nothing writes, restores, updates or **removes** that folder and nothing
  creates `~/.pi/agent/abito-backups`. The folder on disk is left byte-identical
  (jesscore removes it after its live test). The daemon reports the Pi row as
  `unavailable` with `detail: "legacy_pi_extension_off"` and refuses connect and
  disconnect before spawning anything; Settings shows the row **disabled**
  («Deshabilitado», «Pi ya no se instala desde Koda: lo gestiona jesscore.»), never
  hidden and never with a button, in the same position and count as before. Since
  K3-09 M1 the Settings rows come from the ENGINE's entry, which has no Pi policy
  at all, so the same rule is enforced in Rust on that route: a `pi`
  connect/disconnect spawns nothing and the Pi row is published disabled whatever
  the engine says (`agents_direct::perform_with`).
- **`KODA_LEGACY_PI_EXTENSION=1`.** The installer, its Windows twin and the
  daemon-free route behave exactly as before. The daemon forwards the variable
  into the installer's allowlisted environment, and
  `agents_direct::runtime` forwards it into the daemon-free node child, both
  only while it is on — off is the absence of the variable, so the child
  environment never grows a value somebody could flip.
- **Nothing is removed.** No code, payload or packaging changes; the shipped
  `desktop-pi/` payload stays as it is, and `KODA_LEGACY_PI_EXTENSION=1`
  restores the whole install path.

Tests: `src/agents_direct_tests.rs` for
the forwarding AND for the Rust-side rule the engine does not have (switch off:
a `pi` mutation runs nothing and the row reads disabled), plus
`tests/agents_direct_engine.rs`, which spawns the real engine entry and proves
the retired folder is untouched. The unit-level `.cjs` suites this section used
to cite — `apps/desktop-harness/test/legacy-pi-extension.test.cjs` (the
exact-value switch, the default refusal with a byte-identical folder and no plan
hash, and the opt-in end to end), the `legacy Pi extension` cases in
`apps/desktop-daemon/test/agents.test.cjs`, and the opt-in legacy suites
(`test/install-pi.test.cjs`, `test/win-install-fake.test.cjs`) — retire with
their trees in M6e (K3-09 M6c-1 already stopped shipping them), and no
replacement exists today for the exact-value switch or the byte-identical
default refusal at unit level: what remains then is the Rust suites above and
the Windows smoke step, which still exercises the installer with the switch set
to `1`; that step is UNVERIFIED on Windows from here.

Tests: `tests/transport_receiver.rs` covers the default admission (env unset),
the exact-`0` refusal, `1` and every other value staying ON, the untouched
notice lane and the library's explicit `.legacy_questions(true)` opt-in;
`src/chathost_tests.rs` covers the switch values and pins the host wiring. The
QP/1 suites (`question_receiver`, `question_producer`, the QP cases in
`transport_receiver`) opt in with `.legacy_questions(true)` so the legacy lane
keeps its own coverage.

## What M3 proves (and what it does not)

The approval lane is a behaviour-equivalent port of the Electron host's HTTP
authority. Legacy values come from the committed read-only Electron source
(`worktrees/legacy-electron/apps/desktop`) and the read-only backend contract
(`src/sb_bridge/api.py`, `webapp.py`); Rust values from this crate. The pure
modules were written test-first (RED → GREEN) and the lane is
integration-tested against an **in-process fake backend** (`fakebridge.rs`,
`127.0.0.1:0`, std-only) — no real backend and no provider is ever contacted
by the tests or the probe.

### Parity table (M3)

| contract | legacy value (file:line) | Rust value (file) |
|---|---|---|
| bridge origin | `http://127.0.0.1:11003` — `security.cjs:13` | `requests.rs` `BRIDGE_ORIGIN` (env override below) |
| route allowlist (`GET /`, `/api/health`, `/api/proposals(?status=pending)`, `POST …/proposal_[0-9a-f]{32}/execute\|reject`) | `bridgeAllows` — `security.cjs:14-23` | `requests.rs bridge_allows` |
| credential file `<stateRoot>/bridge.json`, descriptor-safe (O_NOFOLLOW, our uid, not group/world-writable, 1..=2048 B, dev/ino/size/mode/mtime/ctime re-read) | `readBridgeLogin` — `main.cjs:87-108` | `approval.rs read_bridge_login` |
| login schema `{v:1, login}` + `^[a-z0-9][a-z0-9@._+\-]*$`, no whitespace/controls | `main.cjs:100-106` | `requests.rs validate_login_bytes` |
| auth modes `jar`/`explicit`/`none`, printed as the bare mode name | `mode()` — `main.cjs:110` | `retry.rs AuthLadder::set_mode` + the `log` hook |
| `bridgeStatus` transitions (`starting`/`healthy`/`unhealthy`/`stopped`/`disabled`) + `REASON` texts | `main.cjs:77-84,115` | `card.rs Reason`, `approval.rs set_status`/`stop_auth` |
| session cookie: value charset `\x21\x23-\x2b…` ≤4096, `Path=/`, domain `127.0.0.1`, expiry, **memory only** | `sessionCookie` — `main.cjs:125-136` | `approval.rs cookie_value_valid`/`parse_set_cookie` |
| one request: exact headers (`tailscale-user-login`, `X-SB-Request: 1` on POST, `Content-Type` only with a body, `Cookie` only as jar/explicit dictate), `redirect: manual`, 5 s absolute deadline covering the body, 401/3xx → stop auth, body discard, 1 MiB strict-UTF-8+strict-JSON cap | `request` — `main.cjs:138-192` | `approval.rs request` + `http.rs send` (`REQUEST_DEADLINE_MS=5000`, `MAX_BODY_BYTES=1 MiB`) |
| abort-on-quit of every active request | `activeRequests`/`quit` — `main.cjs:56,380` | `http.rs ActiveRequests::abort_all`, `approval.rs abort_lane` (wired into `quit_clean` + SIGINT/SIGTERM) |
| `mint`: ≤2 per process, `GET /`, jar must hold a valid cookie after, every failure stops auth | `mint` — `main.cjs:194-202` | `approval.rs mint` + `retry.rs try_mint` (`MAX_MINTS=2`) |
| the ladder: "only known rejected requests may be retried, never a network failure" — 403→explicit→remint→stop; a transport failure never touches the ladder | `authenticated` — `main.cjs:204-218` | `approval.rs authenticated` + `retry.rs classify`/`recovery_after_403` |
| proposals list: ≤100 entries, `pending` only, id `proposal_[a-f0-9]{32}`, hash 64 lowercase hex, operation ≤120 UTF-16 units/no controls, exact ISO-8601 expiry (leap-aware), duplicate ids fail closed, oldest-expiry sort with id tiebreak | `parseProposals`/`validExpiry` — `main.cjs:221-248` | `card.rs parse_proposals`/`valid_expiry` |
| pinned card semantics (open overlay pins, close/re-expand swaps, same-id refresh, changed hash → inert, expiry sticky on every projection, empty overlay never acquires) | `receiveCandidate` — `main.cjs:250-262` | `card.rs receive_candidate` |
| `cardReason` order: quitting → sticky → expiry → health → busy → compact → invisible | `main.cjs:265-274` | `card.rs card_reason` |
| card projection keys `{operation, expires_at, state, reason}`; `request` always the standing-request value (null today) | `projectedCard`/`snapshot` — `main.cjs:276-280,330` | `card.rs project_card`, `approval.rs snapshot_fields` |
| poll: health (`ok===true`) → proposals → receive; 10 s cadence; one in-flight; failure → unhealthy unless stopped | `poll`/`startBridge` — `main.cjs:282-303` | `approval.rs poll_once`/`run_bridge` (`POLL_MS=10000`) |
| `decide`: synchronous lock first, gate re-validated before EVERY send, `/execute` body exactly `{"payload_hash":…}`, `/reject` bodyless, 2xx→`Decisión enviada.` else `No se pudo confirmar la decisión.`, quit → nothing is claimed | `decide` — `main.cjs:305-328` | `approval.rs decide` |
| overlay epoch bumps on every phase transition; expand promotes the pinned queue | `main.cjs:375,466-467` | `approval.rs bump_epoch`/`promote_selection`, called from `main.rs` `restore`/`dispatch_verb` |
| `choose`: read-and-consume in ONE synchronous step; no request stands → `Denied` | `main.cjs:444-449`, `core.cjs:89` | `approval.rs choose` + `card.rs choose_request` |
| the three verbs run behind the same validation+rate gate | `main.cjs:452-456` | `main.rs desktop_action` (async since M3; allow/deny run on the blocking pool) |

### What the approval evidence shows (probe, `approval_evidence` line)

- The lane starts against the **in-process fake backend** through the
  `KODA_BRIDGE_BASE` override (set before the lane is built): the probe
  never talks to a real backend, and when `KODA_BRIDGE_BASE` was set from
  OUTSIDE, the probe reads snapshots but refuses to decide.
- `posts_before_choice: 0` — nothing (notice, snapshot, poll) ever writes;
  only the explicit `allow` dispatch reaches `/execute`, and then
  `execute_payload_hash_matches_card: true` with `session_cookie: true` and
  `x_sb_request: true` on the POST. `bridge_status_before/after` and
  `card_before/after` are read through the REAL snapshot path
  (`pending` + `healthy` → `inert` + `Decisión enviada.`).
- `facade_evidence.choose_wired_denied: true` — through the real webview
  IPC, `choose(0)` answers the typed `denied`, not `not-yet-wired`.

### Secrets and storage contract

- The session cookie exists **only in the Rust process memory** of the lane
  (`Approval.cookie`): never localStorage, never any value the WebView can
  read, never written to a file, never logged — the only auth diagnostic is
  the bare mode name (`jar`/`explicit`/`none`), exactly like legacy.
- The credential is the `bridge.json` **login** (a Tailscale identity), read
  from the state root with the legacy descriptor discipline. It is never
  printed and never committed (`.runtime*/` is gitignored).

## K2-05 — the chat is the daemon's engine (Gentle Shell with Koda identity)

Since K2-05 (merged into `release/0.2`) the island chat is **not** answered by a model lane inside this
app any more. What answers is the **engine**: Gentle Shell (Pi) with Koda's identity, run and supervised
by the daemon (`apps/desktop-daemon`, see its README and `docs/PROTOCOL.md`). This app is a client of
the daemon's socket (`island-agent/1`):

- **`src/chatclient.rs`** is the PURE half: the closed set of commands the chat may send to the daemon
  (`send`, `steer`, `abort`, `ui_response`, `get_history`, `get_earlier`, `status`) and the allowlisted
  `ChatState` the page receives as `chat:state`. It never sees the socket path or the token, and refuses
  every caller whose window label is not `main`.
- **`src/chathost.rs`** is the impure half: the `chat_action`, `chat_attach` and `chat_attach_data`
  Tauri commands, one reconnecting connection to the daemon, the native drop set and the `chat:state`
  projection.
- **The page's verbs are a closed set** (`chat_action`, exact keys each, in `chat.rs`):
  `view`, `open`, `back`, `height`, `check`, `submit` (text, a client request id and up to 5 attachment
  ids), `answer` (an agent question), `discard` (an unsent attachment), `cancel` and `history`. The
  conversation verbs of the 0.1 chat (`new`, `new_with`, `list`, `restore`) still parse but are answered
  with `conversations_off` («Koda tiene un solo chat continuo.»): there is no new-conversation button.
  A page cannot name a model, an endpoint, a key or a path.

**One continuous chat.** There is a single conversation, the engine's. When it grows, the daemon rotates
the session (rotation is on) and the island keeps showing the whole chain: the history is read from the
daemon, the newest page on every connect and earlier pages one request per page with the daemon's
cursor, and a reopen after a restart shows the same chat, like Gentle Dot. While the daemon is
booting the chat says «Koda está arrancando…» (or «Koda se está reiniciando…» on a restart) instead of
failing.

**Attachments.** Any file, up to 25 MB and up to 5 per message (the daemon enforces its own quota; Gentle
Dot allows 10, Koda says «hasta 5»). The app never stores an upload: a dropped, picked or pasted file is
read here and sent to the daemon as `upload` chunks; the daemon stages it in `<island>/uploads-staging`,
**outside the engine's workspace**, and moves it into `<workspace>/uploads` only when a send naming it is
accepted. The page refers to a file only by the opaque id the daemon issued. Hardening of a **dropped
path** (`chathost.rs`): it must be one the OS reported through the main window's native drop event
(one-shot, 16 entries, 60 s), it is looked at with `symlink_metadata` first and only a regular file goes
on (a link, FIFO or device is refused with «Eso no es un archivo.»), it is opened without following a link
(`O_NOFOLLOW | O_NONBLOCK` on Unix; on Windows the reparse point is opened itself and refused), and size
and type are judged on the open handle.

**The model line.** The chat shows, read-only, which model the engine answers with, taken from the
engine's own `get_state` through the daemon; it is hidden when unknown. See «K2-05 U5c» below.

**What is gone.** The old Rust chat lane for the chat (`run_turn`, the direct local/cloud path), the
local-model-only rule and its per-turn preflight, the island-side upload store, the 0.1 local
conversations store (#341), the model picker in the chat, Ajustes → Modelos, the per-provider and local
model lists in the Ajustes hub, and the `chosen_models` preference (an old `prefs.json` that still
carries the key loads normally; the key is dropped on the next save). The 0.1 conversation files are
**deleted on upgrade**: `legacy_conversations::cleanup` runs once per start, before the chat connects, and
removes only the exact 0.1 files (`<id>.jsonl` and its `.tmp`) in `<app_data_dir>/conversations/`; that
folder is opened once without following a link (a symlink or anything not a real directory is refused) and
every look and delete is relative to that opened handle. No running path opens or writes the 0.1 format.

**What stays, for specialists.** `models_action`, the `chatlane`, `localmodel` and `cloudprofiles` support
modules and the `models` registry are still compiled and registered because the manual specialists
(#327) choose a model through them; they are marked «kept for specialists/models until U5b/U5d» in the
sources and leave with the specialists removal (U5d), which is a separate feature. The sections «What U1
proves» and «What U2 proves» below describe that old lane and are historical.

## What U1 proves — chat inside the island, answered by the LOCAL model

> **SUPERSEDED by K2-05 — kept as historical evidence of the M-series milestone; the chat is no longer
> answered by a local model lane. See the K2-05 section.**
>
> Of this section, these no longer apply: the **local-model-only rule** and the per-turn lane preflight
> (`/health`, `/props`, `/slots`, `/v1/models`; «Local model only — never a silent fallback»); the
> **Rust-side upload store** and the `chat_attach` / `chat_attach_data` semantics (they now forward the
> file to the daemon: 25 MB, 5 per message, nothing stored by the app; the «≤10 MiB» and «`uploads/`
> directory» statements are wrong); the **local conversations** store and its IPC verbs (#341; replaced by
> the engine's one continuous chat); the lane-specific parts of the closed `chat_action` set (it is now
> `view|open|back|height|check|submit|answer|discard|cancel|history`, and the conversation verbs answer
> `conversations_off`); and the greeting that says the local model answers. The window sizes, placement,
> accessibility and motion paragraphs still describe the chat column.

**One table of logical sizes per view (#337 F009).** Every native window size the
island ever takes — compact dot (#302), overview (#309 contract), chat column
(#309), Ajustes column (#408) — is one entry of `geometry::view_sizes(View, area_w,
area_h, scale)`, the single routing point for sizes; `core.rs` plans every toggle,
view switch and Settings grow through it. The arms delegate to the per-view
functions, so the frozen contracts keep owning their numbers; no view size is
decided anywhere else.

**Placement per screen (#337 F010).** The work area honours the monitor the island
is on. `workarea::monitor_work_area(monitor, insets)` is the pure, injected-monitor
decision: the monitor bounds minus the decorative frame the platform reports (menu
bar / notch at the top, dock at a side or the bottom), refused when nothing usable
remains. Win32's `rcWork` is exactly that subtraction (pinned by test); on unix no
notch/menu-bar inset source exists today — GNOME publishes the panel-subtracted
`_NET_WORKAREA`, which `pick_work_area` intersects with the monitor the island is
on, so placement there is the usable work area unchanged. Single-monitor behavior
is untouched.

**Chosen monitor (#389 GD012).** Ajustes → Panel may pin the island to ONE monitor:
`prefs.json` v1 gains the optional `monitor` key — the platform's stable monitor name
(the X11 output name such as `eDP-1` / `HDMI-A-1`, the Windows device name such as
`\\.\DISPLAY1`), bounded, trimmed, no control characters, never a prototype key. The
key is built from nothing but the monitor names the island itself enumerated; no
inference, no user typing. Absent (and never written by an untouched file) = today's
behaviour, provably: `workarea::chosen_area(None, current, …)` returns exactly the
`workarea::current()` value. Placement (first pin, restore), edge snapping and the
work-area watcher resolve their area through `workarea::chosen_area` — exact key match
with valid geometry wins; an unknown key, a disconnected monitor, nothing enumerable
or a degenerate geometry falls back to the island's CURRENT monitor. A stored key the
island cannot see right now is NOT dropped on load: the fallback happens at placement,
so a redocked laptop restores the choice. The chosen monitor's bounds are its work area
(`monitor_work_area(rect, None)`); per-monitor decorative insets remain observable only
for the monitor the window lives on. IPC: `set_monitor` (exactly action + monitor) and
`clear_monitor` (exactly action) behind the same closed schema, rate limit, gate and
atomic writer as every preference; a refused shape leaves state and bytes identical.
Projection: `prefs_action` and `prefs:state` carry `monitor` (string or null); the
Settings UI itself is a later card.

**Same island, a vertical column (#309).** A short click on the compact island still
opens the approved **640×160 overview** (M1 contract, untouched). Its most
prominent control, **Conversar** (≥44 px, also `Enter` in the overview),
switches the SAME window to the **chat column: visible 400 wide, native 432
wide, r22**, gentle-shell style (history, composer, a strip for the agent
state). Its height follows the work area: `geometry::chat_visible` gives
**640 when the screen allows it, otherwise work-area height − 40 px of air,
never below 240**; native adds the overview's 32×16 margins (432×656 on a
1048 px work area). Rust owns every number and pushes the visible size to the
page (`__islandSetView`); the frontend never decides the height. The column is
centred under the overview it replaces and keeps the docked edge (grows
upward from the bottom). Overview (672×176) and column move in opposite
directions per axis, so the window first becomes a **stage** that holds both
(`geometry::stage_size`, per-axis maximum, 672×656), the page animates inside
it with the R6 contract, and the window settles on the final rectangle
afterwards (700 ms opening, 400 ms closing, generation-guarded like every
deferred resize). `Volver` returns to the
overview (the draft stays in page memory, never on disk); `Escape` leaves
the composer, a second `Escape` collapses the island; a collapse always
forgets the chat view so the next click opens the overview again.

**Local model only — never a silent fallback.** The chat lane
(`chatlane.rs`) talks to the selected local target, today
`http://127.0.0.1:11002` alias `Abito-gpt`, through `localmodel.rs`:

- `LocalEndpoint` accepts only literal loopback (`127.0.0.1` / `[::1]`), plain
  HTTP, origin only — `localhost`, LAN, tailnet, TLS and cloud hosts are
  refused by construction (no DNS lookup can redirect the request),
- per turn: a metadata preflight (`/health`, `/props`, `/slots`,
  `/v1/models` — no inference), then **exactly one** streamed
  `POST /v1/chat/completions` naming only the alias; no tools, no key, no
  retry, redirects never followed,
- router down → `local_model_unavailable`: *“El modelo local no responde: el
  chat no está disponible. No se usó ningún otro modelo.”* Opening the chat
  runs the same metadata check, so the chat says it before anyone types and
  `Enviar` stays disabled,
- model asleep (`/props is_sleeping`) → `resource_authorization_required`:
  sending would make the router load ~18 GB, so nothing is sent and nothing is
  loaded; another alias loaded → unavailable, never substituted; slot busy →
  visible “espera en su cola”, one request,
- history trimmed against the model's REAL context (`/slots n_ctx`) and shown
  (“se dejaron afuera N mensajes”), never a bigger context; the 32,000-scalar
  response cap ends with an explicit limit note; cancel is terminal and
  shuts the socket down.

**Contract (`chat.rs`, pure, RED → GREEN):** the `abito.chat.v1` subset a
local model can honestly produce — native ids, duplicate client id → same
turn, one running turn (`queue_full`), monotonic `seq` (gap/regression/
after-terminal rejected), states `queued|thinking|streaming|waiting_approval|
completed|cancelled|error`, safe typed errors, draft ≤8,000 scalars, active
context cache ≤100 turns / 256 KiB. Persisted presentation pages (#341) are
separate and never enlarge that context budget. `waiting_approval` exists in the machine but nothing
can enter it: **there is no Pi chat producer on the desktop yet**; the view
says so (`producer.pi: "not_connected"`). That adapter is a marked future
dependency, not simulated.

**IPC:** one new command, `chat_action`, behind the same sender gate as
`desktop_action`, its own 30/s rate budget, a 33 KiB payload cap and the
closed set `view|open|back|check|submit|cancel|new|list|restore|history`
with exact keys — a page
cannot name an endpoint, model, key or approval (the probe proves a
smuggled `model` field is rejected). Events: `chat:state`. The
`desktop:state` 13-key snapshot is unchanged; no new capability or CSP
origin was added (the WebView never talks HTTP; Rust does). #343 adds
two more gated commands to the closed set: `chat_attach` (a dropped path;
Rust reads ≤10 MiB, validates against a content-based MIME allowlist and
copies the file into the island workspace's `uploads/` directory) and
`chat_attach_data` (a picked file as raw bytes: one-line JSON name header,
LF, file bytes). Both return `{id, name, mime, size}` or a safe Spanish
error; rejected files are validated BEFORE the first write, so a refusal
stores nothing. The page references attachments by id only; submit
carries the ids, prompt building inlines text files and sends images as
`image_url` parts gated on the router's `/modalities/vision` (a
vision-less model gets a safe error turn, never a silent drop).
**Dropped-path hardening (R3 review finding):** `chat_attach` accepts ONLY
a path the OS reported through the main window's native `DragDrop(Drop)`
event (`main.rs` records it into a one-shot `uploads::DropSet`: bounded to
16 entries, 60 s TTL, consumed on use). A path the page names that was
never dropped — or dropped longer than 60 s ago, or already attached — is
refused before anything is read. `read_dropped` stats with
`symlink_metadata`, so symlinks (and any non-regular file) are refused
instead of followed: a dropped symlink to a readable file stores nothing.

**Accessibility/motion/silence:** named controls ≥44 px (probe-measured),
text status independent of R6, polite live region once per state change or
finished answer (never per token), plain text via `textContent`, the
composer's Enter guard consumes only the identity signals an IME exposes
(`isComposing` and the legacy 229 sentinel) and its known gap is written out
in «Verifying U1» below, focus moves to the composer only on a deliberate
keyboard open or a click; overview↔chat uses the contract spring/340 ms curve and snaps under
`prefers-reduced-motion`; no audio elements, no sound. The island's own window drag never
attaches to the transcript or composer; the ONLY drag the chat listens for is #343's file
drop (`tauri://drag-drop`, chat view only, paths forwarded to `chat_attach` — malformed
payloads are ignored, only paths the OS dropped natively are accepted (see
the hardening note above) and rejected files leave nothing behind). R6 is only scaled/positioned
(sha256 unchanged).

**Local conversations (#341 / F026, OD003, OD004, GD022, GD037).** The
new-chat button or **Ctrl+N** clears the current context and draft without
deleting saved history. The clock button lists conversations newest first,
with the first-message title (80 Unicode scalars plus ellipsis), creation-time
specialist and last activity. Opening restores the newest 25 turns; scrolling
up loads older pages while preserving the reader's position. Finish or cancel
a running reply before switching. A deleted specialist falls back to Abito
principal with a visible notice; no alternative model is silently selected.

History uses append-only JSONL in `app_data_dir/conversations/` (Unix directory
0700, files 0600) plus an atomic index. Malformed records are skipped and
reported, and interrupted turns restore as cancelled without resuming inference.
Accepted message text is persisted as written; app credentials, headers, account
state and system/specialist instructions are not copied. Files are not encrypted.
Probe mode is memory-only unless `KODA_CONVERSATIONS_DATA_DIR` names an absolute
isolated test directory. Deletion, retention limits, cloud sync and import are
out of scope. See [Local conversations](../../docs/conversations.md) for IPC,
paging, privacy and the **partial final verification evidence**. No live app
verification was performed in this workstream; parent verification remains open.

**The empty-chat greeting (F027 / TaskView342).** With no message yet the column shows
what §2.3 shipped: the lock `local` + eye-off pair, centred, and the whole sentence in
`aria` (*«Escribile a Abito. Responde el modelo local de esta máquina; no ve tu pantalla
ni ejecuta nada.»*). An **explicit** display name in the `chat:state` payload
(`display_name`, a string) adds one visible line under the pair — **«Hola, <nombre>.»** —
and prefixes the same sentence in `aria`. The name is never guessed: no OS user, no
account, no provider, no branding, no profile lookup. It is text the person typed, so it
is cleaned and bounded in `chat-view.js` (`emptyGreeting` / `cleanDisplayName`): a
non-string or a blank/control-characters-only value reads as **no name**, control
characters become spaces, and the value is cut to **80 Unicode scalars** (never splitting
a surrogate pair) — the same bound as the local preference validator. Absent or blank keeps
the shipped state **byte for byte** (icons only, sentence in `aria`), and the row is
redrawn when a name arrives on a later push instead of staying stale. The greeting is
written with `textContent`; the greeting renderer has no HTML write. Existing
closed-registry icon writes elsewhere are unchanged.

**Explicit local preference (v1, no onboarding/profile inference).** `prefs_action`
accepts exactly `{"action":"set_display_name","display_name":"Ana"}`. The string must
contain at most 80 Unicode scalars and no control characters; leading/trailing
whitespace is trimmed, and an empty/whitespace-only string clears it. Extra keys,
non-strings, controls and overlength values return `invalid_schema`. The persisted
`prefs.json` stays **v1** with optional `display_name`, omitted when anonymous.
Missing/invalid name on load defaults to anonymous without losing `sound`.
Sound toggles clone current preferences and change only sound; setting/clearing the
name changes only the name. No-op/view commands do not write. A failed save returns
`save_failed` without installing or publishing the requested value. Settings responses
and `prefs:state` carry `displayName` (string or null); `chathost.rs::chat_view` supplies
`display_name` to chat, including startup reads and pushes after successful changes.
`prefs::transact` holds a shared command gate through persistence, installation and
publication: the next preference command cannot overtake the current event. The
state mutex is released before publication, so chat can re-read the committed name.
Publish callbacks must not recursively call `transact`. The response/event uses the
committed snapshot rather than an unlocked later read. This orders preference-command
publications, not every unrelated chat producer in the application.

Reproduce concurrent **real fields** (`sound` and `display_name`) and failed-save
checks without a display or provider call:

```sh
CARGO_TARGET_DIR="$PWD/evidence/integration-327-342-384/cargo-target" \
  cargo test --offline --locked --manifest-path apps/desktop-tauri/Cargo.toml \
  --lib prefs::tests::concurrent
```

These tests use the public transaction seam used by `settingshost`, concurrent
threads released by a barrier, serialized JSON readback and publication callbacks.
They assert the gate remains held until publication, the state mutex is released,
event order equals commit order, both fields survive, and failed persistence neither
replaces the prior name nor emits an event. Persistence failure is injected at the
callback boundary; this is not an OS write-failure or live Tauri event-delivery test.

**Optional name in Ajustes:** under Saludo, **Tu nombre (opcional)** explains the
80-character limit and anonymous fallback. **Guardar nombre** (or Enter) sends the
explicit preference command. Clear the input and save to return to anonymous. The
form validates scalar count and controls, preserves drafts across preference pushes,
and retains the text, focus and an actionable error after a failed save. It announces
success only after IPC resolves; the backend remains validation authority.

### Verifying U1

```sh
cargo test --manifest-path apps/desktop-tauri/Cargo.toml
#   lib 147 (+chat 30, localmodel 13, chatlane 9, geometry 3, core 4)
#   chat_local_model 14 (in-process fake router; 1 opt-in real smoke)
#   frontend_chat_view 1 (runs test-node/chat-view-check.cjs, 8 checks)
#   frontend_chat_composer 1 (runs tests/composer-ime-check.cjs, 10 checks + limits probe)
node apps/desktop-tauri/test-node/chat-view-check.cjs

# composer keyboard contract (#372): drives the REAL frontend/chat.js over a fake DOM
# with plain node (no browser, no npm, no network). Proves Enter sends (one submit with
# the draft, cleared), Shift+Enter keeps the textarea's own newline and sends nothing,
# `isComposing` sends nothing, the legacy 229 sentinel sends nothing, and an intentional
# Enter shortly after a composition still sends. It then PRINTS a limits probe: where the
# engine delivers the candidate-confirming keydown AFTER `compositionend` with a plain
# `keyCode` 13 (WebKit bug 165004, older reports), that keydown carries no signal that
# tells it apart from an intentional Enter, so it sends — this is a known gap, not an
# IME-safety guarantee. A time window is deliberately NOT used for it: it swallows real
# Enters (TaskView #372, parent decision 2026-10-13). Real WebKitGTK/IME ordering is NOT
# exercised here: no IME, no engine drive, no browser.
node apps/desktop-tauri/tests/composer-ime-check.cjs

# opt-in: one short real turn against 127.0.0.1:11002 (local, free)
KODA_REAL_LOCAL_MODEL=1 cargo test --manifest-path apps/desktop-tauri/Cargo.toml \
  --test chat_local_model real_local -- --nocapture

# probe: adds chat_open (672x256 from the X server), chat_evidence (one turn
# via the REAL chat_action IPC against an in-process FAKE router, then an
# unreachable target), chat_back_to_overview (672x176), chat_collapse
cd apps/desktop-tauri
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 \
  GDK_BACKEND=x11 KODA_PROBE=1 KODA_SOCKET_DIR="$PWD/.runtime-probe" \
  timeout 200 cargo run
```

## What U2 proves — choosing a self-hosted model (local only, no keys)

> **SUPERSEDED by K2-05 — kept as historical evidence of the M-series milestone; the chat is no longer
> answered by a local model lane. See the K2-05 section.**
>
> None of this section applies to the chat any more: the **model picker** (the «Modelo» button and
> internal panel), Ajustes → Modelos and the saved chat selection (`chosen_models`) were removed in K2-05
> (U5c). Only `models_action` and the registry behind it survive, for the specialists, until U5d.

The chat header's **Modelo** button opens an internal panel of the SAME chat
view (the transcript is replaced while it is open). It lists the verified
local inventory (`models::REGISTRY`, a reviewed code constant):

| entry | state | selectable |
|---|---|---|
| `http://127.0.0.1:11002` · `Abito-gpt` | live metadata + gate | yes (the only one) |
| `127.0.0.1:11014` | `unknown` — 404 at root, identity unverified (inventory 2026-10-08) | no, never contacted |
| `127.0.0.1:11017` | `unavailable` — did not answer (inventory) | no, never contacted |
| any other alias the router lists | shown “no verificado” | no |

Visible metadata per row: endpoint, alias, context (`/slots n_ctx`), output
cap (1,024), size in memory, parameters, quantization, vision yes/no — read
by four bounded GETs (`/health`, `/v1/models`, `/props`, `/slots`) on
**Actualizar** or on opening the panel; never an inference to fill a picker.
The UI says plainly: *“Hoy hay un solo modelo local verificado: una sola
opción no es una elección.”* and *“Sin nube y sin claves.”*

**Resource gate, not cost:** `models::gate` separates `ready` (loaded,
awake, idle), `queue` (slot busy — a send waits, shown), `needs_load`
(asleep, or listed but not the loaded alias — shows the size to load and the
available RAM; **Abito never loads, downloads or evicts**), `unknown`
(state unreadable — nothing is sent) and `unavailable` (router down / alias
gone — never substituted). The resource line shows RAM
(`/proc/meminfo`) and GPU VRAM/GTT (amdgpu sysfs counters), read-only, no
privileges. Before every dispatch `main.rs model_gate` requires the frozen
target to still be a registered selectable profile at the same revision,
origin and alias; the per-turn preflight then applies the resource half.

**Selection:** IPC `models_action` with the closed set
`list|refresh|select{profile_id}` (same sender gate + rate limit). There is
no add-endpoint, no key entry and no origin field (the probe proves
`set_key`/smuggled `origin` → `invalid_input`, a diagnostic or unknown id →
`profile_missing`). A selection applies from the next message; a running
turn keeps its frozen target. It is persisted as
`<app config dir>/models-selection.json` = `{"v":1,"selected":"…"}` (dir
0700, file 0600, atomic temp+rename, read with `O_NOFOLLOW` + owner/mode
checks). Absent → the approved initial `local-abito-gpt`; corrupt, foreign
or unknown → **no model selected** (the chat says so, nothing substituted).
The probe never writes it (`persisted_config_dir: null`); tests use a temp
dir; `KODA_MODELS_CONFIG_DIR=<abs dir>` overrides.

### Verifying U2

```sh
cargo test --manifest-path apps/desktop-tauri/Cargo.toml
#   lib models 19 (registry, parsing, gate, listing, IPC, saved file)
#   models_selection 5 (fake routers: metadata only, diagnostics never
#   contacted, sleeping = needs_load with 0 completions, 0600/0700, symlink
#   and world-writable dir refused)
# probe: models_evidence — rows rendered with 44 px buttons, gates
#   ready/unknown/unavailable, select diag/unknown refused, set_key and
#   smuggled origin refused, selection effective, fake router saw only GETs
```

## K2-05 U5c — which model answers (read-only line above the composer)

The F024 model picker is gone (human decision L72, 12 Nov 2026), together with
Ajustes → Modelos, the per-provider/local model lists in the Ajustes hub and the
`chosen_models` preference. The ENGINE (Gentle Shell, run by the daemon) owns the
model; the chat only SHOWS it.

The chat column carries one plain-text line between «Respuesta nueva» and the
composer (`#chat-model-line`): the name of the model the engine will answer with
(its `name`, or its `id` when it has none). No button, no picker, nothing to
click or choose; it is hidden while the model is unknown — never a placeholder
name — and while the engine is not ready.

**Where it comes from:** Pi's own `get_state` `data.model`, read by the daemon
(`runtime.cjs` `modelIdentity`, refreshed after a model switch) and published in the
`ready` / `agent_state` status as `model: { provider?, id, name? }` (closed
identity; the key is absent when the engine reported none). Rust folds it
(`chatclient.rs` `engine_model`: bounded plain strings, no control characters) and
projects it as `chat:state.engine_model` (`null` when unknown or when the engine
is not `ready`). `chat-view.js` `engineModelLine` turns it into text; the page writes
it with `textContent`. Specialists keep choosing their own model exactly as before
(`specialists_action` / `models_action`, untouched).

```sh
node apps/desktop-tauri/test-node/chat-view-check.cjs         # pure helpers + the K2-05 U5c read-only model line (text, unknown → hidden, no picker)
node apps/desktop-tauri/tests/composer-ime-check.cjs          # 10 checks: the keyboard contract still holds
# cargo test runs both harnesses through tests/frontend_chat_view.rs
```

## K2-06 — ask Koda about my window

In the chat you can ask about the window you are using and Koda answers from **one picture of it**, if the model
sees images. It is the agent's tool `screenshot_my_window`, served by a loopback MCP server in this app
(`src/windowcapture/`) and projected by the daemon into the engine's `mcp.json` (`KODA_WINDOW_MCP_URL` /
`KODA_WINDOW_MCP_TOKEN`). **Off by default**: Ajustes → Chat → «Dejar que Koda vea mi ventana» (`window_capture`
pref). The first capture asks for a 30-minute permission; sensitive apps (password managers, system settings,
login and authorization prompts, Koda itself) are refused with Gentle Dot's list; only the last screenshot
travels as an image; a model without vision gets a clear message and nothing is captured. Linux X11, GNOME
Wayland (through Koda's GNOME extension), macOS 14+ (ScreenCaptureKit) and Windows (`PrintWindow`).
Nothing of it has been run live yet on GNOME, macOS or Windows. Full description, per-OS details and what is not
verified: [docs/desktop/window-capture.md](../../docs/desktop/window-capture.md); the extension's privacy contract and
known limits: [docs/desktop/context-extension.md](../../docs/desktop/context-extension.md).

## #327 — manual specialists (roles the human creates and chooses)

A specialist is a role the human creates by hand and picks explicitly: a
display name, the instructions that specialise it and, optionally, one of the
verified LOCAL models. It never delegates, spawns, schedules, widens a
permission or reaches another backend: choosing a role only changes what the
NEXT turn asks for and which local model answers it.

**Store:** `<app config dir>/specialists.json` = `
{"v":1,"active":<id|null>,"specialists":[{"id","name","instructions","model","space","permissions"}]}`
(`space` and `permissions` are the #375 additions; see the section below)
(dir 0700, file 0600, atomic temp+rename, read with `O_NOFOLLOW` + owner/mode
tests). Only a genuinely absent file loads as a healthy empty store. Existing
corrupt, unreadable, wrongly versioned, oversized or invalid-record data returns
an explicit load failure. No partial list is advertised as successfully loaded.
The host latches `load_error: true`, sets `persisted: false` and rejects **all**
mutations with code `load_error` and message
`No se pudieron cargar los especialistas; no se cambió nada.`
`view` still returns state with that flag, without paths or stored content.
No success event, auto-reset, repair, quarantine or overwrite occurs; recovery
is outside this feature and requires an explicit decision. Moving a bad file
after startup does not clear the latch. `active: null` IS the principal (Abito).
`KODA_SPECIALISTS_CONFIG_DIR=<abs dir>` overrides; without that override,
the probe keeps it in memory only. Unix permissions/owner checks are not a
verified Windows security guarantee.

**Identity:** the id is opaque, lowercase ASCII,
`^[a-z0-9][a-z0-9._-]{0,31}$`, generated ONCE at creation and stable across
renames — never derived from the name, the provider or a CLI id. The reserved
identities (`abito` the principal, `pi`/`claude-code`/`codex`/`opencode`, the
prototype keys) are refused, so a specialist can never impersonate the
principal. **No colour lives here:** the avatar panel resolves it for the SAME
id (`avatar_colors` owns assignment and overrides).

**Bounds:** name 1..40 and instructions 1..2000 characters. Instructions keep
normal line breaks and tabs (a prompt section is genuinely multiline); other
C0/C1 controls and DEL are refused, in the raw text, before trimming.
Capacity remains **24 roles**. The persisted byte bound is derived from the
maximum compact v1 JSON: outer syntax + active ID (32 ASCII bytes), 24 records
(each including syntax, ID32, model64, name40×4 and instructions2000×4 bytes),
and 23 separating commas. UTF-8 uses at most4 bytes per scalar; the permitted
JSON escapes use at most2. Reads check both metadata and the final bounded
buffer; writes reject oversized or non-round-trippable candidates before any
filesystem mutation and refuse to replace an unreadable existing store.

**IPC:** `specialists_action` with the closed set
`view | create{id,name,instructions,model} | update{…} | delete{id} | select{id|null}`
(same sender gate + rate limit as the rest of the island). A named model must
be a SELECTABLE entry of the verified local registry — today exactly one
(`local-abito-gpt`), which the section says out loud instead of pretending to
choose. Creating is not choosing: a new role does not become the active one.

**Coherence:** one transaction lock serializes read/validate/write/commit/event
publication. The file is written FIRST and memory is committed only when the
write succeeded; a failed save leaves the previous roles (and the role in use)
exactly as they were and reports it, so the panel can never announce a role
that was not saved. Nowhere to persist (probe) is a memory-only change that
says so.

**One turn:** the effective system message is the base `chatlane::SYSTEM_PROMPT`
plus the role (base policy first, guard rails restated, no capability gained);
the effective target is the role's model when it names one, else the model
picker's selection — and a role whose model is no longer selectable REFUSES the
send instead of substituting another model. Both are frozen at submit, so
choosing another specialist while a turn runs changes the next turn, never the
one in flight. With `active: null` the system message is byte for byte the base
one.

**UI:** a section inside Ajustes (no new screen, no new icon) where the human
creates, edits, chooses and goes back to the principal, plus a display-only
role chip in the chat header. Plain text only; only trusted gestures change
anything. Arrow keys (wrapping), Home and End choose through the same selection
path after a trusted keydown, never a synthetic click; focus returns after the
IPC result. Save failures retain the draft/error until successful retry.
`load_error` shows a persistent unavailability notice, hides healthy role choices
and disables mutations; no reset is offered. A draft already open is retained.
Isolated Chromium/CDP with explicit mock IPC checks these paths; it is not native
Tauri proof. UI/native acceptance remains with the parent. Scripted `dispatchEvent`
cannot replace trusted input. Do not bypass the gesture guard.

### #375 — declarative Space name and permissions per specialist

Each specialist carries two OPTIONAL fields. **Both are declarative only:**
nothing resolves, injects into the prompt, grants, enforces or executes them,
and no capability widens. The UI says so («Declarativo: todavía no se aplica»).

- `space`: a free-text Space NAME (no registry exists), trimmed, 1..80
  characters, every control refused. `null`/absent = none; `""` clears it.
- `permissions`: a subset of the closed vocabulary
  `read | write | network | execute`, stored in that canonical order, never
  empty. Read-only (`["read"]`) is the default and the floor.
- Absent fields behave as before. A hostile STORED value is dropped, not
  executed: the record still loads, `space` becomes absent and any unknown,
  non-string, non-array or empty permission set degrades to `["read"]`
  (stored duplicates collapse).
- IPC: `create`/`update` still accept today's exact five-key shape; `space`
  and/or `permissions` may be added. Unknown keys, unknown or duplicate
  permissions and hostile Space names are refused and change nothing.
- The persisted byte bound includes the widest Space name (80×4 bytes) and the
  widest permission array.

### Verifying #327

```sh
cargo test --manifest-path apps/desktop-tauri/Cargo.toml --bin koda specialists
#   Store/host contracts: opaque/reserved ids, bounds and controls, fail-closed
#   store, closed command set, invalid input never mutates, principal prompt
#   unchanged, 0600/O_NOFOLLOW/atomic file, failed write keeps the store,
#   concurrent update/event ordering, stale model rejection, coherent frozen role,
#   maximum Unicode+IDs+models roundtrip, escaped JSON and exact/over-limit bytes,
#   corrupt/oversized startup mutation block, original bytes preserved, absence
cargo test --manifest-path apps/desktop-tauri/Cargo.toml --test node_checks specialists_view
node apps/desktop-tauri/test-node/specialists-view-check.cjs   # 21 checks
# Previous visual probe produced neither settings_section evidence nor PNGs.
# It was stopped; visual acceptance belongs to the frontend review.
```

## Q1 — island accessibility (observed)

- **No focus stealing:** `tauri.conf.json` window `focus: false`; `restore()`
  (second launch) shows the island without `set_focus`. Probe
  `a11y_evidence`: `window_focused_at_start/after_restore/after_expand:
  false`, `document_has_focus: false`. The ONLY focusing path is the
  deliberate second launch `koda --chat` (exact argv, pure
  `desktop::launch_intent`, tested): opens the chat and puts the caret in the
  composer — bind it to a GNOME shortcut yourself; Abito installs no global
  hook.
- **Keyboard:** once the human focuses the island, Tab reaches
  `#island-toggle` (“Abrir/Cerrar Abito”, `aria-expanded`, focus ring drawn
  on the island); Enter/Space opens the overview and focus moves to
  **Conversar**; Escape steps out of the composer, then collapses and
  returns focus to the island control.
- **44 px:** every visible control measured in the probe ≥44×44
  (`all_visible_at_least_44: true`: Conversar 132×44, Permitir 82×44,
  Denegar 83×44; Descartar aviso, chat and model controls likewise). The
  overview columns were narrowed (notices 236 px, card 228 px, both
  scrollable) so nothing overlaps the bottom-centre Conversar slot.
- **Screen readers:** notices are announced once per NEW notice in a polite
  `role=status` region (`Aviso: <title>. <detail>`), never on dismissal;
  the chat has its own polite region (per state change, not per token).

## K2-13 T6b-1 — «Hoy» inside the island

The island's day, per `design/k2-13-minikodas/02-hoy-todo-en-la-isla.html` (the human's choice, L38): three tabs
(Propuestas · Resultados · Errores) over the items the daemon really stored in `<island>/minikodas/hoy/`, the notch grown to
**300** — the height the chat already reaches (`geometry::CHAT_MAX_H`), so no new measure is invented.

- **Bridge.** `agentclient.rs` allowlists exactly three commands — `hoy_list`, `hoy_approve {id}`, `hoy_reject {id}` — and
  folds the daemon's `hoy` / `hoy_decided` / `hoy_approved` frames into ONE bounded closed view (`{items, truncated}`, 100
  rows, 4 000 chars of text). A row is rebuilt field by field: an off-vocabulary kind, status, action, id or provenance
  drops the row (never sanitised into a lie), and text loses control characters, the whole Unicode `Cf` set and
  U+2028/U+2029. A decision is final in the fold too: only a `pending` row can become `approved` or `rejected`, and a
  second frame never re-decides it. The command payload is exact: `pin` — or any other stray field — is not a command, so
  there is no PIN to carry (human decision L17 removed it).
- **View.** `#hoy` is a sibling of the notch body (`island-nusa-bodies.js`, model in `island-nusa.js`), opened from the
  fourth disc in the header's visible control cluster and shown only in the idle expanded overview. Rows are built with
  `textContent` from the model: item text comes from models and Telegram posts, so it is never markup. A proposal carries
  Aprobar / Rechazar (`24`, the artboard), and its TARGET is drawn whole (the daemon's 200 characters, wrapped, never
  ellipsised) because that is what is being approved — including who a `send` goes to.
- **A click never announces its own success.** `AgentConn::command` answers with the state at WRITE time, so the outcome
  only exists in a later `agent:state` (the path `settings.js` documents). One decision is therefore held until that state
  shows the row moved (`hoyDecision`) or the daemon's error counter moved (`last_error.n`), with a 3 s deadline that says
  the outcome is unknown and asks the day again; silence is never a success and never a failure. Every Aprobar / Rechazar
  is disabled while a decision is in flight, rows keep the order they were first drawn in (`hoyOrder`, so a decided row
  never sinks under the cursor), clicks are ignored for 400 ms after a repaint that moved rows, a refusal is shown from the
  daemon's closed code, and a read that could not be answered says so. Aprobar is never the default focus and Enter on a
  row never approves.
- **Height and clicks.** `#island` is sized inline by `island.js`, so the grown box is declarative (`data-hoy="open"`,
  `height: 300px !important`) and the page reports it to the host itself (`island_shape`, destination then settled). Without
  that report the lower half of `Hoy` would take no clicks. An empty day gives the room back (150).
- **Not wired here.** «Tus Minikodas ›» and the footer's next-run line need the Minikodas list (its island view is not
  designed yet); the S19 provenance chip is rendered when an item carries `provenance` and the daemon does not send it yet.

### Verifying K2-13 T6b-1

```
cd apps/desktop-tauri
node test-node/hoy-view-check.cjs           # the pure model: tabs, counts, rows, text safety, decisions, refusals
node test-node/island-hoy-check.cjs         # structure, wiring, tokens (no browser)
node test-node/island-hoy-visual-check.cjs  # the REAL island in headless Chromium (skips loudly without Playwright)
cargo test --test agentclient_frames hoy_client   # the closed command set and the fold
cargo test --lib agentclient                # the client state the page is given
```

## Configuration: pointing at the real backend later

Nothing to do for the shipped default: the lane targets
`http://127.0.0.1:11003` (`security.cjs BRIDGE_ORIGIN`) and reads
`<stateRoot>/bridge.json` — the dev state root is `apps/desktop-tauri/.runtime`
(`KODA_SOCKET_DIR` overrides the whole state root, as for M2). To enable the
real lane:

1. Create `.runtime/bridge.json` (mode **0600** — the descriptor gate
   refuses group/world-writable files, exactly like legacy) containing
   `{"v":1,"login":"your-login@tailnet.ts.net"}` — the same tailnet login
   the backend allows.
2. Start the Second Brain bridge on `127.0.0.1:11003`. If it lives
   elsewhere, set `KODA_BRIDGE_BASE=http://127.0.0.1:<port>` (origin shape
   only: `http://host:port`, no path/query/fragment). **Only point this at a
   backend you intend the app to drive** — it is the approval authority.
3. Without `bridge.json` the lane reports `bridgeStatus: disabled` and makes
   zero requests (fail closed), which is also what the tests and the probe
   rely on.

## Verifying M3

```sh
# all tests: 88 unit (50 pre-M3 unchanged + 34 M3 pure RED→GREEN + 4 M3
# unit) + 17 approval integration (in-process fake backend) + 8 M2 = 113
cargo test --manifest-path apps/desktop-tauri/Cargo.toml
cargo build --manifest-path apps/desktop-tauri/Cargo.toml
sha256sum apps/desktop-tauri/frontend/clay-engine.js   # R6 frozen, unchanged

# probe WITH the socket override; the approval step spawns its own fake
# backend and sets KODA_BRIDGE_BASE itself (in-process, loopback only):
cd apps/desktop-tauri
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 \
  GDK_BACKEND=x11 KODA_PROBE=1 KODA_SOCKET_DIR="$PWD/.runtime-probe" \
  timeout 150 cargo run
# → approval_evidence line:
#     base_origin_env "http://127.0.0.1:<fake>", fake_backend_spawned true,
#     posts_before_choice 0, card_before.state "pending" →
#     card_after.reason "Decisión enviada.",
#     execute_payload_hash_matches_card true,
#     bridge_status_before/after "healthy"
# → facade_evidence: choose_wired_denied true
# → stdout also prints the bare auth mode line `jar` (legacy parity)
```

## What M1a proves (and what it does not)

Proven by the probe's read-back, not by intention:

- native geometry per state: compact **304x44**, overview **672x176**
  (visible island 288x32 r14 / 640x160 r22 inside those windows),
- origin at the **top-centre of the work area**, clamp to the work area
  (X11 `_NET_WORKAREA` intersected with the monitor, scale-aware), X kept on
  snap (clamped only),
- **grow direction**: expanding while docked at the bottom keeps the bottom
  edge anchored (grows upward); at the top it grows downward; X centre anchored,
- window attributes: transparent, undecorated, always-on-top, skip-taskbar, no
  shadow, not resizable (the probe prints `is_always_on_top` / `is_decorated`),
- drag release never toggles; a short click (< 6 physical px movement) toggles
  compact↔overview — threshold and snapping live in the pure `geometry` module
  with unit tests (`cargo test`, test-first: RED → GREEN),
- original M1a R6 rendered as SVG-DOM in WebKitGTK (historical evidence).
  #347 now pins its own R7 engine at SHA-256
  `b699ebbc9e4d92b7a0ffbb213af32c58e0b164715f20dde25709ee14a9ccf76e`;
  that source update is not a claim of new native acceptance.

Not in this unit (later sessions): `window.desktop.*` bridge (M1b),
capabilities/CSP hardening (M1b), UDS transport (M2), approval HTTP (M3),
packaging/replacement of the installed Preview (M4, needs separate human
authorisation).

## Verifying M1b

```sh
# unit tests (bridge validation, snapshot/transition, geometry, core)
cargo test --manifest-path apps/desktop-tauri/Cargo.toml

# read-back probe: geometry + facade verbs + typed rejections + rate limit
cd apps/desktop-tauri
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 \
  GDK_BACKEND=x11 KODA_PROBE=1 timeout 120 cargo run
# → check the `facade_evidence` line: verbs_match_preload true,
#   invalid_call.rejected true with code "denied",
#   rate.rejections == 10 of 40 with code "rate-exceeded"

# single instance
DISPLAY=:0 XAUTHORITY=… GDK_BACKEND=x11 nohup ./target/debug/koda &
DISPLAY=:0 XAUTHORITY=… GDK_BACKEND=x11 ./target/debug/koda  # exits 0 at once
pgrep -c -x koda   # → 1
```

## Verifying M2

```sh
# all tests: 9 protocol unit (RED→GREEN) + 3 transport policy unit +
# 37 M1b tests (unchanged) + 8 receiver integration tests over real sockets
cargo test --manifest-path apps/desktop-tauri/Cargo.toml

cargo build --manifest-path apps/desktop-tauri/Cargo.toml
sha256sum apps/desktop-tauri/frontend/clay-engine.js   # R6 frozen, unchanged

# probe WITH the socket override (its own dir — never the Preview's root):
cd apps/desktop-tauri
DISPLAY=:0 XAUTHORITY=/run/user/1000/.mutter-Xwaylandauth.UV9RW3 \
  GDK_BACKEND=x11 KODA_PROBE=1 KODA_SOCKET_DIR="$PWD/.runtime-probe" \
  timeout 120 cargo run
# → transport_evidence line:
#     ready_ok true, frames_sent 2, notice_count 1,
#     connections_while_connected 1 → connections_after_disconnect 0,
#     preview_roots_detected_only[].connected_or_removed false
# → stdout also prints KODA_DESKTOP_SOCKET=<endpoint> (legacy line)
```

## Behaviour notes

- **Drag**: pointer tracked inside the webview; `drag_press/drag_move/
  drag_release` commands call the Rust core handlers. No global input hooks.
- **Motion**: grow = spring response 0.5 s, damping 0.72; shrink = 340 ms
  `cubic-bezier(.45,0,.2,1)` (the native window resize waits ~400 ms for it);
  `prefers-reduced-motion` snaps both directions. **Silence: no sounds at all.**
- **Click vs drag**: movement `< 6` physical px on release = click (toggle);
  otherwise a drag (snap to the nearest vertical edge, no toggle).

## Wayland limitations (why X11 is forced)

Under Wayland, per official Tao documentation:

- `set_outer_position` / absolute positioning: **not supported**,
- `set_always_on_top`: **not supported**,
- `cursor_position`: returns `0,0`,
- `_NET_WORKAREA` does not exist (no EWMH), so panel-aware clamping is
  impossible — only full monitor geometry would be available.

Without X11/XWayland the island cannot dock to a chosen edge, cannot be kept
above other windows, and cannot be clamped to the usable work area. The
`GDK_BACKEND=x11` launcher and the in-`main()` fallback are therefore load
bearing, not cosmetic.

## #384 — the Dot's avatar colours (frontend candidate)

`frontend/avatar-colors.js` is the pure contract for the Dot's colour, from the human

> «colores en ajustes por si alguien lo quiere cambiar, pero fijo el verde y los sub abitos especializados de difrentes colores»

- **The principal Abito is green by default.** No pose, activity, host condition, connected agent,
  notice or card is an input: `resolveColor(identity, overrides)` takes exactly those two arguments and
  ignores anything else a caller passes. An explicit human choice in Ajustes is the only thing that
  changes it — an explicit preference is not an identity and not an active agent, so refusing it would
  be inventing a prohibition nobody asked for. The default green is the frozen R6 engine's own skin
  gradient; the module never touches the engine, the island markup, CSS geometry or transparency.
- **A specialised sub-Abito has a stable identity color** over blue/mint/orange/purple:
  `defaultColor(identity)` uses FNV-1a/32 over the canonical id, independent of set membership.
  Adding or removing another specialist never repaints it. Repeated defaults and overrides are
  valid; names distinguish identities. There is no four-specialist cap or duplicate warning.
- **Each Settings option has a visible color name before selection and a 44px minimum target.**
  Radio semantics, one tab stop, arrow keys, Home/End and Space support keyboard use; selection
  and visible focus have separate rings. A successful save restores focus after rerender.
- **The Ajustes overrides are a validated closed schema** (`sanitizeOverrides`): only a customizable
  identity (the principal, or a real sub-Abito) may be keyed, and only the five palette colours may be
  values. Everything else — a provider/CLI slug, `__proto__`/`constructor`, a wrong type, an unknown
  colour name — is dropped: never applied, never thrown.
- **No specialist list is invented.** `settingsRows` returns no specialist row while no real sub-Abito
  exists, and `pi`/`claude-code`/`codex`/`opencode` are the connectors/providers the island already
  names, never sub-Abito identities.
- Checks: `node test-node/avatar-colors-check.cjs` (18), also run by `cargo test` through
  `tests/frontend_avatar_colors.rs`; the panel's model is covered by `test-node/settings-view-check.cjs`.

**How a choice reaches the Dot.** Ajustes writes it through the existing preferences command
(`prefs_action {action:"set_avatar_color",identity,color}`, validated in `src/prefs.rs` and applied by
`src/settingshost.rs` through the shared `prefs::transact` gate), `prefs.json` keeps `v: 1` and its `sound` untouched, and
the Settings controls and principal island consumer read it at boot and on every `prefs:state`.
The parent-authorized 16-line `island.js` transplant resolves only the principal preference,
never the active specialist. It sets `data-dot-color` for non-green overrides; CSS tints
only the three skin stops, retaining R6 bytes, poses and geometry. T2 reads the sole
specialist owner's immutable `identityView()` projection (`kind`, stable `id`, display `name`)
and its `abito:specialist-identities` notification; Settings never fetches/copies role
instructions or models. Actual role rows and the existing chat user icon show each identity's
color. Loading/unavailable identities have an explicit notice, not a healthy-empty claim.
Only while the specialist chip is visible, the header gives identity labels a second row
and retains all five named 44px controls in the first row at 400px and 320px. Settings
starts below both rows; principal-only header layout, island geometry and R6 stay unchanged.
A failed write is
reported beside the color controls with visible inline text and the existing aria-live announcement;
it keeps the previous colour (`save_failed`). The explanation survives rerenders, rejected retries and
pending retries, and clears only after a successful save response. The panel never announces a stored
choice it did not store.

**Verification boundary.** T2 specialist rows use the actual #327 owner projection; absent
identities are not rendered and their stored overrides remain untouched. Focus, caret and
drafts survive unrelated owner/prefs pushes. T2 checks and whole-layout screenshots are in
`evidence/integration-327-342-384/t2/` (run `node .../identity-check.cjs` and
`node .../browser-check.cjs <evidence-label>` from this worktree). The separate
`header-check.cjs <unique-label>` preserves the prior 9/10 failure and captures
320/400px top/middle/bottom before asserting containment. Its chat mock returns
`display_name`; real shipped greeting DOM is checked before and after page reload. The browser fixture serves
shipped markup/CSS and Settings/specialists modules at the default 400×640 chat geometry;
it loads all shipped scripts, opens the existing host seam with
`__islandSetState('overview')` / `__islandSetView('chat',400,640)`, and supplies IPC mocks
and trusted CDP input, not an application endpoint or model call. Reload storage is the
fixture's isolated `sessionStorage` adapter, not production `prefs.json` proof.
Chromium/CDP evidence uses an explicitly mocked IPC host,
not native Tauri/WebKitGTK or CSP proof. T1 integrates #342's preference serial gate with sound, display_name and avatar_colors.
Combined command and extracted production disk-helper checks are under
`evidence/integration-327-342-384/`; the latter adapt only AppHandle/path resolution, not
Tauri IPC or native delivery. They cover name→sound→color→reload, concurrent three-field
commits, rejected/no-op commands and failed rename without false publication. Donor browser outcomes
are not integrated/native acceptance. T2 connects identity colors, T3 handles native validation,
and T4 owns independent integrated review. No real model calls belong to T1 checks.

## #264 — the remembered position (GD049, "Persist panel position")

Inventory GD049: *"Load and save the assistant's desktop position across launches."*

> **Current behaviour (Koda, disc drag).** The bullets below describe the original #264 path, which Abito 0.3 retired
> (`Core::drag` only tracks click travel). Koda moves the island again, compact or expanded, from its own body
> — never from a control, link or selectable text, and never from a scrolling area. **Compact Koda is only the disc**
> (`geometry::COMPACT_DOT`, 40×32, round on all four corners; `island-layout.js COMPACT_DOT_W/H`): no bar, no activity
> line, no mini mascots and no «Responder» pill in ANY compact state, whatever is running or waiting. A click (< 6 px of
> travel) on the disc opens the island (`window.desktop.expand()` — the native click path no longer toggles from the
> disc); a drag moves it. A pending question/permission rides the disc as its state dot (sun = waiting, red = error; the
> visually hidden `#compact-flag` keeps the accessible name «Pi espera tu respuesta») and the question itself is read
> when the human opens the island. The pet may leave ONLY from the OPEN island, by dragging the character there
> (`island-desktop.js pickUpDecision`); compact never pulls it out.
> `island.js` reports screen coordinates through three main-window-only commands: `island_move_begin` once the
> press travels 6 px (a shorter press stays a click, and a compact click opens the island on release), `island_move` per
> pointer move, and `island_move_end`. The release stores the window origin in `AppState::island_origin` and persists it
> with `settingshost::save_island_position` (`Command::SetPosition`); launch reads it back before the first placement.
> `ensure_island_window` then places through `geometry::island_window_rect_placed`: compact, only the DISC (40×32) must
> stay inside the work area, so the disc reaches every edge; expanded, the whole window must fit, so near an edge it
> shifts just enough and collapsing returns it to the saved spot. With no saved origin the island stays top-centre.

- **Saved on release.** The one event that decides where the island lives is a drag
  release: `drag_release` → `ReleaseOutcome::Snapped` → `settingshost::save_position`,
  so only that outcome is persisted. A short click (toggle), a cancelled release and
  the periodic re-clamps write nothing — they never decided a placement.
- **Restored on launch.** `setup` loads `prefs.json` *before* the first geometry
  decision (`settingshost::start` runs first), then asks `geometry::restore_position`:
  if the saved origin still lies fully inside the **current** work area it is used
  verbatim; otherwise the existing M1a default (top-centre) is used. The docked
  `core.edge` is derived from the restored rectangle, so an island restored at the
  bottom still grows upward when it expands. The post-load geometry pin
  (`record_frontend_evidence`) re-pins to the same restored origin instead of
  snapping the island back to top-centre.
- **Never off-screen, never fatal.** A monitor removal, a resolution change or any
  origin outside the work area falls back to the default placement (`clamp_rect`
  equality is the "fully inside" test, so nothing half-restored is ever placed).
  Corrupt, truncated, over-bounded or wrongly typed `position` data reads as
  *no position* (→ default) and costs no other preference; a hostile value cannot
  panic (`unsigned_abs` bounds, `i32::try_from`).
- **Where it lives.** `prefs.json` stays **v1**; `position` is a new *optional*
  field (`{"x":..,"y":..}`, physical px), written only by the native drag path
  through the same `prefs::transact` gate and atomic writer as every other
  preference — so a settings change after a drag cannot drop the position and a
  drag cannot drop a settings change. A file written before #264 loads and writes
  back **byte-for-byte unchanged**.
- **Not exposed to the WebView.** `prefs::parse_command` is untouched: no payload
  can set or clear the position. `prefs::Command::SetPosition` is reachable only
  from `drag_release`, and rejects coordinates outside ±1 000 000 px.

**Verification (test-first: RED → GREEN).** RED: `cargo test --offline --locked` did not
compile — 30 errors naming exactly the API that did not exist yet (`Prefs::position`,
`Command::SetPosition`, `geometry::restore_position`, `ReleaseOutcome::saved_position`).
GREEN, same command with `CARGO_TARGET_DIR=$PWD/target`:

```sh
CARGO_TARGET_DIR="$PWD/target" cargo test --offline --locked --no-fail-fast
#   503 passed · 32 failed · 6 ignored, over 30 targets
#   lib 346 -> 356 (10 new: 5 prefs position + 4 geometry restore + 1 core save-on-release)
#   main (bin) 34, agent_daemon 14, approval_bridge 17, chat_local_model 15, daemonhost 7,
#   fixture_leaf 8, frontend_* 10, hotkey_portal 11, hotkey_x11 12, install_root 7,
#   install_script 1, models_selection 5, notice_click 4, own_window_no_wm 1,
#   packaging 1, tmpdirs 1, native_window_normal/question_producer 6 ignored, doc-tests 0
#
#   The 32 failures are PRE-EXISTING in this worktree, not from #264: question_receiver
#   (24) and transport_receiver (8) bind a Unix socket below `target/tmp`, whose path here
#   is 94 bytes against sockaddr_un's 107 -> PathTooLong / "path must be shorter than
#   SUN_LEN". Proven by re-running BOTH binaries with the #264 changes STASHED: the same
#   24 + 8 failures on the base commit e8065d4.
node test-node/*-check.cjs
#   15 of 16 exit 0; producer-check.cjs exits 2 on its usage line because it is a harness
#   (endpoint, runtime, cwd) driven by tests/transport_receiver.rs, not a standalone check
node tests/composer-ime-check.cjs   # 10 passed, 0 failed
```

Not verified here: the app was never launched on the desktop (the parent does that), so
the live drag → relaunch restore path is proven by the unit chain
(`core::release` → `saved_position` → `prefs::transact` → `geometry::restore_position`),
not by a real second launch.

## #380 — system / light / dark theme

`frontend/theme.js` owns one attribute, `<html data-theme>`, and one preference. Abito
follows the system theme by default; **Ajustes → Tema** (three radio buttons, 44 px,
arrow keys, filled + `aria-checked` when chosen) pins it to **Claro** or **Oscuro**, or
returns to **Sistema**. Full contract in `docs/theme.md`.

- **Two palettes, one design.** The dark palette is the shipped palette verbatim (every
  token is the literal that used to sit in `style.css`); the light palette is derived
  from it — same roles, same alphas over ink, warm sand surfaces from Abito's own clay.
  Role colours (`--go`, `--sun`, `--red-11`, `--island-live`, `--faint`), the Dot
  identity colours (#384), the motion policy (#304), radii, fonts and the frozen engine
  paint are never themed.
- **One closed preference.** `prefs.json` v1 gains an optional `theme` field, only
  `"system" | "light" | "dark"`; absent = system and absence is preserved, an unknown
  value reads as system, and `prefs_action` accepts exactly
  `{"action":"set_theme","theme":"dark"}` through the same sender/rate/serial gate as
  every other preference command. Refused values and failed saves change no data and
  publish no `prefs:state`.
- **Saved state is the only input to a paint.** Boot paints `system` immediately, then
  the saved mode (`prefs_action view` + every `prefs:state`); a failed save keeps the
  visible theme and says so in the panel. While the mode is `system`, exactly one
  `matchMedia('(prefers-color-scheme: dark)')` listener follows the OS; leaving
  `system` removes it, so an explicit choice can never be overridden. No polling, no
  second owner, no CSS media query, and no OS setting is ever written.
- Checks: `node test-node/theme-check.cjs` (19, real production module driven through
  fake DOM/MediaQueryList/IPC events), also run by `cargo test` through
  `tests/frontend_theme.rs`, plus `test-node/settings-view-check.cjs` and the closed
  enum/counter tests in `src/prefs_tests.rs`. Real native window appearance is
  parent-verified, not claimed by these checks.

## Layout

```
apps/desktop-tauri/
├── Cargo.toml            # normal crate; tauri v2 + single-instance + x11rb + libc/sha2 (M2)
├── build.rs              # tauri_build::build()
├── tauri.conf.json       # window contract, static frontendDist, strict CSP (M1b)
├── capabilities/main.json# least privilege: core:event listen/unlisten only (M1b)
├── run.sh                # GDK_BACKEND=x11 + cargo run
├── .gitignore            # /target/ + /.runtime*/ (M2 socket dirs, never committed)
├── tests/
│   ├── transport_receiver.rs # M2 integration: real UDS receiver + clients (+ Node producer)
│   └── approval_bridge.rs    # M3 integration: approval lane vs in-process fake backend
├── test-node/
│   └── producer-check.cjs    # drives the UNCHANGED legacy adapter.cjs (read-only) in tests
├── src/
│   ├── lib.rs            # lib target: bridge/core/desktop/geometry/workarea/protocol/transport/approval…
│   ├── bridge.rs         # PURE: payload/sender/rate gate + typed errors (+tests, RED→GREEN)
│   ├── card.rs           # PURE M3: expiry/proposals/card reason/projection/choose (+tests, RED→GREEN)
│   ├── requests.rs       # PURE M3: origin + route allowlist + login schema (+tests, RED→GREEN)
│   ├── retry.rs          # PURE M3: auth ladder — known rejections only (+tests, RED→GREEN)
│   ├── desktop.rs        # PURE: transition + snapshot shape (+tests)
│   ├── geometry.rs       # PURE: sizes, clamp, snap, grow anchor, click threshold (+tests)
│   ├── core.rs           # press/drag/release/toggle handlers shared by commands + probe (+tests)
│   ├── protocol.rs       # PURE M2: framing/validation/quota/dedupe/expiry (+tests, RED→GREEN)
│   ├── approval.rs       # M3: the lane (login read, cookie, request/authenticated/mint/poll/decide)
│   ├── http.rs           # M3: loopback HTTP/1.1 client (deadline, discard, 1 MiB, abort registry)
│   ├── fakebridge.rs     # M3: in-process fake api.py backend (tests + probe only)
│   ├── transport.rs      # M2: UDS receiver (perms, owner, quotas, cleanup) (+policy tests)
│   ├── workarea.rs       # X11 _NET_WORKAREA ∩ monitor, fallbacks
│   ├── chat.rs           # PURE: the closed chat_action verb set, draft/answer validators, typed safe errors (K2-05 removed the turn machine)
│   ├── chatclient.rs     # K2-05 PURE: the island's chat client of the daemon protocol: closed command set + ChatState view
│   ├── chathost.rs       # K2-05: chat_action / chat_attach / chat_attach_data, the reconnecting daemon connection, chat:state, drop set
│   ├── uploads.rs        # K2-05: only the native DropSet and raw-body helpers (the island upload store is gone)
│   ├── legacy_conversations.rs # K2-05: deletes the 0.1 conversation files on upgrade
│   ├── windowcapture/    # K2-06: ask Koda about my window (see docs/desktop/window-capture.md)
│   ├── localmodel.rs     # kept for specialists until U5d (was U1: loopback-only local endpoint client)
│   ├── chatlane.rs       # kept for specialists until U5d (was U1: lane types, availability)
│   ├── fakemodel.rs      # in-process fake llama.cpp router (tests + probe only)
│   ├── models.rs         # PURE U2: verified local registry, resource gate, listing; kept for specialists until U5d
│   ├── modelshost.rs     # U2: models_action command; kept for specialists until U5d
│   ├── probe.rs          # KODA_PROBE read-back script (geometry + facade + transport + approval + chat)
│   └── main.rs           # wiring, commands, publish, lifecycle, transport/signal, approval, placement
└── frontend/
    ├── index.html        # island markup + M3 approval card (display-only)
    ├── style.css         # reused island tokens
    ├── desktop.js        # window.desktop facade over invoke/events (M1b)
    ├── island.js         # motion, pointer forwarding, notices + approval card (M2/M3), chat view motion (U1)
    ├── chat-view.js      # PURE U1 helpers (labels, send gate, announcements) — node-tested
    ├── chat.js           # U1 chat surface (composer, transcript, live region)
    └── clay-engine.js    # frozen R6, byte-for-byte, DO NOT EDIT
```

## M4 format A — user-local package (staged only)

Contract: `docs/desktop-packaging-plan.md`. Nothing here installs, replaces or
launches an installed app.

```sh
node packaging/build.cjs --out "$PWD/dist"   # offline release build + stage + receipt
node packaging/verify.cjs dist/koda/<version>   # re-hash vs receipt, no launch
```

- Build: `cargo build --release --locked --offline --features tauri/custom-protocol`
  (`custom-protocol` makes Tauri a real release: without it the binary embeds
  the build-tree path as a dev build). Gates before building: engine pin (public `checkR6`, now R7)
  (`b699ebbc…`), curated `frontend/` list, CSP without remote/unsafe sources,
  capabilities = listen/unlisten only, no `devtools`/shell/fs/http features.
- Stage: `koda` (release binary), `koda-launcher` (no args;
  refuses the whole `LD_*` family, `GDK_DEBUG`/`GTK_*` debug, WebKit inspector vars and every `KODA_*` knob except `KODA_PROJECT_ROOT`; forces X11),
  `com.abitog.Koda.desktop` (template, `@INSTALL_DIR@`), `receipt.json`
  (sha256 of every file, `Cargo.lock`, config, frontend, rustc, git HEAD and a
  clean-tree attestation). `build.cjs` REFUSES to build when the product paths
  have uncommitted or untracked changes: build from a clean checkout
  (`git worktree add ../abito-m4-clean <commit>`).
- Identity: `com.abitog.Koda`; installed runtime root
  `$XDG_RUNTIME_DIR/koda` (never `abito-desktop*`); the project root of
  an installed build comes only from `KODA_PROJECT_ROOT` (absolute,
  normalized, existing dir) — otherwise the transport reports unavailable.
  Debug builds keep the dev layout. Tests: `tests/install_root.rs`
  (also under `cargo test --release`), `test-node/packaging-check.cjs`.
- Verified here: release build offline; identical binary hash on a rebuild at
  the same path; the verifier rejects a binary that embeds the source-tree
  path or devtools markers; a smoke run of the release binary (probe, private
  roots) reached `ready_ok: true`, 18 SVG R6 elements, exit 0. Smoke script
  (`packaging/smoke.sh <stage-dir>`) is versioned: it runs the binary with
  `KODA_PROBE=1 KODA_PROJECT_ROOT=<private dir> KODA_SOCKET_DIR=<private dir>/sock`
  directly (not through the launcher, which refuses those knobs).
- NOT verified: reproducibility across different checkout paths; behaviour
  of an actually installed copy; Pi session against the new root.

## N9 — one-command install (user-local)

```sh
sh packaging/install.sh artifacts/koda-0.1.0-<commit>   # or dist/koda/<version>
sh packaging/install.sh --uninstall
```

Verifies EVERY file against `receipt.json` first (any mismatch, extra file, symlink,
non-clean provenance or foreign identity aborts without touching anything), then
installs binary + launcher + icon (+ template and receipt) into
`~/.local/share/koda` (`--prefix` to override) via temp-file + rename (a
running binary can be replaced), and writes
`~/.local/share/applications/com.abitog.Koda.desktop` with
`Exec=env KODA_PROJECT_ROOT=<root> "<launcher>"`. The project root is required:
`--project-root DIR` (the folder your agent sessions run in). Idempotent; `--uninstall`
removes exactly our files and the entry. Tests: `test-node/install-check.cjs`
(11, toy stage in temp dirs). Never touches `com.abitog.Abito*` roots.

### Packaging after K3-09 M6c-1 — the dead JS no longer ships

- **No longer staged:** the 86 files of `desktop-daemon/` (46), `desktop-harness/` (33) and `desktop-pi/` (7), and the
  seven directories that held them. M6a/M6b removed every spawn, so a stage is now six flat files — `koda`,
  `koda-launcher`, `koda-transcribe`, `koda.png`, `com.abitog.Koda.desktop`, `receipt.json` — plus
  `koda-runtime-linux-x64.tar.gz`, and it creates no directory at all. `packaging/build.cjs` copies `lib.cjs` `STAGED`
  and nothing else; the old lists stay in `lib.cjs` as frozen data (`RETIRED_LEGACY_FILES` / `RETIRED_LEGACY_DIRS`).
- **Upgrading an installed 0.2.x:** `checkInstalledLayout` tolerates those 88 paths (the 86 tree files plus the two
  `RETIRED_FILES` of a real 0.2.x payload: a regular file at exactly that relative path) and their seven directories (a
  real directory at exactly that path, never a link), so an update over a
  0.2.0-0.2.2 prefix installs instead of refusing. The update then retires the 88 files one by one
  (`RETIRED_ALL_FILES`, regular files only: a symlink or a directory at such a path is left alone with a warning) and
  KEEPS the seven now-empty directories. `--uninstall` is the only place they are taken away: `rmdir`, deepest first,
  real and empty only, never `rm -r`, and silently — only a KEPT directory prints a note, and a file somebody else put in
  one keeps the directory. The retry after that still finds them: `install.sh` carries an independent literal copy of the
  list (pinned to `RETIRED_LEGACY_DIRS` by `upgrade-check.cjs`), because by then the installed runtime — today the only
  other source — is already removed.
- **The runtime archive stays:** `install.sh` needs the `node` inside `koda-runtime-linux-x64.tar.gz` to run the
  closed-set verification (a user machine has no system Node), and `PREFIX/runtime` is what hosts the engine, so the
  archive is still staged, hashed and extracted on install. Tests: `test-node/packaging-check.cjs` (the shrink) and
  `test-node/upgrade-check.cjs` (a frozen full 0.2.2 prefix upgraded by the real `install.sh` in a temp HOME).
- **Not fixed here (M6c-2):** the macOS bundler (`packaging/macos-config.cjs`), the Windows NSIS payload
  (`packaging/windows/stage-runtime.cjs`) and the CI public smokes still reference and stage those same directories;
  they are untouched by this step. UNVERIFIED there: cargo/node only, on Linux.

## #408 — Unified Ajustes with sub-tabs and an island that grows to fit

- **One entry:** the gear (overview and chat header) opens **Ajustes**. The separate Cuentas, Conectores and Modelo header buttons are gone; the old open events (`abito:settings-select` with a tab id) still deep-link into the matching tab.
- **Sub-tabs** (a real `role="tablist"`: arrows wrap, Home/End, roving tabindex, `aria-selected`, 44 px, visible focus): General · Conexiones · Blobs · Apariencia (K2-05 U5c: «Modelos» is gone). Names, order, icons and hints live in one table, `settings-view.js` `TABS`; rename or reorder there.
- **Where things went:** atajo + sonido → General; saludo, movimiento, tema, colores → Apariencia. K2-05 U5c: the local-models picker (`#models`, `models.js`) was removed; the engine owns the chat model.
- **Cuentas / providers (#410 r2):** one compact LIST row per provider (`providerRows`): the provider name, its status **Conectado / No conectado / En curso / Error**, and two connect buttons — `API` (manual key) and `Auth` (account sign-in) — only for a method the provider offers. Nothing else per row by default: a live login collapses the row to «Cancelar» with the device code / URL / masked prompt under it, a connected row adds «Cerrar sesión», an error or cancel stays on the row that caused it. Errors are the UI's own sentences; engine text is never rendered. Same daemon protocol and the same masked-field → `auth_reply` → cleared path; approvals stay UI-only.
- **Auto-expand (S4):** opening Ajustes calls `settings_view {open:true}`; Rust (`geometry::settings_visible`: 720 wide, height `min(680, work area − gaps)`, ≥ 240, narrower on small screens) stages the resize on the docked edge and clamps it to the work area. Closing sends `{open:false}` and the previous chat rectangle is restored. The page never sends a size; the payload is exactly one boolean. Compact and overview sizes are untouched.
- **Tests:** `test-node/settings-view-check.cjs` (tabs table, tablist keys, provider rows), `test-node/pills-check.cjs` (tab routing, size request), `src/core.rs` tests (grow, exact restore, small work areas, forget on leave) and `settingshost` payload test.

### #408 — Conexiones merge

- **Conexiones** replaces Cuentas + Conectores: «Proveedores de IA», «Agentes de código» and «Servicios» in one tab (`connectors` still resolves to it through `tabAlias`).
- **The key is write-only:** never shown back, logged, put in a view/IPC payload or sent to the WebView (`hasCredential` only). The masked editor behind «Editar» in the owned-account row is the only way to set, keep or clear it; it saves through `abito_account_create|abito_account_save|abito_account_endpoint_set` into Abito's own 0600 `accounts.json`.
- **Deleting an account:** «Quitar conexión» on the owned-account row (`abito_account_remove`) deletes the account and its key from `accounts.json`. Failure changes nothing and says so: «No se pudo quitar la conexión. No se cambió nada.»
- **No copy from Pi (#409):** there is no import of Pi's `nan` connection; the key is entered by hand in the UI. The daemon, its protocol and `desktop-daemon/src/auth.cjs` are unchanged and still never read the user's Pi credentials.
- **Tests:** `test-node/pills-check.cjs` and `settings-view-check.cjs` (no Pi card, no Pi IPC command, the owned-account row).

## #315 — Autostart + tray with states

- **Tray (Linux first):** a `tray-icon` tray (`src/trayhost.rs`) shows one of four
  shape-distinct glyphs (`src/tray.rs`, 32×32 RGBA drawn by pure pixel rules —
  clean ring / dashed ring / ring + badge dot / dimmed ring + slash, in the
  §1.1 tokens `--go`, `--island-live`, `--sun`, `--faint`). The state derives
  from the same snapshot facts the page sees (`docs/desktop-visual-language.md`
  §10.3): a pending approval card, question or `island-agent/1` ask → *Espera tu sí*; a connection
  that is not `connected`/`working` (or a failed transport) → *No disponible*
  (unknown names fail closed); `working` → *En curso*; otherwise *Listo*.
- **Menu:** Mostrar Abito · Ocultar (the `Action::Hide` funnel) · Arrancar al
  iniciar sesión (the #315 autostart toggle) · Salir (`quit_clean`). Every
  step fails soft: a host without a working tray service runs tray-less and
  says why on stderr. Non-Unix builds compile honest no-op stubs.
- **Autostart (user-local XDG):** `src/autostart.rs` installs or removes
  `autostart/koda.desktop` under `$XDG_CONFIG_HOME` (default
  `$HOME/.config`), mirroring the packaging `.desktop` template (quoted
  `Exec`, unquoted `Icon`). The entry file IS the toggle's state — no
  parallel preference store; enabling is idempotent (temp file + rename,
  0644) and replaces a corrupt entry. A failed change leaves the check mark
  synced to the file system, never to the wish.
- **Tests:** `src/tray_tests.rs` (state matrix, priority, fail-closed names,
  glyph determinism and pairwise shape distinctness) and
  `src/autostart_tests.rs` (closed template, quoting/refusal rules, path
  fallback, round-trip in temp dirs, corrupt replacement, missing dir
  creation). Cargo.lock is untouched (the `tray-icon` tauri feature adds no
  packages).
## #368 / F099 — closed, gated focus of terminal / agent session / editor

- **One command, closed enum:** `focus_host` accepts exactly `{"target": "terminal" | "session" | "editor" | "gentle-shell"}`. The payload never carries a command, a path or a window id, so a caller can only ask for a class of window the closed allowlists already accept (`src/focushost.rs`: `TERMINAL_CLASSES`, `EDITOR_CLASSES`, boundary-exact match — `codesign` never matches `code`).
- **AVISOS-03 T7 — `gentle-shell` opens the PROJECT FOLDER, never a session id:** Gentle Shell Desktop cannot open a session by id (RESULT.md §5), so `{"target": "gentle-shell", "origin": "pending" | "notice", "id": "<live uuid>"}` launches `gentle-shell-gpui <folder>` (the CLI's FOLDER argument, no shell, one argv item) on the session's folder. The page supplies no path: the folder comes from the host's own record of the id (`transport::cwd_for`), carried on the optional QP/1 `cwd` field (attention and question frames: absolute, ≤2048 bytes, no control characters, refused otherwise); the snapshots publish only `folderOpen`/`folder_open`, never the path. Before any launch the path is re-validated (absolute, existing directory, no control characters) and a detached, reaped child is spawned best-effort, logging one redacted line (`island: gentle-shell folder open: spawned|unknown_folder|folder_gone|no_app|failed`). Unknown folder, missing app or a failed spawn answer a public Spanish reason and open nothing; `KODA_GENTLE_SHELL_DESKTOP` names a different executable as an ABSOLUTE path to an existing file (tests use a fake script that records argv); a bare name or relative path in the override is refused (spawns nothing, answers the missing-app reason, logs `no_app`), and the fixed `gentle-shell-gpui` name is resolved from every PATH entry (a relative entry is resolved against the host's current directory to an absolute path) and spawned by that absolute path, so `Command::new` never searches PATH. Linux first: `gentle-shell-gpui` on PATH; Windows/macOS are UNVERIFIED.
- **Gate order mirrors `open_chat_url`:** sender → payload validation → rate limiter → effect. A rejected call returns a public Spanish reason, spends no rate budget and reaches no effect.
- **`session` semantics:** an agent-session window is a terminal-class window whose title carries the standalone agent tokens `pi` / `herdr` (token match: `pip install` is NOT a session window). A plain `terminal` ask accepts any terminal-class window; `editor` wins even when the title mentions the agent.
- **Resolution is wmctrl/xdotool-FREE:** `_NET_CLIENT_LIST_STACKING` + `WM_CLASS` + `_NET_WM_NAME` over the existing x11rb dependency; the TOPMOST match is focused with the EWMH `_NET_ACTIVE_WINDOW` client message (`set_input_focus` fallback). No process is spawned with a caller-influenced argument. On GNOME/Wayland this sees XWayland windows only; a native-Wayland window that is not found is an honest per-target Spanish reason ("No encontré una ventana de terminal/sesión de agente/editor abierta."), never a guess; a connect or activation failure is the platform reason.
- **Non-Linux** is an honest stub (the same Spanish platform reason); nothing is attempted.
- **Tests:** `src/focushost_tests.rs` — closed enum, payload shapes, gate order and budget, classification table, topmost pick, and the honest no-match / failed-activation decisions.

## #366 / F093 — the typed Ajustes placement pref

- **One optional v1 field.** `prefs.json` gains an optional `settings_window` bool (absent = the
  in-island default of #408; a non-bool stored value is dropped on load, so a hostile or damaged
  file reads as the default). `false` stores no key at all: an untouched file keeps its bytes.
- **One closed command.** `prefs_action {action:"set_settings_window", settings_window:<bool>}` —
  exactly two keys, no coercion (a number, string or null is refused and changes nothing). It
  persists through the shared `prefs::transact` gate and atomic writer like every other pref.
- **Projection.** The `prefs_action` view and the `prefs:state` event carry `settingsWindow`
  (effective bool: the default `false` when nothing is stored).
- **Where it is chosen.** Ajustes → General (added with the window itself, #366 T2); the in-island
  panel remains the default and the fallback for any window failure.
- **Tests:** `src/prefs_tests.rs` (`f093_*` — exact command shape, persistence and round-trip,
  untouched-file bytes, hostile values dropped) and `src/settingshost.rs` (`f093` projection test).

## #366 / F093 — Ajustes in its own window (opt-in)

- **One closed command.** `settings_window_action` accepts exactly `{"action":"open"|"close"}` (no URL, label or size). Gate order: sender (`bridge::sender_ok`) → shared rate limiter → payload → effect.
- **The typed pref chooses.** `open` creates or focuses the window only when `settings_window` is stored `true`; otherwise it answers `{"open":false}` and the page opens the in-island panel (#408, the default). Any command failure also falls back to the in-island panel.
- **Rust creates the window.** Label `settings`, the SAME page (`index.html`), decorated, resizable, not always-on-top. `bridge::sender_ok` and the navigation lock admit exactly the labels `main` and `settings` (exact, case-sensitive); the URL allowlist is unchanged. Closing it never quits the app.
- **Same page, window mode.** `settings.js` detects the label, sets `body[data-window="settings"]` (append-only CSS hides the island chrome) and opens Ajustes at once; closing the panel closes the window and never resizes the island.
- **Chosen in** Ajustes → General → «Abrir Ajustes en su ventana».
- **T6.2 — size (design D2).** The window opens at **960×640** (min **720×480**, logical px, scale-aware). The size it is resized to is remembered: the debounced persister (700 ms of stillness after the last resize, one background thread, no per-pixel writes) stores the logical size as the typed optional pref `settings_window_size` `{w,h}` through the SAME `prefs::transact` gate and atomic writer as every other preference. The page can never supply a size: the command is Rust-side only (`Command::SetSettingsWindowSize`, like #264's position) and the value comes only from the window's own resize event payload, read on the main thread (no window getter while a lock is held or off the main thread). Bounds 720..=3840 × 480..=2400; anything else is hostile data dropped on load; absent = the design default, never written, so an untouched `prefs.json` keeps its bytes. On open, a remembered size is used only when it fits the CURRENT work area — otherwise the 960×640 default — and whatever was chosen is clamped into the work area, never below the minimum. The in-island Ajustes keeps its existing 720×680 column.
- **Not verified here:** no GUI was launched; window creation is covered only by pure tests (payload, pref decision, gate).

## #366 / F094 — the quick panel inside the island

- **Entry.** Right-click (`contextmenu`) on either Ajustes gear opens a small popover inside the island. A normal click keeps the #408 behaviour exactly. There is no long-press. The gesture is not discoverable by itself; the human should judge whether it needs a visible hint.
- **Content.** Exactly three toggles: sound, theme (system/light/dark) and auto-close seconds, plus «Todos los ajustes» which opens the full panel.
- **No new command.** It reuses the closed `prefs_action` commands (`sound_on/off`, `set_theme` through the same `chooseTheme` sender, `set_island_interaction` with the full typed pair). The saved projection is the truth; a failed save keeps the previous value and says so. Auto-close is validated by `autoCloseProblem` before any IPC.
- **View-model.** `quickPanelView` (`settings-view.js`) reuses `themeView` and `islandInteractionView`, so the quick panel and the full panel cannot disagree. Escape, an outside click or a view change closes it. It is not built inside the settings window.
- **Tests.** `test-node/settings-view-check.cjs` (`F094`, plus a source contract). No index.html change: the panel is built from DOM nodes.

## K3-09 M3 (S1/S2a) — the Telegram session moves to the engine's SecretStore

Abito-core JC-14 gave the engine its own SecretStore and made it the owner of the Telegram credentials:
`<island>/keystore/telegram/session` (`{apiId, apiHash, session}`, 0600) is written by the engine, restored by the
engine at boot with no login and no frame from the island, replaced when Telegram rotates the session, and deleted on
`telegram_logout` or when Telegram reports the session dead. Until then Koda was the only owner: `src/secrets.rs`
keeps the triple in the OS keychain and hands the session over with `telegram_session_restore` at every start. Two
owners of one account is the bug this unit removes. This section is the contract; the DECISION is pure
(`src/telegrammigration.rs`), the frames are `src/agentclient.rs`, and the host wiring is S2b — nothing here touches a
keychain, a socket or a real account.

### The frames this unit speaks (PROTOCOL.md «Secret frames», «Telegram frames»)

- **Presence only.** `secret_put{scope,name,value}`, `secret_status{scope,name}` → `secret_status{scope,name,present}`,
  `secret_delete{scope,name}` (idempotent). No verb READS a value back. Ids are `[a-z0-9][a-z0-9._-]{0,63}`, values
  are 1–16384 UTF-8 **bytes**; anything else is refused locally before a byte is written (`SecretId::new`,
  `SecretValue::new`, `restore_line`).
- **A reply answers ONE question.** `secret_put`, `secret_status` and `secret_delete` all answer with a
  `secret_status` frame carrying THEIR id, so `parse_secret_status(frame, expected)` refuses a reply whose
  scope/name differ from the id we asked about: another secret's `present:true` (or a `secret_delete` reply turning it
  into `present:false`) can never stand in for the Telegram proof.
- **Every ask is mapped totally** (`secret_status_answer`): the expected id's reply is `Present`/`Absent`; a timeout,
  any closed error but `bad_request`, an unknown code, a malformed frame or a reply about another secret is
  `Unknown` — never `Absent`, because `Absent` is a claim about the engine's store and a lost answer says nothing
  about it. `bad_request` is `NotNegotiated`: the peer does not speak the secret lane at all.
- **Closed errors.** `bad_request`, `store_not_private`, `unavailable`, `failed`, `rate_limited` (more than 30 secret
  frames per minute per connection). A refusal is a code and nothing else: no value, no free text
  (`secret_error_code`, `parse_restore_refusal`).
- **`telegram_session_restore{apiId, apiHash, session}`** is answered by ONE frame to the requester:
  `telegram_status{state:"connected"}` when Telegram did not rotate the session, `telegram_session{session}` when it
  did — plus the closed error set. A BROADCAST `telegram_status{connected}` caused by another client can arrive
  earlier and is NOT the answer. `restore_outcome` maps only those frames and is total: a timeout, an unknown frame, a
  session off-contract or a status that is not `connected` is a REFUSAL, never `Ok`, so a restore nobody understood
  keeps the keychain. (A non-`connected` status is never fed to it: the answer gate below does not name one, which is
  what keeps a broadcast `disconnected` from becoming a recorded `failed`.) **An `error` whose code is outside the
  closed set is `unavailable`** (retryable, never recorded): a code we do not know must never be able to disable the
  migration for ever.
- **R4-001 — the answer is matched to ITS request by the host.** The wire carries no request id, so `restore_outcome`
  cannot tell a broadcast `telegram_status{connected}` (another client, another account) from the answer to our own
  restore. `RestoreAnswerGate` is the pure half of that match: arm it AFTER the restore line was written, offer it the
  frames of each read burst, and only the frame it names may become `Event::RestoreAnswered`. A frame read before the
  send never answers, the first answer closes the gate until the next arm, and within one burst `telegram_session` or
  an `error` wins over a `connected` status. A `telegram_status` whose state is NOT `connected` (`disconnected`,
  `awaiting_code`, `awaiting_password`, no state at all) never answers at all: PROTOCOL.md makes `connected` the one
  status a restore is answered with, so any other state is an observation — the gate stays armed and a following
  `connected`, `telegram_session` or closed-code `error` is still the answer (in a burst `[disconnected, connected]`
  the answer is the `connected`, index 1). Left out, that rule would let the engine's own `disconnected` broadcast
  close the question and be classified as `Refused(failed)` — the one refusal the machine RECORDS. Honest limit: a
  `connected` broadcast that lands after the send in a DIFFERENT read than the real answer is still indistinguishable,
  and the gate takes it.
- **`secret_put` is not needed by this unit's logic** (presence-only reads) and is built anyway: it is ~15 lines, it
  is the only frame a value ever travels in, and it is what S3 will use.
- **Minikodas / «Hoy» / transcription need no routing change.** The host talks to whichever daemon owns the island
  (`session.json`), and those verbs are the same closed frames on both. What the host CANNOT do is tell the engine
  from Koda's own daemon: `hello` has no identity field, `ready` needs only `type`, and there is no
  `ready.features.secrets` (nor a version in `welcome`) yet. A peer without the secret lane is therefore detected by
  its ANSWER — `bad_request` to a secret frame — and reported as `Surface(unavailable)` with the keychain untouched.
  A future `features.secrets` flag only changes how the HOST fills `EngineState`/`StatusAnswer`; no transition of the
  machine changes.

### The ownership journal (the fact that changed the machine)

Jesscore confirmed (1-dic, against `release/0.2` `c771c73`) that `telegram_session_restore` writes
`<island>/keystore/telegram/session` with `{apiId, apiHash, session: rotated ?? session}` ONLY when the store is empty
or already holds EXACTLY that session. A DIFFERENT stored session is never overwritten: the restore connects, and the
engine's own (newer, possibly other-account) session stays in the store.

So `present:true` proves «the engine holds A session», not «the engine holds OURS», and there is no frame that reads a
value back to compare. Deleting the keychain on presence alone would therefore throw away the only durable copy of our
session while it stays authorised on Telegram — with no way to log it out. The machine needs a second, DURABLE fact:

- **The ownership journal** — «a restore of OUR triple was sent into an empty store, the engine answered it, and the
  host wrote that down before asking for the final presence» — is the machine's second fact, and **the copy-only host
  does not keep one**: `Action::RecordRestoreAcknowledged` is answered `Event::JournalWritten(true)` WITHOUT
  persisting anything (nothing consumes ownership without a deletion), so every run starts ownerless. It comes back
  WITH the retirement slice (R28 + a serialization story for keychain writers).
- `present:true` + ownership + **an engine proof of ownership** would retire the keychain copy
  (`DeleteKeychainEntries`, then the marker). That proof does not exist yet (R28 is not shipped) and the OS keychain has
  no compare-and-swap, so a retirement cannot be made safe against another writer from here: the machine keeps the
  capability and the host executor never reaches it (see «S2b-2a»). `present:true` with no ownership ⇒
  `Surface(session_conflict)`: no restore, no deletion, NO marker, so a later run (and the person) can still decide.
  The island never invents UI for it: `session_conflict` is a closed code with no sentence in this slice.
- **R1-001 — a fresh presence does NOT prove the session is ours.** A broadcast `connected` of another client, read in a
  DIFFERENT burst than our real answer, can be taken as that answer (the gate's honest limit), so the journal itself
  may describe a session we never put there; presence then proves «the engine holds A session», the other client's.
- **`StatusAnswer::Present { proved }` is the machine's third fact, and the copy-only host always sends
  `proved:false`.** The fingerprint helpers (`session_fingerprint`, `entry_digest`, `parse_stored_fingerprint` in
  `agentclient.rs`, with their known-answer tests) are the contract for the later R28 slice; nothing in the executor
  uses them yet.
- **Copy-only is the behaviour, not a fallback.** `present:true` after our restore answers `Nothing` (phase `done`):
  the keychain is KEPT, the keychain is never written, deleted or replaced, and no marker is written. Retiring that copy
  needs the engine's proof AND a serialization story for keychain writers; both are later slices.

### The invariants (each has a test and a mutation)

1. **Delete only after proof AND ownership — and never from this host.** A deletion needs a fresh `present:true` for
   `{telegram,session}`, the ownership journal AND `StatusAnswer::Present { proved:true }` in that very answer. Never on a failed
   restore, never on `unknown`, never on an ownerless presence, never on a cached/earlier/broadcast fingerprint: a
   fresh presence proves a session exists, not that it is ours (R1-001). The copy-only executor always feeds
   `proved:false`, so no production run reaches the deletion at all.
2. **A rotated session is the engine's.** Telegram re-authorises on restore and the engine answers with a NEW session
   (already in its own store). The host writes NOTHING: the keychain copy stays as it is (deprecated, untouched) and
   the reply is answered `RotatedSessionStored(true)` because it was a well-formed `telegram_session`.
3. **A partial triple is never a restore.** A partial set asks presence once, `present` without the journal is a
   `session_conflict`, `absent` sends nothing.
4. **The engine's session is only ours when we journalled it.** A `present:true` we cannot claim is a
   `session_conflict`, never a silent deletion and never a marker.
5. **Idempotent.** A «migrated» marker answers `Nothing` even when the keychain cannot be read. Retirement of the
   keychain copy (and the journal that would make a crash converge) is a later slice.
6. **Every failure keeps the triple and surfaces only a closed code** — never a value, never free text. A refusal no
   later run can fix (`telegram_session_invalid`, `telegram_credentials_invalid`, `store_not_private`, `failed`,
   `telegram_failed`, `telegram_already_connected`, `bad_request` — everything `Code::engine_sent` that is not
   `Code::retryable`) is also `RecordRefused(code)`d so the host does not re-send the same restore on every start. The
   page mirrors exactly that split: only `rate_limited`, `paused`, `telegram_flood_wait` and `telegram_unavailable`
   borrow the «next time Koda starts» sentence (C7: `telegram_failed` used to, and must not). Only a code the ENGINE can send is ever recorded: an error outside the closed set is `unavailable`
   (retryable), and `session_conflict`/`session_lost` are the island's own readings, so no foreign code can disable
   the migration for ever.
7. **No secret in any `Debug`/`Display`/error.** `SecretValue` prints `<redacted>`, `Triple` redacts both credentials,
   and both the dedicated test and the brute force grep the fixture values out of every `Debug` line.
8. **No marker in this slice.** A marker would claim a retirement that did not happen: `migrated` is never written,
   and a run that is somehow asked for one surfaces `failed`.
9. **The retry budget is bounded, and the HOST owns the counter.** `Context::retry_budget` is the number of attempts
   the run still has — the host persists it between attempts and hands it back on the next `plan`, which only caps it
   at `RETRY_BUDGET` (3); `Migration::retries_left()` is the number to store after the run. So an unreachable engine, an
   `unknown` presence and a retryable refusal all spend the same budget, and each path ends with exactly ONE closed
   code when the budget is spent: `Surface(unavailable)` for an unreachable engine and for an `unknown` presence, the
   REFUSAL's OWN code (`rate_limited`, `paused`, `telegram_flood_wait`, `telegram_unavailable`, `unavailable`) for a
   retryable restore refusal — one decision never reports two codes, and a rate-limited restore never ends as a
   generic `unavailable`. The engine allows 30 secret frames per minute per connection and a normal run spends exactly
   2 `secret_status` frames (before and after the restore); the worst case with a full budget is 8, still inside the
   limit.
10. **The restore is answered by ONE frame, and only that frame counts.** `Event::RestoreAnswered` carries the answer
    to our own request, matched to it by the host (`RestoreAnswerGate`: armed after the send, one answer, nothing
    before the send, and a status counts only when it is `connected`); every other `telegram_status` arrives as
    `Event::TelegramState`, which may only refine the read-only state (a `connected` observed while the presence
    question is open stops a restore the engine would refuse) and NEVER advances a phase, journals or deletes
    anything.
11. **The acknowledgement is answered, never persisted.** A successful restore emits ONLY
    `RecordRestoreAcknowledged`; the copy-only host answers `Event::JournalWritten(true)` without writing anything (the
    next action is the presence question), and `false` would end the run with `Surface(failed)`, keychain kept, no
    marker. An ack in any other phase answers nothing.
12. **A journalled ownership with an empty store is a lost session** (`Surface(session_lost)`, nothing re-sent, nothing
    deleted, no marker). The copy-only host never reaches it — it keeps no journal — and it is not a recorded refusal.

### Failure matrix

| situation | actions | keychain |
|---|---|---|
| engine unreachable | `RetryLater` (≤ `RETRY_BUDGET`); the unit that spends the last of it surfaces `retry_budget_spent`, and a start that begins with 0 sends NOTHING | kept |
| peer without the secret lane (`EngineState::NotNegotiated`, or `bad_request` to the status ask) | `Surface(unavailable)` | kept |
| the retry budget of the attempt is already 0 (unreachable, `unknown` presence, retryable refusal) | ONE `Surface` + `Done`: `unavailable` for the first two, the refusal's own code for the third | kept |
| no keychain entry, engine holds a session (the host keeps no journal) | `AskSecretStatus` → `Surface(session_conflict)`: a session we cannot claim is never ours | empty, untouched |
| the engine holds a REPLACEMENT session (another account, a re-authorisation) | `AskSecretStatus` → `Surface(session_conflict)`: the keychain is never compared and never touched | untouched, no marker |
| no keychain entry, engine has nothing | `AskSecretStatus` → `Nothing` (no marker: nothing was migrated) | empty |
| partial triple, presence `absent` | `AskSecretStatus` → `Nothing` | kept (partial) |
| partial triple, presence `present` | `AskSecretStatus` → `Surface(session_conflict)` | kept (partial) |
| **the machine asks `DeleteKeychainEntries`/`WriteMarker`** (unreachable: the host always sends `proved:false`) | answered `KeychainDeleted(all false)` / `MarkerWritten(false)` ⇒ `Surface(failed)` | untouched, no marker |
| engine holds a DIFFERENT session (no journal) | `AskSecretStatus` → `Surface(session_conflict)`, no marker | kept |
| restore answered `Ok` | `RecordRestoreAcknowledged` (answered, not written) → `AskSecretStatus` → `Nothing` (copy-only) | kept |
| restore answered `Ok`, presence still `absent` | `Surface(session_lost)` (machine reading) | kept (the only durable copy) |
| restore answered with a rotated session | `StoreRotatedSession` → `RecordRestoreAcknowledged` (no keychain write) → host confirms → `AskSecretStatus` → copy-only | kept, untouched |
| crash between the restore and the final question | the next start begins again from the keychain and the engine state (no journal to read) | kept |
| unsolicited `telegram_status{…}` (awaiting restore or awaiting presence, `connected` or not) | nothing at all: no phase moves, it never deletes and it never journals | kept / unchanged |
| a status that is not `connected` read after the restore was sent | not an answer: the gate stays ARMED and the frame is `Event::TelegramState`; a following `connected`, `telegram_session` or closed-code `error` still answers | kept |
| restore refused with `bad_request` | `Surface(unavailable)` | kept |
| restore refused, retryable (`paused`, `rate_limited`, `telegram_flood_wait`, `telegram_unavailable`, `unavailable`) | `Surface(code)` + `RetryLater` (budget); on the unit that spends the LAST of it, `Surface(retry_budget_spent)` + `RetryLater` (a persistence, not a promise) | kept |
| restore refused, not retryable (`telegram_session_invalid`, `telegram_credentials_invalid`, `store_not_private`, `failed`, `telegram_already_connected`) | `Surface(code)` + `RecordRefused(code)` | kept |
| restore refused with an `error` whose code is outside the closed set, or with `session_conflict`/`session_lost` | `Surface(unavailable)` + `RetryLater` (budget): retryable, NEVER recorded | kept |
| engine connected with a session it did not persist (presence `absent`) | `Surface(telegram_already_connected)` | kept (the only durable copy) |
| recorded refusal | `Refused(code)` before anything is read or sent | kept |
| status ask answers `rate_limited` / `unavailable` / `store_not_private` / `failed` / an unknown frame | `Unknown` → `RetryLater` (budget), never `Absent` | kept |
| a compatible engine ships R28 (`stored.fp` present, matching or not) | `AskSecretStatus` → `Nothing`: the proof is not claimed by this host yet | kept |

### The seam S2b (the host) must implement

Nothing of this is wired yet; this is what the host executor owes the machine, in order:

1. **Before the run.** Read one JSON file per island — proposed
   `<island>/telegram-migration.json`, 0600, written atomically (temp file in the same directory, `fsync`, `rename`,
   `fsync` the directory) and only by the host: `{"version":1,"migrated":false,"retryBudget":3,"refused":null}`. FOUR
   keys and no ownership: `migrated` is READ only (the retirement marker; never written `true` here), `retryBudget` is
   the counter of the next attempt and `refused` the last non-retryable refusal. Fill `Context` from it plus the
   keychain read and the engine state — with `restore_acknowledged: false` ALWAYS, because the host keeps no journal.
   If `refused` is set, do not start the migration at all (a later slice decides how the person clears it). Parsing is
   strict: an object with every key exactly once (no array, no duplicate, no missing `refused`, no unknown key — not
   even the older `restoreAcknowledged`/`restoreFingerprint`/`restoreEntries`), version 1, the budget range, a
   non-retryable engine code in `refused`. A stale file after a failed directory `fsync` is harmless here: it can only
   hold a budget one decrement behind or a refusal the run already surfaced. Older shapes are REFUSED, not migrated:
   they can only be files this unmerged branch wrote itself — the writer first exists in `cea4bb5` on
   `feat/k3-09-migracion` (through `2d4576b`), never merged into `release/0.2` and never pushed, `git grep` finds no
   production caller of `run_once`/`FileState` outside the module, its tests and the docs, and every merged slice
   (S1/S2a/S2b-1) is pure machine code that writes no file (REG-001).
   This executor and `FileState` are UNIX-ONLY for now: the directory `fsync` opens a directory, Windows cannot, and
   the Windows durability story is M6d — do not wire this there until then.
   **Who owns the retry counter: the HOST, not the machine.** `Context::retry_budget` is the number of attempts the
   run still has, and the host stores `Migration::retries_left()` after every attempt that answered `RetryLater`
   (success, a refusal, an `unknown` presence: all spend the same counter). A refusal or an unreachable engine makes
   the retry a NEW run with a new `plan`; an `unknown` presence keeps the question in the same run so a late answer
   still counts. The machine caps anything above `RETRY_BUDGET` (3) and never raises what the context carries, so a
   host that forgets to decrement cannot loop for ever inside one attempt, but a host that always hands back 3 defeats
   the budget: the number it stores is the whole rule. A `RetryLater` is a retry by the NEXT start of the app: the
   `Once` guard lives for the process' life (S2b-2b owns an explicit new guard), so the promise is only made while a
   next start will ask: the LAST unit surfaces `retry_budget_spent`, and a zero-budget `RetryLater` never reads as `retry`.
2. **Arm the answer gate with the send.** `RestoreAnswerGate`: `arm()` right after the `restore_line(...)` was written,
   then `offer(&burst)` with the frames of every read burst (a single frame is a burst of one). Only the index it
   answers may become `Event::RestoreAnswered(restore_outcome(Some(&burst[index])))`; every other `telegram_status` is
   `Event::TelegramState`, and a status in a state other than `connected` is ALWAYS an observation — the gate never
   names one, so it must not be offered as an answer either. Nothing the gate did not name may be fed as the answer,
   and a lost answer is `None` → `Event::RestoreAnswered(restore_outcome(None))` (`unavailable`, retryable).
3. **MANDATORY — a deletion needs a SECOND, fresh confirmation.** A gate-named `connected` (or a rotated session)
   proves only that the engine answered our restore; it is NOT permission to delete anything. After
   `Event::JournalWritten(true)` the machine asks `secret_status` again and a deletion needs a fresh `Present` for
   `{telegram,session}` in THIS run. The host must NOT shortcut that question — never issue `DeleteKeychainEntries` on
   the strength of the restore answer, the journal or anything else the machine did not ask for — and must NOT reuse a
   cached presence: not the `present:false` read before the restore, not an answer from an earlier attempt, not one
   carried across a reconnect or an app start. The engine-side answer to that fresh ask is the second, independent
   gate on the only durable copy of our session. The late-broadcast ambiguity the answer gate cannot resolve (a
   broadcast `connected` landing in a DIFFERENT read than the real answer, taken as the answer) is accepted ONLY
   because of the third fact: **a gate-named frame is NOT a proof of ownership.** A wrongly taken `connected` buys a
   journal write and a fresh presence question and nothing else. The proof would be `StatusAnswer::Present { proved }`,
   computed ONLY from the fresh presence answer and never from the restore reply, never cached, never a broadcast; the
   copy-only host does not compute one at all (`proved:false`, always), so a hard-coded `proved:true` would re-open
   R1-001 exactly as the old false sentence in this section did. The journal stays unclearable by the island
   (DEUDA-0.3): only a person clears it, and the host must never do it on its own.
4. **On every action.** Execute it, feed back ONE event:
   - `AskSecretStatus` → send `SecretId::telegram_session().status_line()` (one request in flight per connection) and
     feed `Event::SecretStatus(secret_status_answer(&id, reply))`. A timeout is `None` → `Unknown`.
   - `SendRestore(triple)` → `restore_line(...)`, arm the gate, and feed `Event::RestoreAnswered` only for the frame
     the gate named.
   - `StoreRotatedSession(value)` → the ENGINE already persisted it: write nothing to the keychain and feed
     `Event::RotatedSessionStored(true)` (the reply was a well-formed `telegram_session`).
   - `RecordRestoreAcknowledged` → feed `Event::JournalWritten(true)` and write NOTHING: this slice keeps no ownership
     journal (it returns with the retirement slice), and the next action is the presence question. `false` would end the
     run with `Surface(failed)` without ever asking it.
   - `DeleteKeychainEntries` → with `proved:false` it never arrives. If it ever does: delete nothing, feed
     `Event::KeychainDeleted(DeleteReport::all(false))` and the machine ends the run with `failed`.
   - `WriteMarker` → same: never arrives; answered `Event::MarkerWritten(false)` ⇒ `failed`, no marker.
   - `RecordRefused(code)` → `refused:"<code>"`, same atomic write.
   - `Surface(code)` / `Nothing` / `RetryLater` → show the closed code (its Spanish sentence is another slice), persist
     `retries_left()` when one arrives, and honour the retry with a backoff; never loop without the machine asking
     again.
5. **It must not**: feed an unsolicited `telegram_status` as `RestoreAnswered` (that is what the gate is for) or feed
   a status whose state is not `connected` at all (it never answers), ask the presence before
   `JournalWritten(true)`, mutate a keychain entry in this slice (write, replace or delete: the port has no such
   method), claim a proof it did not build, keep writing the session to the keychain at login or restoring it at
   startup (that is the second owner a later unit retires), or run the migration twice in one process.

### S2b-2a: the host executor (this slice)

`src/telegrammigration_host.rs` is the library half of the seam above and NOTHING calls it yet: it is not wired into
`main.rs`, `settingshost.rs` or `agentconn.rs` (that is S2b-2b). It drives the machine against three injected ports and
there is no global state:

- `Keychain` for the keychain, **READ-ONLY by type**: one `read(key)` and nothing else, so no run of this slice can
  write, replace or delete a credential. The triple is validated into a `Triple` (a missing or off-contract set is
  `Partial`/`Absent`);
- `Engine` — `ask(line)` returns the frames of the read that answers it, or `None` on a timeout; `broadcasts()` returns
  the frames read while nothing was asked, which may only ever become `Event::TelegramState`;
- `Journal` — `FileState` is the real one: `<island>/telegram-migration.json`, 0600, temp + `sync_all` + `rename` +
  directory `sync_all`, refused for a symlink/non-regular/group-or-world-accessible file, ≤ 4 KiB, and STRICTLY parsed
  (an array, a duplicate key, a missing `refused`, an unknown key, another version, a bad type, an out-of-range
  `retryBudget`, or a `refused` that is not a non-retryable engine code are a failed read, never «migrated»). A failed
  read stops the run with `Surface(failed)` before anything is sent, and the unreadable file is never overwritten. It
  holds only the budget and a refusal: the ownership journal is not written in this slice.

`run_once(&mut Ports, RunInput { engine, telegram }) -> Outcome` = plan, execute every `Action`, feed back the event per
action, and keep the budget (`Migration::retries_left()`) across runs. `Outcome` is closed: `Nothing`, `CopyOnly`,
`RetryLater { retries_left, code }`, `Surface(code)`, `Refused(code)` (a recorded refusal: the run did not start) and
`AlreadyRan`. A `Once` guard makes a second run in one process a no-op before it touches a port. The run is COPY-ONLY
end to end: `secret_status` answers become `Present { proved: false }` always, the restore acknowledgement is answered
without persisting (no journal, `Context::restore_acknowledged: false`), a rotated session is acknowledged and not
written, and the two retirement actions are answered as not done (`failed`) if the machine ever asks. The
fingerprint helpers (`session_fingerprint`, `entry_digest`, `parse_stored_fingerprint` in `agentclient.rs`) are the
contract for the later R28 slice and **are not used by the executor yet**.

Wiring points for S2b-2b (U1 landed as the wire module below; the call itself is U2): `daemonhost`/`agentconn` know
whether a healthy engine owns the island and
whether it announced the secret lane (today: judged by a `bad_request` answer; `ready.features.secrets` when R23 lands),
so the island start (or the settings page when it opens the chat/settings connection) calls `run_once` once with
`EngineState`, the real `secrets::Keychain`, `FileState::new(island_root)`, a `Once` owned for the process' life, and an
`Engine` adapter that writes the line on the existing connection and forwards the frames of the read plus every
unsolicited `telegram_status` it receives — without ever feeding a broadcast as an answer.

### S2b-2b-U1: the wire module

`src/telegrammigration_wire.rs` is the pure seam between the settings view and the copy-only executor. Nothing calls it
yet (U2 does, and U2 is what gates `settingshost`'s start-up restore and its `telegram_session` sink). It has no
globals, no keychain and no socket:

- `engine_state(&view) -> Option<EngineState>`: the view's own closed `connection`; ONLY `"connected"` is
  `Reachable`. Anything else, an absent key or a non-string is `None` — the caller does not run and does not claim its
  guard, instead of inventing an engine that is down. `NotNegotiated` is never read from a view: it is judged by the
  engine's ANSWER (`bad_request`).
- `telegram_state(&view) -> Option<TelegramState>`: the view's `telegram.state`. `disconnected` and `connected` are what
  a run may start from; `awaiting_code` and `awaiting_password` are `None` (C2 item 9) because an interactive login IN
  FLIGHT owns the Telegram connection and the daemon's `restore()` starts by cancelling the pending login — the run then
  waits for a later view and claims nothing. An absent or off-contract state is `None` too (R1-002: the machine is GIVEN
  the Telegram state, never a guessed `disconnected`). The executor takes it as `RunInput { engine, telegram }` — there
  is no default for either half.
- `notice(&Outcome) -> Value`: exactly `{"state": "none"|"copied"|"retry"|"failed"|"refused", "code": <closed code or
  null>}`. `CopyOnly` copies, `RetryLater` retries (its code, if any) — unless its `retries_left` is 0, which reads as
  `refused` (the persistence of a spent budget, not a promise); `Refused` and a `Surface` code a retry cannot fix
  (`session_conflict`, `session_lost`, `telegram_session_invalid`, `telegram_credentials_invalid`, `store_not_private`,
  `telegram_already_connected`) read as `refused`, everything else as `failed`. No free text, no value, no path.
- `ConnEngine` implements `Engine` over an injected `send(line) -> bool`, an `mpsc::Receiver<Vec<Value>>` of bursts and a
  timeout. The wire has no request id, so `ask` accepts only the two requests the executor sends (an unknown one is
  never written), drains what already arrived as a BROADCAST, sends, and returns the first burst carrying a frame that
  request can be answered with — for `secret_status` a `secret_status` about the secret the line asked for or an
  `error{bad_request}` (the peer without the secret lane), for `telegram_session_restore` a `telegram_session`, a
  `telegram_status{connected}` or an `error` carrying a code THAT REQUEST can be refused with (`store_not_private`,
  `rate_limited`, `paused`, the `telegram_*` family; C5: the generic `failed`/`bad_request`/`unavailable` any other
  request of this connection can produce are broadcasts, so an unrelated refusal is never taken for ours) —
  whole and in order; a burst without one is a broadcast and the whole wait is ONE deadline. A send failure or a timeout
  is `None`, never an empty answer. The deadline bounds the wait, never the reading: a reply already queued is read even
  when no time is left. Three hardenings: a presence answer must be about the secret the line asked for (another
  secret's `secret_status` is a broadcast); a `telegram_session` that is not the answer is dropped at buffering time and
  only COUNTED (`dropped_sessions`), never returned or printed; and one ask reads at most 64 queued bursts between
  deadline checks, its buffer keeping the newest 256 frames.

**Accepted limit** (R3-001/R4-001/C5), which **R29 closed on connections whose engine echoes ids** (see «R29 `reqId`
contract» below): while the wire carried no request id, another client's `telegram_status{connected}` was
indistinguishable from a restore reply here, and a late reply to a timed-out ask could match the next ask by shape. C5
narrowed the `error` case (only the codes that request can be refused with answer it). It was safe only because the run is
copy-only — no keychain entry is written or deleted, `migrated` is never written, only a retry budget or a refusal is
persisted. The shape correlation still governs an engine older than 0.2.3, and there the retirement slice must not be
built on this adapter.

**The price of that choice, paid openly (R4-001, V2):** narrowing by code means a GENUINE refusal that arrives as a
`failed`/`bad_request`/`unavailable` is not taken as the answer either, so the run waits its ask timeout (3 s) and
reports the retryable `unavailable` instead of a definite refusal. That is bounded, and the bound STOPS: each start
spends ONE unit of the persisted `retry_budget` (3 → 2 → 1 → 0), one start sends at most one presence ask and one
restore, the budget never goes below zero, and a start that finds **0 sends nothing at all** — zero asks, no restore,
`telegramMigration` = `{"state":"refused","code":"retry_budget_spent"}`, the state file byte-identical, no recorded
refusal, no keychain mutation. So the whole cost of a foreign generic refusal is at most `RETRY_BUDGET` budgeted starts
× 2 asks, and after that the migration stays silent until a person clears the state file (DEUDA-0.3). The sentence the
page shows for `retry_budget_spent` promises **no** retry, because the machine will not make one, and «se va a
reintentar la próxima vez» is said only by starts that still HAVE a next attempt (3 → 2 → 1). We pay that bounded cost
rather than accept an irreversible refusal produced by somebody else's frame — the opposite mistake the app cannot undo —
and R29 (an echoed `reqId`) is the real fix. Pinned by
`telegrammigration::tests::a_spent_budget_sends_nothing_on_every_combination` and
`telegrammigration_host::tests::a_foreign_generic_refusal_costs_one_budgeted_retry_per_start_and_is_never_recorded`.

#### R29 `reqId` contract (verbatim from the engine team; engine >= 0.2.3, abito-core `07fef13`)

FIELD: optional top-level `reqId`, string of 1-64 UTF-16 code units, each 0x20-0x7E (checked by a char-code loop, no
regex; LF/CR/NUL/TAB rejected, never trimmed; SPACES ALLOWED).
ACCEPTED ON these request verbs only: secret_put, secret_status, secret_delete, telegram_status, telegram_login_start,
telegram_login_code, telegram_login_password, telegram_logout, telegram_session_restore. Any OTHER verb (status,
send/steer with `requestId`, upload, agents_*, hooks_*, connectors_*, minikoda_*, settings_*…) treats it as an unknown
field: dropped, normal reply WITHOUT label, no error.
ECHO: the success reply of secret_status, telegram_status and telegram_session, and EVERY error of that request
(unavailable, rate_limited of the 30/min secrets limit, paused in login_*, failed, store_not_private, bad_request for
ANOTHER invalid field when the reqId is valid, and all closed telegram codes: telegram_not_awaiting_code,
telegram_code_invalid, telegram_flood_wait, telegram_login_other_connection…). LATE replies (login/restore finishing
after the request) carry the reqId captured at request time. Only to the asker.
NEVER LABELLED: every broadcast (telegram_status on a state change, agents, hooks incl. hooks.result [R32, engine
0.2.4], notices), other clients, phones. NOTE: the later result of telegram_login_start (code request) arrives as an
UNLABELLED broadcast; its direct reply is telegram_status{state:awaiting_code}.
rate_limited of the 240 frames/min per-client limit: UNLABELLED, the frame is NOT dispatched, nothing is stored, and
THE CONNECTION IS CLOSED afterwards (not in PROTOCOL.md): treat it as «not served: reconnect and retry later». Exact
keys: code, seq, type.
MISSING reqId: byte-identical to before R29. MALFORMED (empty, 65+, non-ASCII, control, number, null, object): the
WHOLE frame is rejected with bad_request WITHOUT echo, nothing executed, no label.
EXAMPLES: -> {"type":"secret_status","scope":"telegram","name":"session","reqId":"s-1"}  <- {"type":"secret_status","scope":"telegram","name":"session","present":true,"reqId":"s-1","seq":7} | <- {"type":"error","code":"unavailable","reqId":"s-1","seq":8} | invalid reqId <- {"type":"error","code":"bad_request","seq":9} | <- {"type":"telegram_status","state":"connected","stored":{"fp":"d…"},"reqId":"restore-1","seq":10}.
VERSION: NO capability flag, protocol island-agent/1 unchanged, `ready` does not change. Needs engine >= 0.2.3, or
PROBE: send a reqId on a read-only secret_status/telegram_status: an old engine drops it and answers unlabelled, never an
error.

##### What changed in `ConnEngine`

- **One generator.** `ConnEngine::req_id()` mints `koda-<per-process hex8>-<counter>` — at most 64 characters of
  `0x20`-`0x7E`, checked by the engine's own rule (`agentclient::req_id_ok`, a char-code loop), a process-wide counter so
  two connections never reuse one, and no value of any kind in it (no secret, no phone, no session). The host asks the
  adapter for it and hands it to the builder; the builders (`SecretId::status_line(Some(id))`, `restore_line(…, Some(id))`)
  put the field only on the closed verb list of `agentclient::REQ_ID_VERBS`, and a line with no id stays byte-identical to
  what the engine got before R29.
- **The probe, not a flag.** The engine announces no capability and `ready` does not change, so the connection keeps an
  `Echo` state: the FIRST presence ask of a connection doubles as the version detector. Its reply echoing our id ⇒
  `Confirmed`; the same reply UNLABELLED ⇒ `Absent` (an engine older than 0.2.3, where every ask then goes out with no id
  and the shape heuristics decide exactly as before — every pre-R29 test passes unchanged). While `Unknown`, an ask that
  carries an id is matched strictly, so a restore is never accepted by the heuristics while the probe is in flight.
  **Only a POSITIVE presence reply resolves the probe as `Absent`**: `secret_status`, that scope and name, with a
  `present` field, unlabelled. An unlabelled `error` of ANY code does not — see «R29 limits, honestly».
- **Strict means strict.** With `Confirmed`, a frame answers only if its top-level `reqId` is exactly the ask's: another
  client's `telegram_status{connected}` never answers (the R3-001/R4-001 case, pinned by
  `telegrammigration_host::tests::a_foreign_connected_broadcast_never_answers_a_labelled_restore`), a labelled frame with
  ANOTHER id (a late reply of an earlier ask) never answers, and a `telegram_session` that is not our answer is dropped
  and counted, never returned or forwarded (it carries a credential). The burst is partitioned by id: our frames are the
  answer, the rest of that read becomes observations, so a mixed burst cannot smuggle a foreign `connected` or a foreign
  session into the host's gate.
- **The two `rate_limited`s.** An UNLABELLED `rate_limited` (the 240 frames/min per-client limit, not dispatched, the
  connection closed afterwards) is never an answer in `Confirmed` mode: the ask resolves as «not served» — the retryable
  `unavailable`, nothing recorded, no credential touched. A LABELLED `rate_limited` (the 30/min secrets limit) IS that
  ask's refusal and is retryable too (`a_labelled_rate_limited_is_read_as_that_asks_own_refusal`).
- **A probe reply labelled with somebody else's id** is never an answer, and it turns the connection `Confirmed` (strict):
  an engine that labels frames HAS the contract, so falling back to shapes there would reintroduce R3-001 exactly where ids
  are known to exist. That is how «Absent-with-suspicion» is implemented — suspicion means strict, not heuristic.

##### R29 limits, honestly

- The shape correlation still governs `Absent` connections (nothing else is possible there) and **every ask outside this
  adapter**: the legacy start-up restore (`settingshost::telegram_restore_if_needed`) and its session sink, the settings
  lane's own frames, and the hooks lane (labelled only from R32/engine 0.2.4) are unchanged and add no id. They are left
  alone on purpose: the restore there goes through the daemon's own client, not this adapter, and redesigning it is not
  this unit.
- The probe makes the FIRST presence ask of each connection also the version detector. A connection that never asks
  presence never learns the answer, and every ask it sends is matched strictly — which fails safe (a lost answer, never a
  wrong one).
- **Only a positive presence reply proves an old engine** (R29 follow-up, verifier claim 7 / R3-001/R4-001). An unlabelled
  `error` was accepted as the probe's answer (`bad_request` matches the presence shape), which resolved the connection
  `Absent` on an engine that DOES echo ids and re-opened the shape heuristic for the rest of the process — a foreign
  `telegram_status{connected}` could then answer the restore. Now an unlabelled error is an OBSERVATION: it neither answers
  the presence ask nor resolves the probe, and the probe keeps waiting for its labelled reply. Pinned by
  `telegrammigration_wire::tests::an_unlabelled_error_never_resolves_the_probe_on_an_engine_that_echoes` and
  `telegrammigration_host::tests::an_unlabelled_error_before_the_probe_reply_never_loses_the_correlation`.
- **What an old engine that refuses the presence ask sees.** A peer whose presence ask is refused with an unlabelled
  `bad_request` (no secret lane) or `unavailable` is now read as «not served»: the ask waits its timeout and reports the
  retryable `unavailable` — it no longer reaches `NotNegotiated` from that `bad_request`. The connection stays `Unknown`
  (strict), nothing is recorded and no credential is touched; the next START builds a new connection, so the probe is simply
  repeated, and the retry budget bounds it (at most 3 starts, then `retry_budget_spent` and silence). There is no
  strictness trap: with an `Unknown` presence the machine never reaches a restore, so no ask is ever left waiting on a
  correlation that can never come.
- **Residual known limit, not fixed here:** an unlabelled POSITIVE `secret_status` for `telegram`/`session` produced by
  ANOTHER request of the same connection, arriving before our labelled reply, is indistinguishable from an old engine's
  answer and does resolve the probe `Absent`. Nothing in production builds such a frame today — `status_line` is called
  only by the migration, which always sends one id-carrying ask at a time.
- **UNVERIFIED against a real engine**: everything here is JSON fixtures on a channel. The contract is the engine team's
  and was not exercised against `abito-core` 0.2.3 from this tree; no real session, keychain, credentials or Telegram
  account was touched. Windows and macOS are `cargo check` only.

### S2b-2b-U2: wiring

The one-time move runs from the **command path**, inside `agent_action`'s blocking body: after `conn.command`, while the
agent slot is held (exactly one request in flight), never from the reader or the keeper thread. `run_telegram_migration`:

- is **unix only** (`migration_supported()` = `cfg!(unix)`): the state file is an atomic rename plus a directory
  `sync_all`, and Windows has neither, so there the run does not happen at all — nothing is claimed, nothing is
  published and the legacy bridge is untouched. macOS is unix and runs it (UNVERIFIED at runtime);
- runs only against an engine that announced a store: the tap records `ready.features.secrets` from the handshake
  (`true` and only `true`; an absent key, `false` or a non-boolean is «no store»), and without it the run does not
  execute, claims nothing and publishes nothing — `telegramMigration` stays `null` (R23). It is retried when a later
  handshake announces the key, so an old engine simply never runs the migration (C8);
- runs ONLY when the fresh view says both what the engine is (`engine_state`) and what Telegram is (`telegram_state`,
  which is `None` while a login is in flight). With a `None` gate nothing is sent, the `Once` is **not** claimed and
  nothing is published — the executor may never guess either half (R1-002);
- claims at most once per process (`Once`, kept in a `LazyLock`) and records the closed `notice` of that run in
  `telegramMigration` — `{state, code}`, `null` until then, never through `last_error`;
- writes its state file next to the island (copy-only: no keychain entry is written or deleted); a `RetryLater` is
  retried by the next start of the app, not inside this one (R3-002) — and only while the budget lasts: the last unit
  shows `retry_budget_spent`, and a start that begins with 0 does not ask at all (V2);
- takes `ConnEngine` over the one connection: `send` is a `UiCommand::Wire` write (`Ok` = accepted), frames come from
  `AgentConn::with_frame_tap` (called by the reader BEFORE the state fold, so it sees a `telegram_session` the sink also
  consumes), and the ask timeout is the explicit `MIGRATION_ASK_TIMEOUT` (3 s).

**The two legacy behaviours stand aside for different reasons.** The `session_sink` ignores a `telegram_session` ONLY
while a run is in flight — that one is the engine's answer to our own restore, and a `RunInFlight` guard clears the flag
on every exit path — so an explicit login after the run stores its session exactly as before (R1-001).
`telegram_restore_if_needed` stops restoring for the rest of the process once the executor took the session question
(`CopyOnly`, `Nothing`, a refusal or a conflict); `unavailable`, a `RetryLater` or a failed read leave it **exactly as
it is today**, so nobody whose engine does not speak the new frames loses their stored session.

**UNVERIFIED here:** no test drives an `AppHandle` with a live engine — the wiring is covered by the pure decisions
(gates, claim, bridge predicate, store) plus a source guard; it holds the agent slot for its duration, so another
settings action waits up to the ask timeout; `agentconn_win.rs` is `cargo check` only.

### S2b-2b-U3: what the person sees

`frontend/minikodas-settings.js` reads the closed `telegramMigration` field through `migrationNote()`: one sentence of ours
per `state`, and for `failed`/`refused` per closed `code` (all 15 closed codes are covered: the machine's 14 wire codes
plus the island's own `retry_budget_spent`). `none`, an unknown state, an
unknown code, a non-object, an extra or a missing key give **nothing** — never a raw code, never free text from the host.
`copied` says the session now lives in the engine **and that the old copy here was not touched**; a `retry` state always
says the next time Koda starts, whatever code it carries, and so do the four codes the run records as retryable
(`rate_limited`, `paused`, `telegram_flood_wait`, `telegram_unavailable`) — never «ahora»; `session_conflict`/`session_lost`
say nothing here changed, no button. `telegram_failed` has its own sentence with **no retry promised**, because the
machine records it as a permanent refusal (C7). The closed code list (`MIGRATION_CODES`) is separate from the sentence
table, so a notice that puts a state name in `code` (`{failed, "copied"}`) shows nothing.

Painted in the card's one live band through `bandNote()`, **always last**: a page note, the daemon's notice and its flood
wait all win, and it never replaces a red `telegram_session_invalid` line. No clear action and no file to delete are
offered: the old keychain copy is untouched here (DEUDA-0.3 owns the person-initiated clear). Covered by
`test-node/minikodas-settings-check.cjs` — every state and code, the off-contract shapes, the order, idempotence.

### Known behaviour (verified)

What an independent verifier confirmed on this tree, so nobody has to rediscover it:

- `session_conflict` is shown to everyone whose engine already holds a session, including a person whose own earlier
  copy put it there: with no ownership journal a `present` we cannot claim is a conflict.
- After an outcome that OWNS the restore (`CopyOnly`, `Nothing`, a refusal, a conflict) the legacy restore stays off for
  the rest of the process, so a later logout does not re-restore in that same session.
- An engine without `ready.features.secrets` is never asked anything: no run, no claim, no notice, legacy path as today;
  with the lane but no announcement, the same. Windows does not run the migration at all (unix only).
- The run holds the settings agent slot for its duration — up to ~9 s in the pathological case (three 3 s asks). No
  total-run budget exists; an operator decision is pending.
- **Not fixed here (C8):** an engine answering `bad_request` to a secret frame is recorded by the daemon CLIENT as
  `last_error`, so the page may show its generic «Faltó un dato…» note on a first read against an old daemon. That is a
  client-side notice, not a migration refusal; its owner decision is pending.

### Not verified here

No real keychain, no engine and no Telegram account was touched: every test uses made-up fixtures. Windows and macOS
are `cargo check` only (UNVERIFIED at runtime). The host wiring (when the migration runs), the login path that stops
writing the session to the keychain, the Ajustes copy and the Spanish sentences of `session_conflict` and
`session_lost` — including what the person should be offered when the engine holds a different Telegram session — are
later slices, and so is the retirement of the keychain copy (it needs R28 AND a serialization story for keychain
writers; until then the host only copies). **Accepted debt:** nothing clears the ownership journal, so a `session_lost`
is terminal for that island until a person deletes the migration file by hand; DEUDA-0.3 owns a person-initiated way to
clear it (and only that clears it — the island never re-restores over a journal on its own).

### M6a: no own daemon

**What stopped.** The one spawn is gone. `main.rs` no longer starts a host child at setup; `daemonhost.rs` has no
`start()`, no `Host`, no reap, no PDEATHSIG/process group and no host slot, `daemonhost_mac.rs` (the `--host-sentinel`
lifetime sentinel) is deleted, `daemonhost_win.rs` lost its `Host` (its Job Object helper and the Node/Pi lookup stay —
`agents_direct::run_bounded` still contains the engine's `agents-direct.cjs` with them), and `installed_daemon_cli` is
gone. `settingshost.rs` no longer reads a start failure (no `startup_failed`, no HU-046 install-then-start, no keeper
standing aside) and `phonehost.rs` no longer paints one. The engine command the Ajustes Motor row used to send
(`daemon_action`, closed payload `status`|`restart`) is deleted with its Tauri registration, and its 20 s `RESTART_WAIT`
went with it: Koda has no engine-state command left, only the tray's ONE bounded startup attempt.

**The three decisions (human/coordinator).** (1) Without a running engine Koda shows «Sin motor» + «Reintentar» and
nothing else — there is no fallback daemon. (2) The manual restart of the engine is not Koda's business: the Ajustes
Motor row keeps the last-known state and the one action that exists, «Reintentar» (the closed `refresh`); restarting the
service belongs to the service. (3) The vendored daemon stays installed and idle: `apps/desktop-daemon/**` and every
packaging receipt are untouched (M6a changes no file in `packaging/**`), so rollback is a revert.

**The restart is gone end to end (M6a-2, native review lineage review-a2ceee41f20023a8).** The retained `restart` was a
lie the refuter corroborated: it only reconnected, so «Reiniciar» could answer «Motor conectado.» without restarting
anything. `settingshost::{daemon_action, parse_daemon_action, engine_answer}` are deleted, `main.rs` no longer registers
the command, `settingswindow.rs` pins 16 reachable commands and `frontend/settings-app.js` dropped it from its closed
allow-list. `settings-view.js` lost `daemonRestartView`/`daemonRestartOutcome` (the action contract disconnected from its
renderer, review R2-001) and keeps only the row's three words (`motorRowView`). The vendored hub lost the «Reiniciar»
button too: its one control (`#engine-status`, shown on a failure) is «Reintentar» through the closed
`agent_action {action:"refresh"}`. `hub/accounts.ts` was edited and the `.js` REGENERATED with the pinned esbuild 0.28.2
(`scripts/build-coucou.cjs --hub-only`), never by hand; both vendored files were already allow-listed by K2-05/T7, so
`settings-vendor-r1.cjs` stays green (its reason string still says K2-05 — that file is outside this unit's surface).
`no_restart_action_tests` (Rust) and the updated `settings-{view,accounts,hub,designs}-check.cjs` fail if the command, the
word «Reiniciar el motor» or a long engine-state wait comes back; the ONE bounded read left is
`trayhost::CONNECT_WAIT` (6 s), asserted as a constant so R1-002 cannot return.

**Honest regressions.** No engine ⇒ no chat, no accounts, no providers: Koda is a front and says so. `daemon_env()` has
no recipient any more: the engine learns the capture endpoint from `<isla>/window-mcp.json` instead (M6a-3 below). HU-046's
«install then start without restarting the app» no longer exists. Nobody restarts the engine from Koda.

**Left as documented dead copy (follow-up M6a-3).** With nothing spawning, no code path can produce the install-failure
states any more: `settings-view::connectionView`'s `node_missing`/`pi_missing`/`bundled_runtime_invalid` branches and the
`overview-view` rows built from them are unreachable, and so is the `overview` «Abrir Chat» pairing. They are still pinned
by `test-node/overview-view-check.cjs` and `bundled-runtime-invalid-check.cjs`; collapsing them would rewrite five more
files for no behaviour change, so they stay as the copy for a broken installation, not as a reachable state.
`test-node/settings-designs-accounts-check.cjs` also asserted a sentence no source has produced since `69e6ca1` (a
pre-existing red in the designs suite — that file alone is a no-op, so nobody saw it); it now asserts the real `no_daemon`
copy.

**UNVERIFIED.** Windows and macOS: `cargo check --lib --tests` only (the deleted Windows/macOS arms are exactly the
untested part; the Job Object helper is unchanged and keeps its Windows tests). No real engine, island, keychain or
release installer was touched: `apps/desktop-daemon/src/cli.cjs` still runs only from the integration tests
(`agent_daemon`, `chat_daemon`) as a fixture.

### M6a-3: the engine is told where window capture listens

**What this closes.** M6a removed the child, and with it the environment pair (`KODA_WINDOW_MCP_URL`/`_TOKEN`) the daemon
used to inherit, so window capture reached nobody. The engine now reads one file ONCE at ITS start:
`<isla>/window-mcp.json` — exactly `{"url","token"}` and nothing else, mode **0600**, our uid, a single hard link, never a
symlink, ≤ 4096 bytes, POSIX only (on Windows nothing is written and the closed code is `unsupported`). `url` is the
literal loopback URL the server advertises (`http://127.0.0.1:<port>/mcp`, no userinfo); `token` is 8-512 chars of
`[A-Za-z0-9._~+/=-]`. If an operator sets the complete env pair, the engine prefers it — that precedence is the engine's.

**A NEW token at every Koda start (R1-001, security first).** Re-binding the persisted port proved nothing about who owned
it: while Koda was stopped, a still-running engine could spend its cached bearer on any local listener that took the port,
and if the port was free again at Koda's restart that listener passed the server's bearer check. So no token is ever reused
— `windowcapture::host::token_for` is gone: every start mints one (64 hex, `ring` CSPRNG) and rewrites the file when
capture is on, so no bearer outlives a listener. `server::bind` still prefers the persisted port while it is free — a
convenience for the URL only, never the credential. **Honest limit (R2-001/R1-002):** rotation does not authenticate the
listener to the engine and reusing the port does not keep a running engine working — an engine that read the previous
bearer cannot authenticate against the new listener even on the same port, and while Koda is stopped a still-running engine
holding a cached endpoint can send that dead bearer to any unrelated local process that took the freed port.
**The honest limit:** the engine reads the file once, so after EVERY Koda restart (and after switch-on, which publishes
THAT run's live token) its service has to be restarted before it uses window capture again. Koda says that in this README,
in the reply to the capture switch (a closed `published`/`unchanged`/`disabled`/`refused:<code>`, so «saved» is never sold
as «published») and on screen next to the switch in the vendored chat page (`frontend/vendor/coucou/hub/chat.ts`,
regenerated with `scripts/build-coucou.cjs --hub-only`), where the note is CONDITIONAL on that same closed status:
`published`/`unchanged` say the file is there and that the engine's service has to be restarted to use it, `refused:<code>`
says the code and that capture will not arrive until it is fixed, `disabled` says nothing about the engine, and with no
status in the snapshot (Settings just opened) the note is one neutral sentence that promises no delivery — never a restart
button (retired in M6a/M6a-2).

**Published at start AND when capture is turned on.** With capture off at launch nothing is written; turning it on later
publishes through `host::publish_now` from the settings change path (`settingshost::prefs_action`), same writer and bound
endpoint, idempotent — hooked, never polled. `host::start` returns a closed, token-free outcome, so `Refused(code)` (the
listener alone; `None` = nothing bound) is never success and only the code reaches the log, never the token. **Every**
publication — the *identical endpoint* included — goes THROUGH the writer (`endpoint_file::save`), which alone decides
`written` vs `unchanged`: matching bytes still retry the directory sync, so a rename that landed while the directory could not
be synced is `refused:write` on the second publish of the very same bytes too, never `unchanged` (the host keeps no copy of
that check to short-circuit it).

**A refusal at Koda's start is only logged (by the code in `main`).** Settings shows the result of the action it performs:
switching capture on replies with the closed status of that publication (`windowCaptureFile`), and nothing else claims one.

**Fail closed.** A destination that is a symlink, not a regular file, not ours, or not exactly 0600 — the special bits
included, `mode & 0o7777`, the same comparison the `fstat` check makes, so a setuid/setgid/sticky file is never called ours —
is never replaced: the
writer refuses with a closed code (`symlink`, `not_ours`, `mode`, `foreign`, `shape`, `too_big`, `no_root`, `write`,
`unsupported`) and writes nothing. The write is atomic (temp `.window-mcp.json.<pid>.<n>.tmp`, a fresh name per publication,
created `create_new` with `O_NOFOLLOW` and then given the **exact 0600 on the open fd** — `fchmod` through the handle, never
the path — and re-checked by `fstat` (ours, regular, one link, mode exactly 0600) BEFORE the rename: the umask FILTERS the
mode `create_new` is handed, so `umask 0277` would otherwise ship a file born 0400 that the engine's reader must reject while
we reported `published`; write, `sync_all`, rename, directory `sync_all`). A temp name that already exists is a dead
process's and is never unlinked (a fresh nonce, closed refusal after N collisions); idempotent (identical bytes leave the file
and its mtime untouched, and retry the directory sync, so an unsynced `unchanged` is never called durable); a file with a
duplicate member is foreign (the shape is decoded into a struct, never a map, so two `token` members are refused, not
collapsed), and nothing publishes it unless the person turned capture on. The token never reaches a log, a
`Debug`, an error text or a notice: `Endpoint`'s `Debug` redacts it and a canary test pins that.

**Tests.** `windowcapture::endpoint_file::tests` pins the contract (mode, exact keys and size, the validators, symlink and
looser-mode refusals, idempotence/mtime, atomicity under an unwritable directory, the canary, the POSIX gate);
`windowcapture::host::tests` pins the policy (off ⇒ no file, on ⇒ write then `unchanged`, no_root, a planted symlink, the
NEW token at every simulated start (old bearer refused, port kept), the closed status, `publish_now` at the switch).

**UNVERIFIED.** No real engine was run: the R26 reader is exercised only by these validators and by the unit's own
contract, Windows and macOS are `cargo check` only, and the on-screen sentence is pinned by the vendored check, never on a
real desktop.

### M6b-2: asking the engine to install or remove the agent-notice hooks

**What this adds (M6b-2a, Rust host only).** Koda can now ask the engine, through the SAME island socket it already uses
for agents (`AgentConn`), to install or remove the agent-notice hooks of a client, and folds the answer into closed,
token-free UI payloads. Installing and removing is the engine's work, not Koda's: no installer logic lives here and no
second owner of those files exists.

**The asks (island-agent/1, exactly three fields, nothing else).**

```
{"type":"hooks_install","clientId":"<id>","plan_hash":"<64 lowercase hex>"}
{"type":"hooks_remove","clientId":"<id>","plan_hash":"<64 lowercase hex>"}
```

`agentclient::parse_ui_command` accepts them only as the closed UI commands `hooks_install` / `hooks_remove`
(`{type, clientId, plan_hash}` with those exact keys). Anything else is refused exactly like every other closed command
here: another client, `pi`, an upper-case / short / long / non-hex hash, a missing hash, or one extra key. The reply is
the engine's broadcast `hooks{clients[], result{clientId, action, ok[, code]}}` frame; a request-level `error{code}` uses
the existing closed set (`bad_request`, `unavailable`, `failed`, `busy`, `paused`). `hooks.result.code` is folded through
the closed set `bad_request`, `plan_changed`, `foreign_file`, `unsafe_target`, `unexpected_content`, `unsupported_platform`,
`write_failed`, `busy`, `unavailable`, `failed` — a code outside it reads as plain `failed`, never as raw engine text.

**The id sets are three different sets, on purpose.** The hooks catalogue has eight clients (`claude-code`, `codex`,
`statusline`, `copilot-cli`, `opencode`, `gemini-cli`, `amp`, `cursor`). Koda may send `hooks_install`/`hooks_remove` for
exactly **five** (`gemini-cli`, `amp`, `cursor`, `copilot-cli`, `opencode`: `HOOK_ACTION_IDS`). The **six** `agent_connect`
ids (`AGENT_IDS`) are untouched: `claude-code`, `codex` and `statusline` keep using that route, and `gemini-cli`, `amp`
and `cursor` are reachable ONLY through `hooks_*`. **`pi` is not in `hooks_install` at all.** And the engine's bug is
respected rather than worked around: `copilot-cli`, `opencode` and `pi` must NOT go through `agent_connect`
(`install_failed` until Jesscore fixes it), which is why they are on the `hooks_*` lane.

**Never automatic.** Nothing in Koda sends `hooks_install` on its own: no startup, no scan, no reconnect and no retry
sends it, and no code path here would. The frame is meant to exist only because a human clicked a preview, and it carries
the `plan_hash` of the plan that human saw (the engine recomputes the plan and refuses a different one) — see the
documented limit below for what that hash does and does not prove.

**The folded outcome.** `ClientState::hooks_action` is the verdict of the ONE ask, rebuilt field by field:
`{clientId, action, ok, code, n, plan}` — `null` until the engine answers, `code` `null` when `ok` is true, and `n` a
counter that increments with every verdict so the host acts on each one exactly once. `plan_changed` is its OWN outcome
(nothing was written) and carries the NEW plan through the same sanitising the preview uses: `plan_hash` only when it is
64 lowercase hex, `summary` only when it is one bounded plain-text line, plus `reviewable`, `trust_review` and `backup`.
The verdict's `plan` never carries the engine's `diff`; the preview rows do, for non-harness clients only (below). Failure
to reach the engine stays the existing «sin motor» path, unchanged.

**Hooks preview fold (M6b-2b(i)).** The preview rows of the FIVE `hooks_*` clients (`gemini-cli`, `amp`, `cursor`,
`copilot-cli`, `opencode`) also carry `summary`, `plan_hash`, `reviewable` and `trust_review`: the plan the human is
about to approve, because the Settings click must send back the very hash they saw, and a plan hash is not a secret. A
row whose plan passed that validation — and only then, and never a `harness` one — also carries the engine's `diff`, as
bounded plain lines (≤40 lines of ≤400 chars, no control characters, empty lines allowed) that may name the hook file,
so the change can be reviewed. The plan goes through the same sanitiser as the agents rows and `plan_changed`, so a hash
that is not 64 lowercase hex or a summary that is not one plain bounded line leaves the row byte-identical to before
(no hash, no summary, no diff, no button). Every other row
(`claude-code`, `codex`, `statusline`, unknown ids) is unchanged and the engine's unknown fields are still dropped.

**Settings UI (M6b-2b(ii)).** Each of the five hook rows now shows the plan the engine sent: the summary in Koda's own
words, the `plan_hash` shortened to 12 hex with the full hash in the `title`/aria attribute, the backup as «Con respaldo»
/ «Sin respaldo», whether the whole change is on screen (`reviewable`), a «revisá la confianza» note when
`trust_review` asks for it, and — for an `artifact` client only, and only with a valid plan — the engine's `diff` as ONE
block of plain text (`textContent`, blank lines preserved). The two `harness` clients (`copilot-cli`, `opencode`) say
«resumen + copia» and NEVER show a diff, and each of them also carries its own static note naming the old 0.2 file
(`~/.copilot/hooks/koda-island.json`, `~/.config/opencode/plugins/koda-island.js`) the human removes by hand: Koda
deletes nothing, and neither note ever appears on another row. A row whose plan did not pass the fold keeps its state and
says «Sin vista previa del cambio: el motor no la envió», with NO button.

**One explicit click, and only ITS answer.** The row's ONE button («Instalar» when the row is `not_connected` or
`outdated`, «Quitar» when it is `connected`) asks `{action:'hooks_install'|'hooks_remove', clientId, plan_hash}` through
`agent_action` — which is the exact three-field island frame — with the FULL hash the row shows. Nothing else sends it:
the page holds exactly ONE ask site, inside the click handler, and no render, focus, connect, refresh, timer or retry
reaches it. While the ask is in flight that client's `pending` keeps the verdict counter `n` seen at the click and its
button is disabled, so a double click is ONE frame. A verdict is shown only while a pending ask exists for that client,
only when its `clientId` and `action` match and only when its `n` is greater than the one kept: a verdict with no pending
ask (a broadcast caused by somebody else in the same uid, R1-002) shows nothing at all. Every closed code has its own
Spanish sentence and any unknown code reads as `failed`; `plan_changed` says nothing was written and re-shows the NEW plan
from `plan`, which never inherits the previous plan's `diff` (a replacement that brings none is cleared). Only a plan with
NO diff at all loses the button: a non-harness row whose CURRENT plan — the preview's or the `plan_changed` replacement —
carries no diff line (an empty array counts as none, a diff of blank lines does not) says «Este plan no trae diff: el
cambio no se puede revisar aquí» and offers NEITHER an install NOR a remove button, while a `harness` row keeps its
button and «resumen + copia» (it never had a diff to show). A large change is not that
case: with a valid hash, `reviewable:false` and its diff on screen the row says «Es un cambio grande: revisalo en el
archivo» and STILL offers «Instalar», exactly as it did before (CV-001).

**No retry after a silence.** After 20 s without an answer that client is left UNCONFIRMED: the row says «Sin confirmar:
mira el estado actual de la fila.» and its button is DISABLED, so there is no retry click — and the click handler refuses
one as well. The mark is module memory, and only two things clear it: the ARRIVAL of ANY `hooks_action` verdict for that
client, whatever it says (its content is NEVER rendered as an outcome: with no request id on the wire it cannot be told
from somebody else's ask), or a page/app reload. Closing the panel does NOT clear it either: a click still in flight when
the panel closes ends its pending ask and leaves that client «Sin confirmar» too, because a later click could be answered
by the first one's late verdict (same client, action and counter). A verdict for another client clears nothing, and a
`hooks` preview clears nothing
either: the real state comes from the next preview, which still supersedes a remembered replacement plan — so a retry
after a FAILED verdict sends the NEW hash and a silence never falls back to the OLD one (R3-002). The hook rows are
reached from the `hooks` frame; a client the engine's `agents` frame names keeps that frame's row (and its
`agent_connect`) untouched.

Exact request/verdict correlation waits for the engine's request id (Jesscore R32, engine 0.2.4); until then, after a
silence Koda refuses to guess.

**Koda does NOT delete any old hook file.** This unit asks the engine and folds its answer; it never touches the disk.
Retiring a file is nobody's job here: there is no helper, no module and no code path in the host that opens, renames or
unlinks a hook artifact, and a source pin fails the moment one comes back.

**The two old files the engine does not recognise.** For `copilot-cli` and `opencode` the engine installs its own
`abito-island*` files, and it neither removes nor adopts the two files Koda 0.2 wrote itself:
`~/.copilot/hooks/koda-island.json` and `~/.config/opencode/plugins/koda-island.js`. Until Jesscore's installer retires
them on the engine's side (requested, not in this unit), each of those files keeps producing its own notices, so the
human sees duplicates next to the engine's. The Settings screen (**M6b-2b**, NOT this unit) will tell the human exactly
that, with both paths, and ask them to remove those two files by hand: the removal is the human's, outside the app, and
Koda touches nothing.

**Documented limit: the `plan_hash` proves the plan is current, not that a human consented.** The UI command bridge
accepts a `hooks_install` / `hooks_remove` carrying a supported client and a 64-hex `plan_hash` from ANY caller of the
bridge in the same process and uid. The closed grammar and the hash are enforced there; the click is not. The engine
recomputes the plan and refuses a different `plan_hash`, so an accepted ask always acts on the plan that hash names — but
nothing at this layer can tell a click from anything else able to reach the bridge. The click is enforced only by the
Settings UI that sends it (**M6b-2b**). This is an accepted limit (R1-002), not a pending fix in this unit.

**Tests.** `agentclient_tests` pins the grammar (every accepted client and action, the whole reject table), the exact
three-field frame, the fold of `ok`, of EVERY closed code, of an unknown code and of an `error` frame, the `plan_changed`
plan, and a no-token/no-path canary. One source pin (`the_host_never_deletes_a_hook_file`) walks the top-level sources
of `apps/desktop-tauri/src` (never the `*_tests.rs` modules) with their comments stripped and fails if one names
`koda-island.json`, `koda-island.js` or a `.koda-retire*` name, or if a retirement module is declared again: the host
cannot start deleting hook files without failing that pin. For the UI, `test-node/settings-view-check.cjs` holds the pure
row and verdict model (the plan shown, the harness rule, the old-file notes, the exact ask, every closed code, the stale
counter and the NEW plan of `plan_changed`, and that a large change with its diff is still one click) and
`test-node/settings-hooks-check.cjs` drives the SHIPPED renderer over a fake DOM (what a row shows, one frame per click,
zero commands on render, a verdict ignored while nothing is pending, the 20 s silence that disables the button and the
mark that only a verdict for that client or a reload clears, and a `<script>`/token canary in the diff rendered as text).

**Honest limits.** UNVERIFIED against a real engine: every reply, code and plan here is a fixture; no real island socket
answered these asks in this unit, and no real engine was run at all. UNVERIFIED in a real window: the hook rows, their
in-flight rule and the 20 s silence are exercised over a fake DOM with fake state JSON, not against the running app on a
screen. Windows and macOS are `cargo check` only.

**Honest limits.** UNVERIFIED against a real engine: every reply, code and plan here is a fixture; no real island socket
answered these asks in this unit, and no real engine was run at all. Windows and macOS are `cargo check` only. The
Settings button that would let a human click install or remove is **M6b-2b, NOT this unit**: until it lands, nothing in
the UI sends these asks.

## K3-11 — an island the ask notice opened folds itself back

- **When:** only a **confirmed** answer to the LAST question or permission of the whole app folds an island the ask NOTICE opened,
  3000 ms after «Recibida»: an expiry, a cancel or an agent-closed question never does (the inactivity fold covers those). Never an
  island the human had open, nor one touched other than on the card's own answer controls (pointerdown/click/typing/any key/submit;
  a wheel or a press on the card's background is not), nor with «Nunca» (`auto_close_seconds = 0`).
- **The pointer over the island holds NOTHING here.** Hover is the *inactivity* controller's fact, and this fold never reads it: an
  island the ask notice opened folds its 3000 ms after «Recibida» with the pointer parked on it or moving over it, and the fold
  leaves the inactivity countdown exactly as it was (15 s arming, 30 s idle, the hover-open grace and the 1 s hover re-read are
  untouched; `capsule.dataset.autoClose` keeps saying `puntero-dentro` while the ask fold happens). Moving the mouse —
  `pointermove`/`pointerenter`/`pointerleave` — is never engagement either: it neither cancels the fold nor makes it early.
- **What counts as the answer gesture (mouse).** The gesture is one of those five events on a card answer control **or on anything
  drawn inside it**, because a real mouse click lands on the `<span>` a row or approval button draws inside itself
  (`frontend/notify.js` `rowNode` / `renderApproval`) and never on the `<button>`. Before this correction the rule demanded the
  target itself be the control, so every real mouse answer was read as engagement, `openedByAsk` was dropped by the first one and
  the settled fact 3 s later had nothing to arm: that is the live failure this unit reproduces. A control outside `#question` and a
  press on the card's background or text remain engagement, as written.
- **The confirmed answer is an event of its own (H6).** The host publishes «head cleared» and `notice = sent` inside ONE locked
  section (`src/transport.rs:137` `commit_delivery` + `:142`), and only publishes `notice = answered` AFTER the producer's
  `question_resolved` round trip (`src/transport.rs:1138-1140`). The merged pending boolean therefore stops moving on «Enviada», and
  the confirmation — the only fact that asks for a fold — used to be spent on that render and never republished: the only fact the
  island got for that answer was a CANCELLATION (`foldAfterMs = null`), so it armed no timer and never folded. `frontend/notify.js`
  (`publishPending`) now publishes the fold request on the OUTCOME edge, and — because an «answered» notice names NO answer
  (`src/transport_view.rs:12-16`: `notice` is a bare word) — it keys it on the one thing the snapshot does say: **nothing waits and
  nothing is in flight**. `deliveries` (`src/transport_view.rs:50`) is pushed by `human_with` (`src/transport.rs:139-144`) and
  removed one at a time by `Inbound::Resolved` (`:1135-1145`), so while an answer is still unconfirmed an EARLIER answer's
  «answered» is never authoritative: only the LAST confirmation publishes, exactly once (`confirmedPublished`), and re-renders of
  that outcome never republish it or restart the island's 3000 ms timer (`island.js` clears and re-arms on every fact, but there is
  now only one to re-arm). It asks for nothing on `sent`, expired, declined,
  cancelled or problem outcomes, a boot replay of an old notice is history (`sawLive`), and a publication
  with another question still pending is unchanged (`pending = true`, no fold), so the island's own gates and the host's
  `ask_pending` stay exactly where they were.
- **One merged fact:** `frontend/notify.js` publishes `abito:asks-pending` from BOTH lanes it draws (QP/1 question and
  `island-agent/1` asks); `frontend/island.js` owns the «the ask opened it» marker and the timer and folds through the same
  atomically guarded `autoClose` verb as every other fold — a refusal keeps the marker and re-arms from the CURRENT host facts (at
  once when nothing waits, else when the card/request clears; a stale completion never undoes a newer decision; three consecutive
  refusals of the same facts stop the retry until a new fact). **The host also owns cancellation:** every engagement, new fact and
  reveal calls `fold_engaged` (a lock-free `FOLD_GEN`), and the ask fold sends the generation it saw, so a fold whose timer already
  left the page is refused by Rust when the human resumed in between — the page cannot unsend a request. **Host safety net:** `auto_close_verdict` protects the island-agent lane
  too (`chathost::ask_pending`, fed from the `chat:state` projection the card reads) and the tray's «Espera tu sí» covers both.
- **Host mutual exclusion (R3-001):** ONE small lock, `FOLD_GATE`, makes the ask FACT update (`ASK_PENDING`) and the generation bump
  indivisible against the fold's check + collapse; the `chat:state` EMIT happens after the gate is released, so the fold can be
  refused a moment before the card is drawn (fail closed). It is the OUTERMOST lock (before transport → approval → core → phase,
  and in `chathost` only with none of those held — verified, no cycle). **It is not reentrant, and nothing is published under it:**
  the collapse applies its plan with `apply_plan_state` (state only), and the `chat:state` emit and the island snapshot run after the
  gate is released (`dispatch_auto_close`). Publication re-enters the gate through `note_ask_change`, so a publication under the gate
  froze the island (K3-11 T7, ODD L7/L9).
- **Honest limits:** Linux only, over a fake DOM (`test-node/question-queue-check.cjs`,
  `test-node/island-interaction-wiring-check.cjs`, `cargo test --bin koda -- auto_close ask_pending waiting`) plus one real-order
  replay, `test-node/k311-real-flow-check.cjs`: the shipped `island.js` + `notify.js`, a host model of the Rust chronology quoted
  above (two queued questions, real press→release on the row's label span, 40 ms and 0 ms producer latencies, pointer parked inside),
  plus the two-answers-in-flight race in both resolve orders (an earlier «answered» never owns the fold),
  asserting the fold itself — RED, 0 ask folds before this correction, GREEN, exactly one `autoClose` 3000 ms after the LAST
  «Recibida», with nothing left waiting. That is a **replay, not a real window**: **the fold was never observed in a real window
  before this correction** — what the real session showed is the opposite (46 s expanded, `why=puntero-dentro`, both acks
  `answered`), and the other RED is the two-question mouse sequence in `island-interaction-wiring-check.cjs` (MOUSE-001…006), not a
  native gesture. The real Wayland proof is still PENDING, and the H6 fix has not been retested on a desktop yet. The T7 publication fix (no publication under `FOLD_GATE`) is confirmed only in the Xvfb freeze harness (the freeze is gone and the fold collapses; ODD L9), not on a Wayland desktop. Windows and macOS
  are `cargo check` only, **UNVERIFIED**. A key pressed with the focus on the page body answers the card (that is the notification
  layer's rule) but is not *on* a control, so this fold treats it as engagement and the island stays open: fail-safe, and the focus
  rules put «Rechazar» or the row itself under the keyboard anyway.

## AVISOS-03 T6 — the native island window is resizable with a 760×460 floor (S4, L10)

- **Contract.** `tauri.conf.json` declares `resizable: true`, `minWidth: 760`, `minHeight: 460`; `geometry::MIN_WINDOW`
  is the same `(760, 460)` logical floor (pinned by test-node and by geometry unit tests). The default window is still
  `geometry::ISLAND_WINDOW` (792×580); the compact disc (40×32), the 504×460 rest card and every drawn canvas card
  size are unchanged.
- **Native enforcement.** Linux calls `gtk.set_size_request` with the 760×460 floor (instead of pinning the requested
  size) and `nativewindow::set_min_size` installs it at setup; other targets call Tauri's `set_min_size` with the
  equivalent physical floor (`cargo check` only, UNVERIFIED at runtime on Windows/macOS).
- **The funnel only grows (never infers who resized).** There is no `Resized` event classification, no remembered
  user size and no pending host-request queue: a `Resized` event is only a redraw/sample trigger. On every placement
  `ensure_island_window` reads the native window's CURRENT size and the size the view NEEDS (default `ISLAND_WINDOW`
  792×580, or the taller height of a long question) and asks `geometry::grow_only_window_size` for the per-axis
  maximum, never below the 760×460 floor and never above the work area. It then only `set_size`s when the window is
  not already that size, and keeps placing/anchoring as before: the page and the GDK input region stay centred (and
  top-anchored) inside whatever window the OS really gives.
- **The honest rule about shrinking.** A window the human ENLARGES is kept forever (never shrunk back to 792×580).
  A window the human SHRINKS below what the resting view needs (792×580, the 760×540 max canvas plus its air) is grown
  back to that envelope on the next placement; only the native floor (760×460) is below it, so a 760×460 window
  settles at 792×580 again. Shrinking below the 760×540 canvas is therefore not preserved by the host: while the
  window is smaller the OS clips the card, which is the human's choice until the next placement grows it back.
- **UNVERIFIED.** Real Wayland/X11 window drag-resize behaviour, Windows and macOS runtime: no live window was
  touched in this unit; only the pure geometry, source/conf pins and the existing node checks ran.

## AVISOS-03 T13 — the island's question/permission card fits its content (S9, L13)

- **What the human sees.** When the island expands for a question, a permission or its answer outcome («Enviada»/«Recibida»),
  the black card is only as tall as its content needs: `notify-view.js::questionLayout(contentH, maxIslandH)` now returns the
  measured content height clamped to `[148 body floor + 52 header/air = 200, min(canvas 460, host grant) − 52]`, instead of the
  fixed 408-px body (which left ~45 % of the 460 card empty under a short Claude Code permission). A content that needs more grows
  up to the canvas and scrolls as a whole past it; a shorter one relaxes back; `island_shape` reports the drawn box so the GDK
  input region and the drop placement follow it. The states that are not a question/permission (`Inicio`, chat, the `+` menu, an
  Abitobot page, a finished notice) keep the canvas box (504×460, 520, 540) unchanged.
- **Measurement.** `notify.js::fitCard()` lifts `root.style.bottom` while it reads `offsetHeight`: `#question` is absolutely
  positioned with `top: 42px; bottom: 10px`, so `height: auto` alone stretched the box to the card and measured 408 px, never the
  content. The ceiling comes from `#capsule[data-card-max]` (the canvas as far as the work area leaves), never from the height
  just drawn, so fitting twice cannot ratchet the card down. The K3-15 T10b inner scroll caps (`#question-body max-height: 51px`,
  `#question-options max-height: 112px`, the approval command's 96 px) are lifted in `island-nusa.css` so a long question/command
  or several options grow the card instead of being cut inside a small box.
- **Native window untouched.** The one native window (`geometry::ISLAND_WINDOW` 792×580, min 760×460, `grow_only_window_size`) is
  not resized by this unit: it is transparent around the drawn card and the grow-only placement from T6 stays as documented above.
  A shorter card never shrinks the native window.
- **UNVERIFIED.** Real Wayland/X11 rendering of the shorter card and of the card's own scroll: not touched live (only Chromium
  through `island-geometry-harness`); Windows/macOS runtime untested.
