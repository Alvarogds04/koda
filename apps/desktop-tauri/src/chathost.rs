//! Unit U1 host wiring: the `chat_action` command, the `chat:state` event,
//! and the overview <-> chat resize of the SAME island window.
//!
//! K2-05 T4 U3: the chat talks to the DAEMON ENGINE. The WebView still sends
//! only the closed `chat::Command` set (validated here: island gate, sender
//! gate, size/shape, rate) and still receives the SAME `chat:state` keys; the
//! verbs are routed by `chatclient::ChatHost` over ONE `agentconn::ChatConn`
//! per app (started at setup, reconnecting), with the caller's REAL window
//! label passed into chatclient's window gate. One continuous chat: the
//! conversation-list verbs are refused by the host itself (`conversations_off`, Koda policy), attachments go to
//! the daemon (`chat_attach`/`chat_attach_data` → `ChatHost::upload`). The direct Rust chat (local/cloud lanes,
//! the private conversation store) is GONE with K2-05 U5a: nothing here opens, writes or
//! reads `<app_data_dir>/conversations/`. Nothing in this file touches the desktop snapshot
//! shape (`desktop:state` keeps its 13 keys).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use koda_island::agentconn::ChatConn;
use koda_island::bridge::{self, BridgeError};
use koda_island::chat::{self, Command};
use koda_island::chatclient::{self, Routed};
use koda_island::core::ViewPlan;
use koda_island::desktop::IslandState;
use koda_island::geometry;
use koda_island::localmodel::DEFAULT_DEADLINES;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{main_window, now_ms, publish, refresh_work_area, store_requested, AppState, TauriIo, QUITTING};

/// #343 hardening: paths the OS reported DROPPING on the main window,
/// recorded natively by `main.rs`'s window event handler. `chat_attach`
/// only ever reads (and hands to the daemon) a member of this set: short-lived (60 s TTL), bounded
/// (16 entries) and one-shot, so the page can never name an arbitrary path.
static NATIVE_DROPS: Mutex<koda_island::uploads::DropSet> =
    Mutex::new(koda_island::uploads::DropSet::new());

/// K3-11: the island-agent lane's pending-ask fact (see [`asks_pending`]), kept lock-free for its two readers.
static ASK_PENDING: AtomicBool = AtomicBool::new(false);

/// K3-11 «Koda se minimiza sola si no queda nada pendiente»: whether a `chat:state` projection still holds an ask waiting for the
/// human. Read from the projection's own `asks` list (`asks_view`, already folded to `[]` when the lane is not connected and bounded
/// by `MAX_ASKS`), never from a fresh serialization: the card the human sees and this fact are the same object.
fn asks_pending(view: &Value) -> bool {
    view.get("asks").and_then(Value::as_array).is_some_and(|asks| !asks.is_empty())
}

/// K3-11: refresh the fact from one projection. Returns whether it MOVED, so the caller republishes exactly once per change.
///
/// R3-001 ordering invariant: this runs BEFORE the `chat:state` emission that would make the ask visible to the human, with SeqCst
/// on both sides. `dispatch_auto_close` reads the fact with every host guard held, immediately before its collapse decision, so the
/// only interleaving left is a projection that has not published yet — its ask is not visible either, and a fold that wins that race
/// is a fold the human asked for before the ask existed. Residual, stated honestly in the README: the fact and the emission are not
/// one atomic step, so a reader can see the atomic move a moment before the card does (fail closed: the fold is refused early).
fn note_ask_change(view: &Value) -> bool {
    // K3-11/R1-001/R3-001: the same gate the fold holds around [ask fact → generation → collapse], so a fold can never check
    // before this set and collapse after it. Taken with NO transport/approval/core guard held (the caller passes a finished view)
    // and never across the emit: the atomic protects the ask, and it is set before the state that shows it. The gate is NOT
    // reentrant, so this function must never be reached while the fold holds it: the fold publishes only after releasing it (T7).
    let _gate = crate::FOLD_GATE.lock().expect("fold gate");
    let pending = asks_pending(view);
    ASK_PENDING.swap(pending, Ordering::SeqCst) != pending
}

/// K3-11: the lock-free fact the `autoClose` verdict and the tray read (both may run while a caller holds host guards, so neither
/// may take the feed's lock).
pub fn ask_pending() -> bool {
    ASK_PENDING.load(Ordering::SeqCst)
}

