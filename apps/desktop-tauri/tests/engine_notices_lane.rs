#![cfg(unix)]
//! K3-09 M5e: the engine's NON-blocking agent notices (`notice` / `notice_cleared`, AC-07d) travel over the connection
//! Koda ALREADY has to the engine — the island chat connection (`agentconn::ChatConn`) — and never over a new socket.
//!
//! These tests drive the REAL connection against a FAKE engine on a temporary island: a real Unix socket, a real
//! `session.json` (own uid, 0600), the real handshake and the real reader thread. Nothing here needs the engine tree,
//! no provider, no network, and never `~/.abito` or `~/.koda`.
//!
//! What they prove, socket to socket (the fold's own rules are unit-tested in `src/enginenotices_tests.rs`):
//!   * the hello asks for the capability (`hello.caps: ["notices"]`) on the SAME frame it always sent;
//!   * `ready.features.notices: true` turns the lane on, the replay is folded oldest-first in its own order, and the
//!     connection announces itself BEFORE the replay (so the state starts from that replay);
//!   * an engine that does NOT offer the feature leaves the chat exactly as it always was: no notice reaches the island
//!     and no error is produced;
//!   * a reconnect rebuilds the state from the new replay: what the previous connection delivered and the replay does
//!     not bring back is gone (no ghosts).
use koda_island::agentconn::ChatConn;
use koda_island::enginenotices::{self, EngineNotices, Event, Hook};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

static N: AtomicU32 = AtomicU32::new(0);
/// The injected clock: nothing here waits for a real minute.
const NOW: u64 = 1_700_000_000_000;

fn hex_id(n: u32) -> String {
    format!("{n:064x}")
}

fn notice(n: u32, kind: &str, title: &str, session: &str) -> Value {
    json!({"type": "notice", "id": hex_id(n), "kind": kind, "agent": "claude-code", "title": title,
           "session": session, "at": NOW / 1000})
}

// ---- the fake engine -----------------------------------------------------------------------

struct Island {
    dir: PathBuf,
}

