//! #306 — the connection half of the island-agent client: read `session.json`,
//! connect to the daemon's Unix socket, handshake, fold server frames into
//! [`ClientState`] and send the closed command set. One reader thread; the state is
//! shared behind a mutex and a callback tells the host when it changed.
//!
//! The daemon is NOT started here (that is the MCP/daemon spawner unit, not this one):
//! when no daemon is running the state is `no_daemon` and the UI says so honestly.
use crate::agentclient::{parse_ui_command, ClientState, CommandError, FrameBuffer, Reason, Session, UiCommand, CAP_NOTICES};
use crate::chatclient::{ChatCommand, ChatState, CommandError as ChatCommandError};
use crate::enginenotices::{self, Hook};
use serde_json::Value;
use std::io::{Read, Write};
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const HELLO_WAIT: Duration = Duration::from_secs(3);

/// Environment variable that moves the island root. Abito-core's own name wins; this is the engine's contract
/// (`abito-core` `engine/src/isolation.cjs` `defaultIslandRoot`), not a Koda-local decision (K3-09 M5b).
pub const ISLAND_DIR_ENV: &str = "ABITO_ISLAND_DIR";
/// The Koda name: still honoured, LOWER precedence, never an override of the Abito one.
pub const ISLAND_DIR_LEGACY_ENV: &str = "KODA_ISLAND_DIR";
/// Directory name of the island under `$HOME` when no variable moves it.
pub const ISLAND_DIRNAME: &str = ".abito";

/// K2-13 (S20): handed the ONE `telegram_session` this connection received, on the reader thread, before the new view is
/// published. The host stores it in the OS keychain. The value is a credential: it is never logged, never published and
/// never sent back to the daemon inside any other frame.
pub type SessionSink = Arc<dyn Fn(&str) + Send + Sync>;

/// K3-09 M3 (S2b-2b-U2): every burst of parsed frames this reader read, handed over BEFORE the state fold — so a frame
/// the fold consumes (the `telegram_session` reply the sink takes) is still seen by the island's one-time migration. A
/// no-op by default, so a connection nobody wired behaves exactly as before.
pub type FrameTap = Arc<dyn Fn(&[Value]) + Send + Sync>;

/// The reader's exit guard, shared shape for both connections: a reader may wipe the
/// writer and report the loss only when its OWN flag is still false AND its connection
/// epoch is still the current one. An old reader can then never touch a newer
/// connection, even when a reconnect reset a flag it shares by accident.
fn reader_may_finalize(stop: &AtomicBool, epochs: &AtomicU64, epoch: u64) -> bool {
    !stop.load(Ordering::SeqCst) && epochs.load(Ordering::SeqCst) == epoch
}

/// The frames the engine sends on the negotiated notice lane (AC-07d). They are routed to the island's notice fold and
/// still reach the chat fold, which ignores every frame it does not know.
fn is_notice_frame(frame: &Value) -> bool {
    matches!(frame.get("type").and_then(Value::as_str), Some("notice" | "notice_cleared"))
}

/// K3-09 M5e2: hand this reader's notice frames to the island's lane — but only while this reader is still the
/// connection's current one (`reader_may_finalize` asks the same question at exit). A superseded reader had already read
/// its chunk when a newer `connect()` reset the lane, so its frames must never be folded after that reset; the events
/// also carry the reader's epoch and [`enginenotices::fold`] drops anything older than the newest connection again.
/// Applied to BOTH the handshake burst and every later read (keep in sync with the Windows twin).
fn forward_notices(notices: &Hook, epoch: u64, stop: &AtomicBool, epochs: &AtomicU64, frames: &[Value]) {
    if !reader_may_finalize(stop, epochs, epoch) {
        return;
    }
    for frame in frames.iter().filter(|frame| is_notice_frame(frame)) {
        notices(enginenotices::Event::Frame(frame, epoch));
    }
}