/// Record a native `WindowEvent::DragDrop(Drop)` on the main window.
pub(crate) fn record_drops(paths: Vec<PathBuf>) {
    NATIVE_DROPS
        .lock()
        .expect("native drop paths lock")
        .record(paths, now_ms() as u64);
}

fn chat_error(e: chat::ChatError) -> BridgeError {
    BridgeError {
        code: e.code,
        message: e.safe_message,
    }
}

/// Throttle between two connection attempts of the chat (a missing daemon must not
/// turn into a reconnect storm, and every attempt reads session.json from disk).
const RECONNECT_GAP: Duration = Duration::from_secs(2);
/// The keeper's tick: reconnects when due and re-publishes while a turn is live (the
/// settle grace of a submitted turn is time-based, not frame-based).
const KEEPER_TICK: Duration = Duration::from_millis(500);

/// K2-05 T4 U3: the island's ONE chat connection to the daemon engine plus the feed (the
/// host that routes the page verbs, and the last view the reader handed over). Managed app
/// state, created at setup by [`start_conn`].
pub struct ChatRoute {
    feed: Arc<chatclient::ChatFeed>,
    conn: Arc<ChatConn>,
    /// When the last connection attempt started; `None` until the first one.
    last_try: Mutex<Option<Instant>>,
    /// Single flight: a handshake can outlast the gap, and two concurrent connects
    /// would close each other's socket.
    connecting: Mutex<()>,
    /// The last emitted `chat:state`, to skip identical repeats (reconnect noise).
    last_emitted: Mutex<Value>,
}

fn island_dir() -> Option<PathBuf> {
    koda_island::agentconn::island_root_now()
}

/// F7: the keeper's question is answered from the view the reader handed over, never by
/// serializing the whole chat state again.
fn connected(route: &ChatRoute) -> bool {
    route.feed.connected()
}

/// Connect (or reconnect) when the chat is not connected and the gap elapsed. Blocking
/// (bounded by the handshake wait): callers run it off the main thread.
fn try_reconnect(route: &ChatRoute, gap: Duration) {
    if QUITTING.load(Ordering::SeqCst) || connected(route) {
        return;
    }
    let Ok(_single) = route.connecting.try_lock() else { return };
    // K3-09 M5e2: ask again now that the single flight is ours. A caller that passed the check above can be
    // descheduled, and the connection it saw missing can be up by the time it gets here — the handshake blocks up to
    // the 3 s hello wait while the reconnect gap is 2 s, so a second caller (the keeper and the chat-open thread) would
    // happily `connect()` on a LIVE connection and supersede a reader that is mid-stream. The epoch guard in the notice
    // lane is what makes that harmless; this is what keeps it from happening at all.
    if QUITTING.load(Ordering::SeqCst) || connected(route) {
        return;
    }
    {
        let mut last = route.last_try.lock().expect("chat reconnect lock");
        if last.is_some_and(|t| t.elapsed() < gap) {
            return;
        }
        *last = Some(Instant::now());
    }
    if let Some(root) = island_dir() {
        route.conn.connect(&root);
    }
}

/// Setup: ONE chat connection per app, next to the settings `AgentConn` (the daemon allows
/// two clients), reconnecting in the background. Its frames re-publish `chat:state` through
/// the production reader callback ([`chatclient::ChatFeed::reader_callback`], covered by
/// `tests/chat_daemon.rs` against the real daemon).
pub fn start_conn(app: &AppHandle) {
    let emitter = app.clone();
    let feed = chatclient::ChatFeed::new(move |projection| publish_projection(&emitter, projection));
    // K3-09 M5e: this is also the lane that carries the engine's NON-blocking agent notices (`notice` /
    // `notice_cleared`, AC-07d). The hook folds them into the island's own list and republishes the snapshot; the chat
    // connection is the one Koda keeps up through its keeper, so a reconnect replays instead of holding a stale list.
    let notifier = app.clone();
    let notice_hook: koda_island::enginenotices::Hook = Arc::new(move |event| {
        crate::apply_engine_notice_event(&notifier, event);
    });
    let conn = Arc::new(ChatConn::with_notice_hook(chatclient::ChatFeed::reader_callback(&feed), notice_hook));
    let link: Arc<dyn chatclient::ChatLink + Send + Sync> = conn.clone();
    feed.bind(Arc::downgrade(&link));
    app.manage(ChatRoute {
        feed,
        conn,
        last_try: Mutex::new(None),
        connecting: Mutex::new(()),
        last_emitted: Mutex::new(Value::Null),
    });
    let keeper = app.clone();
    std::thread::spawn(move || {
        while !QUITTING.load(Ordering::SeqCst) {
            let route = keeper.state::<ChatRoute>();
            try_reconnect(&route, RECONNECT_GAP);
            if route.feed.host().has_live() {
                publish_chat(&keeper);
            }
            std::thread::sleep(KEEPER_TICK);
        }
    });
}