impl Drop for Island {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A temporary island with a `session.json` naming OUR pid and a bound socket, exactly the shape `read_session` admits.
fn island(tag: &str) -> (Island, UnixListener) {
    let dir = std::env::temp_dir().join(format!(
        "koda-engine-notices-{}-{}-{tag}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let leaf = "p-M5eNot";
    std::fs::create_dir_all(dir.join("runtime").join(leaf)).unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::set_permissions(dir.join("runtime"), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::set_permissions(dir.join("runtime").join(leaf), std::fs::Permissions::from_mode(0o700)).unwrap();
    let endpoint = dir.join("runtime").join(leaf).join("s");
    let listener = UnixListener::bind(&endpoint).expect("fake socket");
    let session = json!({"protocol": "island-agent/1", "endpoint": endpoint.to_str().unwrap(), "token": "t0k3n",
                         "pid": std::process::id()});
    let session_path = dir.join("runtime/session.json");
    std::fs::write(&session_path, session.to_string()).unwrap();
    std::fs::set_permissions(&session_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    (Island { dir }, listener)
}

/// One fake engine: it accepts `scripts.len()` connections IN ORDER, answers each handshake with that connection's
/// frames, and keeps the socket open until the client closes it — so the client sees a live engine, not an EOF.
fn engine(listener: UnixListener, scripts: Vec<Vec<Value>>) -> (std::thread::JoinHandle<Vec<String>>, Arc<Mutex<Vec<String>>>) {
    let hellos = Arc::new(Mutex::new(Vec::new()));
    let recorded = hellos.clone();
    let handle = std::thread::spawn(move || {
        for script in scripts {
            let Ok((stream, _)) = listener.accept() else { return recorded.lock().unwrap().clone() };
            let mut reader = BufReader::new(stream.try_clone().expect("clone socket"));
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() || line.is_empty() {
                continue;
            }
            recorded.lock().unwrap().push(line.trim_end().to_string());
            let mut writer: UnixStream = stream;
            let mut burst = String::new();
            for frame in &script {
                burst.push_str(&frame.to_string());
                burst.push('\n');
            }
            if writer.write_all(burst.as_bytes()).is_err() {
                continue;
            }
            // keep the connection open (a live engine) until the client goes away
            let _ = writer.set_read_timeout(Some(Duration::from_millis(50)));
            let mut sink = [0u8; 4096];
            loop {
                match std::io::Read::read(&mut writer, &mut sink) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
        }
        recorded.lock().unwrap().clone()
    });
    (handle, hellos)
}

// ---- what the lane saw ---------------------------------------------------------------------

#[derive(Clone, Default)]
struct Lane {
    store: Arc<Mutex<EngineNotices>>,
    events: Arc<Mutex<Vec<String>>>,
}

impl Lane {
    /// The hook the host installs: the SAME fold the app uses, with the fixed clock, recording the ordered sequence.
    fn hook(&self) -> Hook {
        let (store, events) = (self.store.clone(), self.events.clone());
        Arc::new(move |event: Event<'_>| {
            let mut store = store.lock().expect("lane store");
            let changed = enginenotices::fold(&mut store, event, NOW);
            let name = match event {
                Event::Ready(_) => format!("ready({}, changed={changed})", store.negotiated()),
                Event::Connected => format!("connected(changed={changed})"),
                Event::Frame(frame) => format!(
                    "frame({}, changed={changed})",
                    frame.get("type").and_then(Value::as_str).unwrap_or("?")
                ),
            };
            events.lock().expect("lane events").push(name);
        })
    }

    fn events(&self) -> Vec<String> {
        self.events.lock().expect("lane events").clone()
    }

    fn view(&self) -> Vec<Value> {
        self.store.lock().expect("lane store").view(NOW)
    }

    fn negotiated(&self) -> bool {
        self.store.lock().expect("lane store").negotiated()
    }
}

/// Bounded wait for the reader thread: the tests never sleep a fixed time and never hang.
fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if done() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for {what}");
}

// ---- 1: negotiation on the wire, the replay in its own order --------------------------------

#[test]
fn the_chat_connection_asks_for_notices_and_folds_the_replay_oldest_first() {
    let (island, listener) = island("replay");
    let (server, hellos) = engine(
        listener,
        vec![vec![
            json!({"type": "ready", "features": {"history": true, "conversations": true, "notices": true}}),
            // `PROTOCOL.md`: the CURRENT open notices right after `ready`, oldest first (most recent last)
            notice(1, "settled", "Session settled", "session-a"),
            notice(2, "attention", "Revisá el plan", "session-b"),
        ]],
    );
    let lane = Lane::default();
    let conn = ChatConn::with_notice_hook(|_| {}, lane.hook());
    conn.connect(&island.dir);

    wait_until("the handshake, the resync and the two replayed notices", || lane.events().len() >= 4);
    assert_eq!(
        lane.events(),
        vec![
            "ready(true, changed=true)".to_string(),
            "connected(changed=false)".to_string(),
            "frame(notice, changed=true)".to_string(),
            "frame(notice, changed=true)".to_string(),
        ]
    );
    // the connection really asked for the capability, on the same hello frame it has always sent
    let hello = hellos.lock().expect("hellos").first().cloned().unwrap_or_default();
    assert!(hello.contains("\"type\":\"hello\""), "{hello}");
    assert!(hello.contains("\"caps\":[\"notices\"]"), "the hello asks for the notice lane: {hello}");
    assert!(lane.negotiated());
    // the island's own rows, oldest first
    let view = lane.view();
    assert_eq!(view.len(), 2);
    assert_eq!(view[0]["id"], json!(hex_id(1)));
    assert_eq!(view[0]["title"], json!("Claude Code terminó"));
    assert_eq!(view[1]["id"], json!(hex_id(2)));
    assert_eq!(view[1]["title"], json!("Revisá el plan"));

    conn.close();
    server.join().expect("fake engine thread");
}

// ---- 2: an engine without the feature: exactly today -----------------------------------------

#[test]
fn an_engine_without_the_feature_leaves_the_chat_and_the_island_exactly_as_they_were() {
    let (island, listener) = island("plain");
    let (server, _hellos) = engine(
        listener,
        vec![vec![
            // the engine of today: no `notices` key — and, defensively, a stray notice frame that must be ignored
            json!({"type": "ready", "features": {"history": true, "conversations": true}}),
            notice(3, "attention", "No debería verse", "session-c"),
        ]],
    );
    let lane = Lane::default();
    let conn = ChatConn::with_notice_hook(|_| {}, lane.hook());
    conn.connect(&island.dir);

    wait_until("the handshake and the ignored frame", || lane.events().len() >= 3);
    assert_eq!(
        lane.events(),
        vec![
            "ready(false, changed=false)".to_string(),
            "connected(changed=false)".to_string(),
            "frame(notice, changed=false)".to_string(),
        ]
    );
    assert!(!lane.negotiated(), "the engine did not offer the feature");
    assert!(lane.view().is_empty(), "not one field of the island changes");
    // and the chat itself is connected and healthy: no error, no refusal, nothing new on screen
    wait_until("the chat connection to come up", || conn.view()["connection"] == json!("connected"));
    assert_eq!(conn.view()["connection"], json!("connected"));

    conn.close();
    server.join().expect("fake engine thread");
}

// ---- 3: a reconnect rewrites the state from the replay --------------------------------------

#[test]
fn a_reconnect_rebuilds_from_the_new_replay_and_keeps_no_ghosts() {
    let (island, listener) = island("resync");
    let (server, _hellos) = engine(
        listener,
        vec![
            // first connection: two open notices
            vec![
                json!({"type": "ready", "features": {"notices": true}}),
                notice(10, "attention", "Uno", "session-a"),
                notice(11, "settled", "Session settled", "session-b"),
            ],
            // after the restart only ONE of them is still open: the replay is the state
            vec![json!({"type": "ready", "features": {"notices": true}}), notice(10, "attention", "Uno", "session-a")],
        ],
    );
    let lane = Lane::default();
    let conn = ChatConn::with_notice_hook(|_| {}, lane.hook());
    conn.connect(&island.dir);
    wait_until("the first replay", || lane.view().len() == 2);

    // the engine restarts: the connection drops and comes back with its own replay
    conn.connect(&island.dir);
    wait_until("the second replay", || lane.events().iter().any(|e| e == "frame(notice, changed=true)") && lane.events().len() >= 7);
    assert!(
        lane.events().iter().any(|e| e == "connected(changed=true)"),
        "the second connection reports that it dropped the previous state: {:?}",
        lane.events()
    );
    let view = lane.view();
    assert_eq!(view.len(), 1, "only what the new replay brought survives: {view:?}");
    assert_eq!(view[0]["id"], json!(hex_id(10)));

    conn.close();
    server.join().expect("fake engine thread");
}