pub struct AgentConn {
    state: Arc<Mutex<ClientState>>,
    writer: Arc<Mutex<Option<UnixStream>>>,
    /// The CURRENT connection's stop flag, replaced on every connect. A reader keeps
    /// its own clone, which is never reset — a reconnect's new flag can never revive
    /// an old reader.
    stop: Mutex<Arc<AtomicBool>>,
    /// Monotone connection generation: an old reader whose epoch is no longer current
    /// may never touch the writer or the state of a newer connection.
    epoch: Arc<AtomicU64>,
    /// Told whenever the state moves, HANDED the new view: a callback must never need to re-lock
    /// anything the caller may hold (the host once re-locked its own slot here and deadlocked).
    changed: Arc<dyn Fn(Value) + Send + Sync>,
    /// K2-13 (S20): where a `telegram_session` reply goes (the keychain, through the host). A no-op by default, so a
    /// connection created without a keychain never holds a session either.
    session_sink: SessionSink,
    /// K3-09 M3 (S2b-2b-U2): the migration's ear on the bursts this reader parses (a no-op unless the host wires one).
    frame_tap: FrameTap,
}

/// `<island>/runtime/session.json` for the configured island root.
pub fn session_path(island_root: &Path) -> PathBuf {
    island_root.join("runtime").join("session.json")
}

/// Island root: `ABITO_ISLAND_DIR`, then `KODA_ISLAND_DIR`, then `<home>/.abito` — the ENGINE's contract
/// (`abito-core` `engine/src/isolation.cjs` `defaultIslandRoot`), so Koda and the engine read one island.
///
/// The ONE criterion, shared with the own daemon (`isolation.cjs` `defaultIslandRoot`, same table of cases in
/// `test/isolation.test.cjs`): an UNSET or EMPTY override falls through to the next level (the engine's truthiness
/// rule), an ABSOLUTE one is honoured in that order, and a SET BUT NON-ABSOLUTE one is REFUSED — `None`, as the
/// pre-M5b host did, not honoured and not silently replaced by the next level. Honouring it would leave this host on
/// `<home>/.abito` while the daemon and the engine resolved the same relative value against their own cwd, i.e. two
/// different islands from one mis-set variable. Every caller already answers `None` with an honest «no island»
/// (`no_island_root`, a skipped connect, `chathost` without a root), never a panic. The default stays `<home>/.abito`
/// — never the legacy `~/.koda` (K3-09 M5b human decision 26 Nov; refusal confirmed by M-INST6 finding 3).
pub fn island_root(abito: Option<&str>, koda: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    // Each level: unset or empty falls through to the next, absolute is honoured, and set-but-not-absolute refuses
    // the whole answer (`None`) instead of being guessed or silently replaced by the next level.
    for candidate in [abito, koda] {
        match candidate.filter(|d| !d.is_empty()) {
            Some(dir) if dir.starts_with('/') => return Some(PathBuf::from(dir)),
            Some(_) => return None,
            None => {}
        }
    }
    home.filter(|h| h.starts_with('/')).map(|h| Path::new(h).join(ISLAND_DIRNAME))
}

/// [`island_root`] with the two override variables read from the process environment — the ONE place they are
/// read, so no caller re-implements the precedence — and the home injected.
pub fn island_root_from_env(home: Option<&str>) -> Option<PathBuf> {
    island_root(
        std::env::var(ISLAND_DIR_ENV).ok().as_deref(),
        std::env::var(ISLAND_DIR_LEGACY_ENV).ok().as_deref(),
        home,
    )
}

/// [`island_root_from_env`] with `$HOME` read from the process environment: what every production caller wants.
pub fn island_root_now() -> Option<PathBuf> {
    island_root_from_env(std::env::var("HOME").ok().as_deref())
}

/// The session file must be OURS, a regular file, not group/world accessible.
fn read_session(path: &Path) -> Result<Session, Reason> {
    let meta = std::fs::symlink_metadata(path).map_err(|_| Reason::NoDaemon)?;
    if !meta.file_type().is_file() || meta.file_type().is_symlink() || meta.mode() & 0o077 != 0 || meta.uid() != unsafe_uid() {
        return Err(Reason::BadSession);
    }
    let text = std::fs::read_to_string(path).map_err(|_| Reason::BadSession)?;
    let session = Session::parse(&text).map_err(|_| Reason::BadSession)?;
    // the recorded daemon must still be alive; a stale file is "no daemon", never a hang
    if !pid_exists(session.pid) {
        return Err(Reason::NoDaemon);
    }
    // AC-08/K-G (K3-09 M-INST6 finding 4): a live pid is not necessarily the SAME process. When the writer recorded
    // `procStart` (the engine's own daemon and Koda's own daemon both do) and this platform can read the live start
    // time, a different value means the number was recycled and the session is stale. A session without the key, or
    // a platform that cannot read it (or a value the platform refuses to report), keeps the previous alive-is-owner
    // rule — and never claims a match it did not check.
    if let Some(recorded) = session.proc_start.as_deref() {
        if let Some(live) = crate::identity::proc_start(session.pid) {
            if live != recorded {
                return Err(Reason::NoDaemon);
            }
        }
    }
    Ok(session)
}