/// Exit: close the chat connection (the reader thread stops, the socket shuts down).
pub fn stop_conn(app: &AppHandle) {
    if let Some(route) = app.try_state::<ChatRoute>() {
        route.conn.close();
    }
}

/// The daemon chat's `chat:state` conversation keys (the SAME keys the page renders); a
/// disconnected projection before setup managed the route.
fn conversation_view(app: &AppHandle) -> Value {
    match app.try_state::<ChatRoute>() {
        // F7: the view the reader handed over, never a fresh serialization of the state
        Some(route) => route.feed.project(now_ms() as u64),
        None => {
            let off = koda_island::chatclient::ChatState::disconnected(koda_island::agentclient::Reason::NoDaemon);
            chatclient::ChatHost::new().project(&serde_json::to_value(off).unwrap_or(Value::Null), now_ms() as u64)
        }
    }
}

/// `chat:state` payload: the conversation projection over the DAEMON chat, the current
/// view, the chat geometry (from the ONE Rust constant) and the display name. `target` is
/// null (the engine owns the model) and `producer.pi` is the real engine state.
pub fn chat_view(app: &AppHandle, state: &AppState) -> Value {
    with_page_keys(state, conversation_view(app))
}

/// The page keys around one conversation projection.
fn with_page_keys(state: &AppState, mut v: Value) -> Value {
    v["display_name"] = json!(crate::settingshost::display_name(&state.settings));
    let chat_open = state.core.lock().expect("core lock").chat
        && *state.phase.lock().expect("phase lock") == IslandState::Expanded;
    v["view"] = json!(if chat_open { "chat" } else { "overview" });
    // #309: the column's height follows the work area, so Rust computes it from the current one
    let area = *state.work_area.lock().expect("work area lock");
    // #431: off-main caller (chat_action): read the main-thread scale cache, never the
    // blocking window scale getter.
    let scale = crate::cached_scale();
    let asked = state.core.lock().expect("core lock").chat_height();
    let (cw, ch) = geometry::chat_visible_for(area.h, scale, asked);
    v["chat_visible"] = json!([cw, ch]);
    v
}

/// Re-publish `chat:state` (the keeper while a turn is live, view changes, resizes): the
/// feed projects the last handed-over view (and sends the host's own history refresh when
/// a turn settled), never a fresh serialization of the chat state (F7).
pub fn publish_chat(app: &AppHandle) {
    let projection = match app.try_state::<ChatRoute>() {
        Some(route) => route.feed.publish(now_ms() as u64),
        None => conversation_view(app),
    };
    publish_projection(app, projection);
}

/// Emit one projection as `chat:state` (skipping identical repeats).
fn publish_projection(app: &AppHandle, projection: Value) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let state = app.state::<AppState>();
    let v = with_page_keys(&state, projection);
    // K3-11: the island-agent lane's pending-ask fact is published from the very projection the page receives. When it moves, the
    // island snapshot is republished OFF this thread (never while the caller holds its own guards) so the tray, which reads the
    // same fact, follows at once — exactly what `trayhost::note_question_change` does for the question slot.
    if note_ask_change(&v) {
        let handle = app.clone();
        std::thread::spawn(move || {
            if QUITTING.load(Ordering::SeqCst) {
                return;
            }
            let state = handle.state::<AppState>();
            publish(&handle, &state);
        });
    }
    if let Some(route) = app.try_state::<ChatRoute>() {
        // `seq` advances on every projection: compare without it so identical
        // reconnect noise is not re-emitted
        let strip = |mut x: Value| {
            if let Some(ts) = x.get_mut("turns").and_then(Value::as_array_mut) {
                for t in ts {
                    t["seq"] = Value::Null;
                }
            }
            x
        };
        let key = strip(v.clone());
        let mut last = route.last_emitted.lock().expect("chat emit lock");
        if *last == key {
            return;
        }
        *last = key;
    }
    if let Err(e) = app.emit("chat:state", &v) {
        eprintln!("chat:state emit failed: {e}");
    }
}

/// Apply an overview <-> chat plan inside the fixed native window.
/// Only the page animates its visible island; input-shape reports follow it.
pub fn apply_view(app: &AppHandle, state: &AppState, plan: ViewPlan) {
    let ViewPlan {
        chat,
        size: (w, h),
        rect: r,
        visible: (vw, vh),
        ..
    } = plan;
    store_requested(state, if chat { "chat" } else { "overview" }, Some((r.x, r.y)), Some((w, h)));
    state.generation.fetch_add(1, Ordering::SeqCst);
    let Some(win) = main_window(app) else { return };
    let push = format!(
        "window.__islandSetView && window.__islandSetView('{}',{vw},{vh});",
        if chat { "chat" } else { "overview" }
    );
    crate::ensure_island_window(app);
    let _ = win.eval(push);
}

/// Switch the expanded island to the chat (`true`) or the overview.
pub fn switch_view(app: &AppHandle, state: &AppState, chat: bool) {
    if *state.phase.lock().expect("phase lock") != IslandState::Expanded {
        return; // the chat opens only from the overview, never from compact
    }
    let area = refresh_work_area(app, state);
    let Some(win) = main_window(app) else { return };
    let io = TauriIo(&win);
    let plan = state
        .core
        .lock()
        .expect("core lock")
        .plan_view(&io, area, chat);
    let opened = plan.as_ref().is_some_and(|p| p.chat);
    if let Some(plan) = plan {
        apply_view(app, state, plan);
    }
    publish_chat(app);
    if opened {
        // a chat opened while the engine was away: one throttled attempt now, off the main thread
        let app = app.clone();
        std::thread::spawn(move || {
            if let Some(route) = app.try_state::<ChatRoute>() {
                try_reconnect(&route, RECONNECT_GAP);
            }
        });
    }
}

/// AC-08/K-D (item 1): the window gate `chat_action` applies before anything else. ONLY the island window (`main`)
/// may chat: `main_window_only` refuses every other label up front, including the settings window, which
/// `bridge::sender_ok` alone WOULD admit on its own page. Pure, so the accepted label and every refused one are
/// pinned by a unit test instead of a source guard.
pub(crate) fn chat_action_window_gate(label: &str, url: &str) -> Result<(), BridgeError> {
    crate::settingswindow::main_window_only(label)?;
    bridge::sender_ok(label, url)
}