/// AC-08/K-G: the pid of an ENGINE (jesscore, or any island daemon) that already runs on this island root,
/// read from its `session.json` through the same checks the client uses (ours, 0600, a live pid). `None` when
/// there is no session, it is stale or unsafe: then nothing owns the island and Koda may start its own daemon.
pub fn engine_session_pid(island_root: &Path) -> Option<u32> {
    read_session(&session_path(island_root)).ok().map(|s| s.pid)
}

#[cfg(target_os = "linux")]
fn unsafe_uid() -> u32 {
    std::fs::metadata("/proc/self").map(|m| m.uid()).unwrap_or(u32::MAX)
}
#[cfg(target_os = "macos")]
fn unsafe_uid() -> u32 {
    // SAFETY: getuid has no preconditions.
    unsafe { libc::getuid() }
}

#[cfg(target_os = "linux")]
fn pid_exists(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}
/// macOS has no /proc: signal 0 probes existence. EPERM means it exists (another user's process);
/// anything else, including a pid that does not fit a pid_t, means "no daemon".
#[cfg(target_os = "macos")]
fn pid_exists(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return false };
    if pid <= 0 { return false }
    // SAFETY: signal 0 sends nothing; it only checks the target.
    unsafe { libc::kill(pid, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
}

impl AgentConn {
    pub fn new(changed: impl Fn(Value) + Send + Sync + 'static) -> AgentConn {
        AgentConn::with_session_sink(changed, Arc::new(|_: &str| {}))
    }

    /// K2-13 (S20): a connection whose `telegram_session` reply is handed to `sink` (the keychain bridge).
    pub fn with_session_sink(changed: impl Fn(Value) + Send + Sync + 'static, sink: SessionSink) -> AgentConn {
        AgentConn {
            state: Arc::new(Mutex::new(ClientState::disconnected(Reason::NoDaemon))),
            writer: Arc::new(Mutex::new(None)),
            stop: Mutex::new(Arc::new(AtomicBool::new(false))),
            epoch: Arc::new(AtomicU64::new(0)),
            changed: Arc::new(changed),
            session_sink: sink,
            frame_tap: Arc::new(|_: &[Value]| {}),
        }
    }

    /// K3-09 M3 (S2b-2b-U2): a connection that also hands every burst to `tap` (see [`FrameTap`]).
    pub fn with_frame_tap(mut self, tap: FrameTap) -> AgentConn {
        self.frame_tap = tap;
        self
    }

    pub fn startup_failed(&self, reason: crate::daemonhost::StartupFailure) {
        let mut state = ClientState::disconnected(Reason::NoDaemon);
        state.note_startup_failure(reason);
        self.set(state);
    }

    pub fn view(&self) -> Value {
        serde_json::to_value(&*self.state.lock().expect("agent state lock")).unwrap_or(Value::Null)
    }

    fn set(&self, s: ClientState) {
        let view = serde_json::to_value(&s).unwrap_or(Value::Null);
        *self.state.lock().expect("agent state lock") = s;
        (self.changed)(view);
    }

    /// (Re)connect from the session file. Returns the resulting connection state name.
    pub fn connect(&self, island_root: &Path) {
        self.close();
        let session = match read_session(&session_path(island_root)) {
            Ok(s) => s,
            Err(reason) => return self.set(ClientState::disconnected(reason)),
        };
        let mut stream = match UnixStream::connect(&session.endpoint) {
            Ok(s) => s,
            Err(_) => return self.set(ClientState::disconnected(Reason::NoDaemon)),
        };
        let _ = stream.set_write_timeout(Some(HELLO_WAIT));
        if stream.write_all(session.hello().as_bytes()).is_err() {
            crate::failure::report("island", "agent-refused", crate::failure::Reason::AgentRefused, None);
            return self.set(ClientState::disconnected(Reason::Refused));
        }
        // the daemon answers `ready` — and may already follow it with state frames in the
        // SAME write. Every complete line after the handshake must reach the fold: the
        // pending ask registered on only 27/30 connects was lost exactly here. Oversized
        // or malformed lines are skipped (lenient), the connection stays up; only a
        // handshake whose FIRST frame is not `ready` is refused.
        let _ = stream.set_read_timeout(Some(HELLO_WAIT));
        let deadline = Instant::now() + HELLO_WAIT;
        let mut buf = FrameBuffer::default();
        let mut chunk = [0u8; 4096];
        let after_ready: Vec<Value>;
        loop {
            if Instant::now() >= deadline {
                crate::failure::report("island", "agent-no-answer", crate::failure::Reason::AgentNoAnswer, None);
                return self.set(ClientState::disconnected(Reason::Refused));
            }
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => {
                    crate::failure::report("island", "agent-no-answer", crate::failure::Reason::AgentNoAnswer, None);
                    return self.set(ClientState::disconnected(Reason::Refused));
                }
                Ok(n) => {
                    let (frames, _skipped) = buf.push_lenient(&chunk[..n]);
                    if frames.is_empty() {
                        continue; // only noise so far: keep waiting for the handshake
                    }
                    if frames[0].get("type").and_then(Value::as_str) != Some("ready") {
                        return self.set(ClientState::disconnected(Reason::Refused));
                    }
                    after_ready = frames;
                    // the `ready` frame itself folds too (its carried state): apply ignores it where there is nothing to fold
                    break;
                }
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        *self.stop.lock().expect("agent stop lock") = stop.clone();
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let reader = match stream.try_clone() {
            Ok(r) => r,
            Err(_) => return self.set(ClientState::disconnected(Reason::Lost)),
        };
        *self.writer.lock().expect("agent writer lock") = Some(stream);
        self.set(ClientState::connected());
        self.spawn_reader(reader, buf, after_ready, stop, self.epoch.clone(), epoch);
        let _ = self.send(&UiCommand::Refresh);
    }

    fn spawn_reader(&self, mut reader: UnixStream, mut buf: FrameBuffer, pending: Vec<Value>, stop: Arc<AtomicBool>, epochs: Arc<AtomicU64>, epoch: u64) {
        let (state, changed, writer, sink) = (self.state.clone(), self.changed.clone(), self.writer.clone(), self.session_sink.clone());
        let tap = self.frame_tap.clone();
        let _ = reader.set_read_timeout(Some(Duration::from_millis(500)));
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            // the handshake burst: frames that arrived in the same read as `ready`
            if !pending.is_empty() {
                // K3-09 M3 (S2b-2b-U2): the migration sees the burst BEFORE the fold takes the session out of it.
                tap(&pending);
                let (emit, session) = {
                    let mut st = state.lock().expect("agent state lock");
                    let before = serde_json::to_value(&*st).unwrap_or(Value::Null);
                    for f in &pending {
                        let _ = st.apply(f);
                    }
                    let after = serde_json::to_value(&*st).unwrap_or(Value::Null);
                    ((before != after).then_some(after), st.take_session())
                };
                // K2-13 S20: the keychain write happens BEFORE the view that says «connected» is published
                if let Some(session) = session {
                    sink(&session);
                }
                if let Some(view) = emit {
                    changed(view);
                }
            }
            loop {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        let (frames, skipped) = buf.push_lenient(&chunk[..n]);
                        if skipped > 0 {
                            // one log line per noisy read, never per byte: oversized and
                            // malformed lines were skipped, the connection stays up
                            crate::failure::report("island", "agent-frame-skipped", crate::failure::Reason::Manual, None);
                        }
                        if frames.is_empty() {
                            continue;
                        }
                        // K3-09 M3 (S2b-2b-U2): before the fold, same reason as the handshake burst.
                        tap(&frames);
                        // emit the view only when at least one complete frame CHANGED the
                        // state — bursts coalesce into one emission, idle reads into none
                        let (emit, session) = {
                            let mut st = state.lock().expect("agent state lock");
                            let before = serde_json::to_value(&*st).unwrap_or(Value::Null);
                            for f in &frames {
                                let _ = st.apply(f);
                            }
                            let after = serde_json::to_value(&*st).unwrap_or(Value::Null);
                            ((before != after).then_some(after), st.take_session())
                        };
                        // K2-13 S20: stored in the keychain BEFORE the «connected» view is published
                        if let Some(session) = session {
                            sink(&session);
                        }
                        if let Some(view) = emit {
                            changed(view);
                        }
                    }
                    Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                    Err(_) => break,
                }
            }
            if reader_may_finalize(&stop, &epochs, epoch) {
                *writer.lock().expect("agent writer lock") = None;
                crate::failure::report("island", "agent-lost", crate::failure::Reason::AgentLost, None);
                let lost = ClientState::disconnected(Reason::Lost);
                let view = serde_json::to_value(&lost).unwrap_or(Value::Null);
                *state.lock().expect("agent state lock") = lost;
                changed(view);
            }
        });
    }

    /// Send one validated command (local commands are handled by the caller).
    pub fn send(&self, cmd: &UiCommand) -> Result<(), CommandError> {
        let lines = match cmd {
            UiCommand::Refresh => cmd.refresh_lines(),
            UiCommand::View => return Ok(()),
            UiCommand::Account(_) => return Err(CommandError), // local store only, never daemon wire
            other => vec![other.line()],
        };
        let mut guard = self.writer.lock().expect("agent writer lock");
        let stream = guard.as_mut().ok_or(CommandError)?;
        for line in lines {
            if stream.write_all(line.as_bytes()).is_err() {
                return Err(CommandError);
            }
        }
        Ok(())
    }

    pub fn command(&self, payload: &Value) -> Result<Value, CommandError> {
        let cmd = parse_ui_command(payload)?;
        if matches!(cmd, UiCommand::View) {
            return Ok(self.view());
        }
        self.send(&cmd)?;
        Ok(self.view())
    }

    pub fn close(&self) {
        self.stop.lock().expect("agent stop lock").store(true, Ordering::SeqCst);
        if let Some(w) = self.writer.lock().expect("agent writer lock").take() {
            let _ = w.shutdown(std::net::Shutdown::Both);
        }
    }
}

impl Drop for AgentConn {
    fn drop(&mut self) {
        self.close();
    }
}

// ---- K2-05 T4 U2: the SECOND connection (the chat) --------------------------------

/// The island's chat connection: a SECOND connection to the same daemon endpoint
/// (the settings window keeps its own through `AgentConn`; the daemon allows 2
/// clients, PROTOCOL.md). It reuses the session.json / hello / reader-thread
/// machinery of [`AgentConn`] unchanged, but folds frames into [`ChatState`]
/// through its OWN callback, and sends only the closed chat command set
/// ([`ChatCommand`], window-gated at parse time).
pub struct ChatConn {
    state: Arc<Mutex<ChatState>>,
    writer: Arc<Mutex<Option<UnixStream>>>,
    /// The CURRENT connection's stop flag, replaced on every connect: an old reader
    /// keeps its own flag, which is never reset. Same contract as `AgentConn`.
    stop: Mutex<Arc<AtomicBool>>,
    /// Monotone connection generation: an old reader can never touch a newer connection.
    epoch: Arc<AtomicU64>,
    changed: Arc<dyn Fn(Value) + Send + Sync>,
    /// K3-09 M5e: where the engine's non-blocking notices go (the island's own fold). A no-op by default, so a
    /// connection created without the lane keeps exactly the behaviour it had.
    notice_hook: Hook,
}