/// `chat_action`: sender gate → payload shape → rate → route to the daemon engine.
/// The window gate is [`chat_action_window_gate`] (island `main` only, never the settings window).
#[tauri::command]
pub async fn chat_action(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, BridgeError> {
    // Gate first, exactly as the settings reachability scan expects: `settingswindow::main_window_only(label)` (the
    // island window `main` only, the settings window refused) and then `bridge::sender_ok(label, url)`. Both halves
    // live in `chat_action_window_gate`, which has its own unit test.
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    chat_action_window_gate(webview.label(), &url)?;
    let command = chat::parse_command(&payload).map_err(chat_error)?;
    state.chat_rate.lock().expect("chat rate lock").check(now_ms())?;
    // the REAL caller label travels into chatclient's window gate (never a constant)
    let caller = webview.label().to_string();
    let handle = app.clone();
    let routed_command = command.clone();
    let routed = tauri::async_runtime::spawn_blocking(move || {
        let route = handle
            .try_state::<ChatRoute>()
            .ok_or_else(|| BridgeError::denied("chat unavailable"))?;
        route
            .feed
            .host()
            .route(&*route.conn, &caller, &routed_command, now_ms() as u64)
            .map_err(chat_error)
    })
    .await
    .map_err(|_| BridgeError::denied("chat aborted"))??;
    match routed {
        Routed::View => Ok(chat_view(&app, &state)),
        Routed::Answer(answer) => {
            publish_chat(&app);
            Ok(answer)
        }
        Routed::Local => match command {
            Command::Height { height } => {
                // S10 (L35): only inside the chat view; the plan clamps to Coucou's 240..300 and the work area, and a
                // repeated height is no resize at all. Same staged resize as every view change.
                let plan = {
                    let area = refresh_work_area(&app, &state);
                    let win = main_window(&app).ok_or_else(|| BridgeError::denied("main window unavailable"))?;
                    let io = TauriIo(&win);
                    state.core.lock().expect("core lock").plan_chat_height(&io, area, height)
                };
                if let Some(plan) = plan {
                    apply_view(&app, &state, plan);
                    publish_chat(&app);
                }
                Ok(chat_view(&app, &state))
            }
            Command::Open | Command::Back => {
                switch_view(&app, &state, command == Command::Open);
                publish(&app, &state);
                Ok(chat_view(&app, &state))
            }
            _ => Ok(chat_view(&app, &state)),
        },
    }
}

// K2-05 attachments (L11 2a, Gentle Dot's model): a file the user picked, dropped or pasted goes
// to the DAEMON over the island's own chat connection (`ChatHost::upload`: `upload` chunks), which
// stores it in the engine workspace and answers an opaque id issued to this island only. The
// island never writes an upload, and the page never names a path the island reads: a dropped
// path is honoured only when the OS reported it dropped on the island window (`NATIVE_DROPS`,
// one-shot), and a picked or pasted file arrives as raw bytes.

/// How long the island waits for the daemon's answer after the last chunk.
const UPLOAD_WAIT_MS: u64 = 15_000;

/// Read one natively dropped path: a regular file only (a link is refused, never followed), at
/// most the daemon's 25 MB per file, checked on the open handle before reading.
fn read_picked_path(path: &std::path::Path) -> Result<(String, Vec<u8>), chat::ChatError> {
    use std::io::Read;
    let unreadable = || chat::ChatError::invalid_input("No se pudo leer el archivo arrastrado.");
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // a FIFO, device or link is refused before any open (an open of a FIFO would block)
    if !std::fs::symlink_metadata(path).map_err(|_| unreadable())?.is_file() {
        return Err(chat::ChatError::invalid_input("Eso no es un archivo."));
    }
    let file = open_dropped(path).map_err(|_| unreadable())?;
    let opened = file.metadata().map_err(|_| unreadable())?;
    // judged on the OPEN handle only: a link was refused by the open itself (native review R1-001)
    if !opened.is_file() {
        return Err(chat::ChatError::invalid_input("Eso no es un archivo."));
    }
    if opened.len() > chatclient::MAX_UPLOAD_FILE_BYTES as u64 {
        return Err(chatclient::upload_error("file_too_large"));
    }
    let mut bytes = Vec::with_capacity(opened.len() as usize);
    file.take(chatclient::MAX_UPLOAD_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| unreadable())?;
    if bytes.len() > chatclient::MAX_UPLOAD_FILE_BYTES {
        return Err(chatclient::upload_error("file_too_large"));
    }
    Ok((name, bytes))
}

/// Opens a dropped path without ever following a link: `O_NOFOLLOW` on Unix, and on Windows the
/// reparse point itself is opened (`FILE_FLAG_OPEN_REPARSE_POINT`), which is then not a regular file.
fn open_dropped(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let attributes = file.metadata()?.file_attributes();
        if attributes & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "reparse point"));
        }
    }
    Ok(file)
}

/// Hand one file to the daemon through the chat connection, off the main thread.
async fn upload_to_daemon(app: AppHandle, caller: String, name: String, bytes: Vec<u8>) -> Result<Value, BridgeError> {
    tauri::async_runtime::spawn_blocking(move || {
        let route = app.try_state::<ChatRoute>().ok_or_else(|| BridgeError::denied("chat unavailable"))?;
        route.feed.host().upload(&*route.conn, &caller, &name, &bytes, UPLOAD_WAIT_MS).map_err(chat_error)
    })
    .await
    .map_err(|_| BridgeError::denied("chat aborted"))?
}