impl ChatConn {
    pub fn new(changed: impl Fn(Value) + Send + Sync + 'static) -> ChatConn {
        ChatConn::with_notice_hook(changed, Arc::new(|_| {}))
    }

    /// K3-09 M5e: the same chat connection, plus the engine's NON-blocking agent notices (`notice` / `notice_cleared`,
    /// AC-07d). The lane rides THIS connection on purpose: it is the one Koda keeps up through its keeper, so a
    /// reconnect replays the engine's open notices instead of starting from a stale list.
    pub fn with_notice_hook(changed: impl Fn(Value) + Send + Sync + 'static, notice_hook: Hook) -> ChatConn {
        ChatConn {
            state: Arc::new(Mutex::new(ChatState::disconnected(Reason::NoDaemon))),
            writer: Arc::new(Mutex::new(None)),
            stop: Mutex::new(Arc::new(AtomicBool::new(false))),
            epoch: Arc::new(AtomicU64::new(0)),
            changed: Arc::new(changed),
            notice_hook,
        }
    }

    pub fn view(&self) -> Value {
        serde_json::to_value(&*self.state.lock().expect("chat state lock")).unwrap_or(Value::Null)
    }

    fn set(&self, s: ChatState) {
        let view = serde_json::to_value(&s).unwrap_or(Value::Null);
        *self.state.lock().expect("chat state lock") = s;
        (self.changed)(view);
    }

    /// (Re)connect from the session file: read session.json, connect the second
    /// socket, handshake, then fold `ready`-and-onward frames into the chat view.
    /// Same handshake discipline as `AgentConn::connect` (keep in sync): the burst
    /// after `ready` reaches the fold, oversized/malformed lines are skipped.
    pub fn connect(&self, island_root: &Path) {
        self.close();
        let session = match read_session(&session_path(island_root)) {
            Ok(s) => s,
            Err(reason) => return self.set(ChatState::disconnected(reason)),
        };
        let mut stream = match UnixStream::connect(&session.endpoint) {
            Ok(s) => s,
            Err(_) => return self.set(ChatState::disconnected(Reason::NoDaemon)),
        };
        let _ = stream.set_write_timeout(Some(HELLO_WAIT));
        // K3-09 M5e: the chat connection asks for the engine's non-blocking notices (`hello.caps`, AC-07d). The engine
        // answers with `ready.features.notices` (only when it has a notice source attached); an engine without the
        // feature ignores the key, so this line is safe against everything Koda can meet.
        if stream.write_all(session.hello_with_caps(&[CAP_NOTICES]).as_bytes()).is_err() {
            crate::failure::report("island", "agent-refused", crate::failure::Reason::AgentRefused, None);
            return self.set(ChatState::disconnected(Reason::Refused));
        }
        let _ = stream.set_read_timeout(Some(HELLO_WAIT));
        let deadline = Instant::now() + HELLO_WAIT;
        let mut buf = FrameBuffer::default();
        let mut chunk = [0u8; 4096];
        let after_ready: Vec<Value>;
        loop {
            if Instant::now() >= deadline {
                crate::failure::report("island", "agent-no-answer", crate::failure::Reason::AgentNoAnswer, None);
                return self.set(ChatState::disconnected(Reason::Refused));
            }
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => {
                    crate::failure::report("island", "agent-no-answer", crate::failure::Reason::AgentNoAnswer, None);
                    return self.set(ChatState::disconnected(Reason::Refused));
                }
                Ok(n) => {
                    let (frames, _skipped) = buf.push_lenient(&chunk[..n]);
                    if frames.is_empty() {
                        continue;
                    }
                    if frames[0].get("type").and_then(Value::as_str) != Some("ready") {
                        return self.set(ChatState::disconnected(Reason::Refused));
                    }
                    after_ready = frames;
                    // the `ready` frame itself folds too (its carried state): apply ignores it where there is nothing to fold
                    break;
                }
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        *self.stop.lock().expect("chat stop lock") = stop.clone();
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let reader = match stream.try_clone() {
            Ok(r) => r,
            Err(_) => return self.set(ChatState::disconnected(Reason::Lost)),
        };
        *self.writer.lock().expect("chat writer lock") = Some(stream);
        // K3-09 M5e: the negotiation FIRST (`ready.features.notices`) and then the new connection, BEFORE the burst of
        // the handshake reaches the fold: the replay that rides the same burst is folded by a lane that already knows it
        // may hold notices and that has dropped whatever the previous connection left behind. Both events carry this
        // connection's epoch, so a reader of a connection we just superseded can never feed the lane again.
        (self.notice_hook)(enginenotices::Event::Ready(&after_ready[0], epoch));
        (self.notice_hook)(enginenotices::Event::Connected(epoch));
        self.set(ChatState::connected());
        self.spawn_reader(reader, buf, after_ready, stop, self.epoch.clone(), epoch);
        // the late client asks for the newest history page and the agent status once
        // it has handshook (the `ready` state may already be stale)
        let _ = self.send_line(&ChatCommand::History.line());
        let _ = self.send_line(&ChatCommand::Status.line());
    }

    fn spawn_reader(&self, mut reader: UnixStream, mut buf: FrameBuffer, pending: Vec<Value>, stop: Arc<AtomicBool>, epochs: Arc<AtomicU64>, epoch: u64) {
        // The chat connection never receives a `telegram_session` (that frame is the reply to the connection that asked
        // for the login), so it has no session sink and its fold stays exactly as it was.
        let (state, changed, writer, notices) = (self.state.clone(), self.changed.clone(), self.writer.clone(), self.notice_hook.clone());
        let _ = reader.set_read_timeout(Some(Duration::from_millis(500)));
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            // the handshake burst: frames that arrived in the same read as `ready`
            if !pending.is_empty() {
                // K3-09 M5e: the Koda-only lane first (an engine notice is the island's, never the chat's)
                forward_notices(&notices, epoch, &stop, &epochs, &pending);
                // L3 (U2 re-verify): the fold bumps `ChatState::revision` only when the view
                // changed, so the emit decision is one integer comparison — the whole chat
                // state is serialized at most once per read, never twice.
                let emit = {
                    let mut st = state.lock().expect("chat state lock");
                    let before = st.revision();
                    for f in &pending {
                        st.apply(f);
                    }
                    (st.revision() != before).then(|| serde_json::to_value(&*st).unwrap_or(Value::Null))
                };
                if let Some(view) = emit {
                    changed(view);
                }
            }
            loop {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        let (frames, skipped) = buf.push_lenient(&chunk[..n]);
                        if skipped > 0 {
                            // one log line per noisy read, never per byte: oversized and
                            // malformed lines were skipped, the connection stays up
                            crate::failure::report("island", "agent-frame-skipped", crate::failure::Reason::Manual, None);
                        }
                        if frames.is_empty() {
                            continue;
                        }
                        // K3-09 M5e: the engine's notices go to the island's own lane (the chat fold ignores them)
                        forward_notices(&notices, epoch, &stop, &epochs, &frames);
                        // emit the view only when at least one complete frame CHANGED the
                        // state — bursts coalesce into one emission, idle reads into none.
                        // L3 (U2 re-verify): the change signal is `ChatState::revision`,
                        // bumped by every fold that changes the view; the whole state is
                        // serialized at most ONCE per read, only on an actual change.
                        let emit = {
                            let mut st = state.lock().expect("chat state lock");
                            let before = st.revision();
                            for f in &frames {
                                st.apply(f);
                            }
                            (st.revision() != before).then(|| serde_json::to_value(&*st).unwrap_or(Value::Null))
                        };
                        if let Some(view) = emit {
                            changed(view);
                        }
                    }
                    Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                    Err(_) => break,
                }
            }
            if reader_may_finalize(&stop, &epochs, epoch) {
                *writer.lock().expect("chat writer lock") = None;
                crate::failure::report("island", "agent-lost", crate::failure::Reason::AgentLost, None);
                let lost = ChatState::disconnected(Reason::Lost);
                let view = serde_json::to_value(&lost).unwrap_or(Value::Null);
                *state.lock().expect("chat state lock") = lost;
                changed(view);
            }
        });
    }

    fn send_line(&self, line: &str) -> Result<(), ChatCommandError> {
        let mut guard = self.writer.lock().expect("chat writer lock");
        let stream = guard.as_mut().ok_or(ChatCommandError)?;
        stream.write_all(line.as_bytes()).map_err(|_| ChatCommandError)
    }

    /// Parse one chat command for the given caller window (the gate lives in the
    /// parser: only the exact main island window may chat) and send its wire line.
    pub fn command(&self, caller: &str, payload: &Value) -> Result<Value, ChatCommandError> {
        let cmd = {
            let state = self.state.lock().expect("chat state lock");
            state.command(caller, payload)?
        };
        if self.send_line(&cmd.line()).is_err() {
            // U4b verifier F3: a line that never left is no answer: un-mark it (keep in sync)
            self.state.lock().expect("chat state lock").unsent(&cmd);
            return Err(ChatCommandError);
        }
        Ok(self.view())
    }

    pub fn close(&self) {
        self.stop.lock().expect("chat stop lock").store(true, Ordering::SeqCst);
        if let Some(w) = self.writer.lock().expect("chat writer lock").take() {
            let _ = w.shutdown(std::net::Shutdown::Both);
        }
    }
}

impl Drop for ChatConn {
    fn drop(&mut self) {
        self.close();
    }
}