/// #343 — `chat_attach`: one file DROPPED into the chat, sent to the daemon.
#[tauri::command]
pub async fn chat_attach(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, BridgeError> {
    crate::settingswindow::main_window_only(webview.label())?;
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    bridge::sender_ok(webview.label(), &url)?;
    state.chat_rate.lock().expect("chat rate lock").check(now_ms())?;
    let bad = || chat_error(chat::ChatError::invalid_input("Pedido de archivo inválido."));
    let map = payload.as_object().filter(|m| m.len() == 1).ok_or_else(bad)?;
    let path = map.get("path").and_then(Value::as_str).filter(|p| !p.is_empty() && p.len() <= 4096).map(PathBuf::from).ok_or_else(bad)?;
    // only a path the OS reported dropped on the island window, once and while fresh
    let dropped = NATIVE_DROPS.lock().expect("native drop paths lock").consume(&path, now_ms() as u64);
    if !dropped {
        return Err(chat_error(chat::ChatError::invalid_input("Ese archivo no llegó arrastrado a la ventana.")));
    }
    let (name, bytes) = tauri::async_runtime::spawn_blocking(move || read_picked_path(&path))
        .await
        .map_err(|_| BridgeError::denied("chat aborted"))?
        .map_err(chat_error)?;
    upload_to_daemon(app, webview.label().to_string(), name, bytes).await
}

/// #343 — `chat_attach_data`: one file PICKED or PASTED in the composer (raw bytes: a one-line JSON
/// header `{"name":…}`, LF, the file bytes), sent to the daemon.
#[tauri::command]
pub async fn chat_attach_data(
    app: AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Value, BridgeError> {
    crate::settingswindow::main_window_only(webview.label())?;
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    bridge::sender_ok(webview.label(), &url)?;
    state.chat_rate.lock().expect("chat rate lock").check(now_ms())?;
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err(chat_error(chat::ChatError::invalid_input("Pedido de archivo inválido.")));
    };
    let (name, bytes) = koda_island::uploads::split_raw_body(body).map_err(chat_error)?;
    if bytes.len() > chatclient::MAX_UPLOAD_FILE_BYTES {
        return Err(chat_error(chatclient::upload_error("file_too_large")));
    }
    let (name, bytes) = (name, bytes.to_vec());
    upload_to_daemon(app, webview.label().to_string(), name, bytes).await
}

/// Default deadlines for production turns.
/// Kept for specialists until U5d (K2-05 L59): the island state still carries
/// them and the specialists' fixture builds them.
pub fn default_deadlines() -> koda_island::localmodel::Deadlines {
    DEFAULT_DEADLINES
}

#[cfg(all(test, unix))]
mod read_picked_path_tests {
    /// Native review R1-001: a dropped path that is (or becomes) a link is refused at the open
    /// itself, so a swap after the metadata check cannot make the island read another file.
    #[test]
    fn a_dropped_link_is_refused_at_the_open_never_followed() {
        let dir = std::env::temp_dir().join(format!("koda-drop-link-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let secret = dir.join("secret.txt");
        std::fs::write(&secret, b"SECRET").unwrap();
        let link = dir.join("dropped.txt");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        // the swap-after-check race, made deterministic: open_dropped is handed a link
        assert!(super::open_dropped(&link).is_err(), "a link is never opened");
        // a FIFO is refused at once, never opened (an open would block until a writer appears)
        let fifo = dir.join("fifo");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        assert!(super::read_picked_path(&fifo).is_err(), "a FIFO is not a file");
        let plain = dir.join("plain.txt");
        std::fs::write(&plain, b"ok").unwrap();
        assert_eq!(super::read_picked_path(&plain).unwrap().1, b"ok".to_vec());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod chat_action_window_gate_tests {
    use super::*;
    use koda_island::chat::{self, AskAnswer, Command};

    /// The island page and the settings page, exactly as the webview reports them on Linux.
    const ISLAND_URL: &str = "tauri://localhost/index.html";
    const SETTINGS_URL: &str = "tauri://localhost/settings.html";

    #[test]
    fn only_the_island_window_passes_the_chat_gate() {
        assert!(chat_action_window_gate("main", ISLAND_URL).is_ok(), "the island window chats");
        // the settings window has its own label and page: the origin gate alone admits it, the chat gate never does
        assert!(bridge::sender_ok("settings", SETTINGS_URL).is_ok(), "precondition: `sender_ok` alone admits the settings page");
        assert_eq!(chat_action_window_gate("settings", SETTINGS_URL).map_err(|e| e.code), Err("denied".into()), "the settings window can never chat");
        for label in ["", "Main", "main ", " settings", "main2", "preview", "island"] {
            assert_eq!(chat_action_window_gate(label, ISLAND_URL).map_err(|e| e.code), Err("denied".into()), "{label:?} is not the island window");
        }
        // and a `main`-labelled webview on another origin is refused by the origin half
        assert_eq!(chat_action_window_gate("main", SETTINGS_URL).map_err(|e| e.code), Err("denied".into()), "the island never runs the settings page");
        assert_eq!(chat_action_window_gate("main", "https://example.com/").map_err(|e| e.code), Err("denied".into()), "and never a remote origin");
    }

    #[test]
    fn the_answer_verb_with_picks_passes_the_gate_only_for_the_island_window() {
        // the REAL verb the island card sends for a multiSelect ask (`picks`), parsed by the same parser chat_action runs
        let payload = json!({"action": "answer", "ask_id": "a-multi", "picks": ["Uno", "Dos"]});
        assert_eq!(
            chat::parse_command(&payload).expect("the answer+picks verb parses"),
            Command::Answer { ask_id: "a-multi".into(), answer: AskAnswer::Picks(vec!["Uno".into(), "Dos".into()]) },
            "the gate is the ONLY thing that changes between these labels"
        );
        for (verb, payload) in [
            ("picks", json!({"action": "answer", "ask_id": "a-multi", "picks": ["Uno", "Dos"]})),
            ("value", json!({"action": "answer", "ask_id": "a-txt", "value": "mi nombre"})),
            ("confirmed", json!({"action": "answer", "ask_id": "a-yes", "confirmed": true})),
            ("cancelled", json!({"action": "answer", "ask_id": "a-yes", "cancelled": true})),
        ] {
            assert!(chat::parse_command(&payload).is_ok(), "{verb}: a closed answer verb");
            assert!(chat_action_window_gate("main", ISLAND_URL).is_ok(), "{verb}: the island window answers");
            assert_eq!(chat_action_window_gate("settings", SETTINGS_URL).map_err(|e| e.code), Err("denied".into()), "{verb}: the settings window never answers");
            for label in ["Main", "settings ", "preview", ""] {
                assert_eq!(chat_action_window_gate(label, ISLAND_URL).map_err(|e| e.code), Err("denied".into()), "{verb}/{label:?}");
            }
        }
    }
}

/// K3-11 «Koda se minimiza sola si no queda nada pendiente»: the island-agent lane's pending asks are a protected fact for the
/// host's own `autoClose` verdict — the island only folds when NOTHING waits, and this lane waits for the human exactly like the
/// QP/1 question slot does. The fact is read from the projection `chat:state` sends (the very object the page receives), so the
/// card and the verdict can never disagree about it; it is kept in an atomic because the verdict and the tray must read it
/// without taking the feed's lock (`publish` may run while a caller holds host guards — the same rule `trayhost` already obeys).
#[cfg(test)]
mod ask_pending_tests {
    use super::*;

    #[test]
    fn a_projection_holding_an_ask_is_pending() {
        assert!(asks_pending(&json!({"asks": [{"id": "ask_1", "kind": "select"}]})), "one ask waits for the human");
        // `asks_view` folds a disconnected view to an empty list: nothing can wait on a lane nobody holds
        assert!(!asks_pending(&json!({"asks": []})), "no ask, nothing waits");
        assert!(!asks_pending(&json!({})), "a view without the key makes no claim");
        assert!(!asks_pending(&json!({"asks": "nonsense"})), "a foreign shape is never a pending ask");
        assert!(!asks_pending(&Value::Null), "no view, no claim");
    }

    #[test]
    fn the_fact_moves_only_when_the_lane_does() {
        // the fact is one process-wide atomic (the tray and the verdict read it): this test owns it end to end
        assert!(note_ask_change(&json!({"asks": [{"id": "ask_1"}]})), "a new ask moves the fact");
        assert!(!note_ask_change(&json!({"asks": [{"id": "ask_1"}]})), "the same projection does not move it twice");
        assert!(ask_pending(), "the verdict now sees a waiting ask");
        assert!(note_ask_change(&json!({"asks": []})), "the ask leaving (answered, cancelled, expired, agent-closed) moves it back");
        assert!(!ask_pending(), "nothing waits any more");
        assert!(!note_ask_change(&json!({"asks": []})), "and it stays put");
    }
}
