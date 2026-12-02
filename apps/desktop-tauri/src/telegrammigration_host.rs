//! K3-09 M3 (S2b-2a) — the HOST EXECUTOR of the pure Telegram migration: COPY-ONLY, with a READ-ONLY keychain.
//!
//! [`crate::telegrammigration`] is the DECISION: it is given what the host knows and answers with ordered [`Action`]s.
//! This module is the half that executes them, against three injected ports and with no global state:
//!
//! - the **keychain** ([`Keychain`]): READ-ONLY by type. The Telegram triple lives there and this executor can only read
//!   it — no write, no delete, no replace, so no run of this slice can mutate a credential;
//! - the **engine** ([`Engine`]): one request line in, the frames of the read that answers it out (or a timeout), plus
//!   the frames read while nothing was asked (observations);
//! - the **journal** ([`Journal`]): the per-island state file `<island>/telegram-migration.json` ([`FileState`]).
//!
//! The loop is the seam `apps/desktop-tauri/README.md` («The seam S2b (the host) must implement») describes: ask
//! presence → restore with the gate armed → persist the ownership journal and wait for its ack → ask presence AGAIN.
//! Every answer is fed back as exactly one [`Event`], and the machine decides what is next.
//!
//! ## Why copy-only (and why the keychain is read-only)
//!
//! The engine's R28 `stored.fp` proves what the ENGINE holds, and the OS keychain has no compare-and-swap: a retirement
//! cannot be made safe against another writer from here. So this executor NEVER claims a proof
//! (`StatusAnswer::Present { proved: false }`, always) and never mutates a keychain entry; the machine keeps the
//! deletion capability ([`Action::DeleteKeychainEntries`], [`Action::WriteMarker`]), unreachable in production until
//! R28 AND a serialization story for keychain writers exist. Retiring the keychain copy is a LATER slice.
//!
//! ## Rules this module enforces (each one has a test and a mutation)
//!
//! 1. **The journal is on disk before the question that follows it.** [`Action::RecordRestoreAcknowledged`] writes the
//!    state file synchronously and only then feeds [`Event::JournalWritten(true)`]; a failed (or unconfirmed) write is
//!    `false` and the machine ends the run with `failed`. The in-memory state is not updated on a failed write, so a
//!    later `RetryLater`/`RecordRefused` save cannot carry an unconfirmed flag to disk.
//! 2. **A `present:true` is never a proof here.** [`StatusAnswer::Present`] is fed with `proved:false` ALWAYS: under a
//!    durable journal the run COPIES — the keychain is kept, nothing is written and no marker exists. The keychain is
//!    never written, deleted or replaced, and the rotated session belongs to the engine (it persisted it itself).
//! 3. **The answer gate is armed by the send.** The restore line is written, [`RestoreAnswerGate::arm`] is called, and
//!    only the index it names becomes [`Event::RestoreAnswered`]; every other `telegram_status` of the burst is fed as
//!    [`Event::TelegramState`], which never advances a phase. A read that names no answer is a LOST answer
//!    (`restore_outcome(None)` = retryable `unavailable`), never a proof and never a recorded refusal.
//! 4. **One journal write failure stops the run.** A corrupt or unreadable state file stops it BEFORE anything is
//!    sent (`Surface(failed)`, nothing touched); a write that fails feeds `false` and the machine ends it, and a save is
//!    confirmed only when the directory step of the rename succeeded (a failed first one is unlinked, never left to be
//!    trusted).
//! 5. **Never twice in one process.** [`Once`] is the guard: the second call answers [`Outcome::AlreadyRan`] before it
//!    can touch a port. It is injected so the test can prove it, and because it lives for the process' life a
//!    `RetryLater` is retried by the NEXT start of the app (or an explicit new guard owned by S2b-2b), never inside the
//!    same process.
//! 6. **No credential in any `Debug`.** The session only travels inside [`Keychain`] reads and the restore line; nothing
//!    in [`Outcome`], [`MigrationState`] or this module's log-less path prints it.
//! 7. **A marked island is done before the keychain is read.** A `migrated:true` journal answers `Nothing` even when the
//!    keychain cannot be read at all.
//!
//! ## The state file
//!
//! `<island>/telegram-migration.json`, 0600, written atomically (temp in the same directory, `sync_all`, `rename`,
//! and the directory `sync_all`), at most [`STATE_MAX_BYTES`]:
//!
//! `{"version":1,"migrated":false,"restoreAcknowledged":false,"refused":null,"retryBudget":3}`
//!
//! `restoreAcknowledged` means a restore of OUR triple was sent and the engine answered; `migrated` is the marker of a
//! finished retirement and is NOT written by this slice (the field stays for the later one). Parsing is STRICT: an
//! unknown key, a missing key, another version, a bad type, a `refused` that is not a non-retryable code the engine can
//! send, a `retryBudget` outside `0..=3`, a non-regular file, a symlink, a group/world-accessible file or an unreadable
//! one are all a FAILED read — never «migrated», never a guess. A failed read stops the run with `Surface(failed)` and
//! nothing is touched (and the unreadable file is never overwritten).
//!
//! POSIX enforces 0600 and the no-symlink/no-`O_NOFOLLOW` rules; on Windows there is no mode bit, so owner-only is the
//! profile ACL and the symlink/`create_new` checks are the only ones that apply (UNVERIFIED there: the permission and
//! atomic-rename semantics are only proven on Linux).

use crate::agentclient::{parse_secret_status, restore_line, restore_outcome, secret_status_answer, RestoreAnswerGate, SecretId};
use crate::secrets::{SecretStore, StoreError};
use crate::telegrammigration::{
    Action, Code, Context, DeleteReport, EngineState, Event, KeychainState, Migration, StatusAnswer, TelegramState, Triple,
    KEYCHAIN_ENTRIES, RETRY_BUDGET,
};
use serde_json::Value;

#[cfg(test)]
#[path = "telegrammigration_host_tests.rs"]
mod tests;

#[cfg(test)]
thread_local! { static DIR_FAILURE: std::cell::Cell<u8> = std::cell::Cell::new(0); }
/// Test seam: the next save fails while opening (`1`) or syncing (`2`) the containing directory.
#[cfg(test)]
pub fn fail_dir(kind: u8) { DIR_FAILURE.with(|cell| cell.set(kind)); }

/// The one file this executor keeps per island.
pub const STATE_FILE: &str = "telegram-migration.json";
/// Its hard bound: the state is five fields and nothing else is read.
pub const STATE_MAX_BYTES: usize = 4096;

/// What the executor may do with the keychain: READ it, and nothing else. The port has no write/delete, so the type
/// makes a credential mutation impossible in this slice (the retirement is a later one). Production wires the real
/// `secrets::Keychain`; tests wire a fake that records every attempt (and would panic) as a tripwire.
pub trait Keychain {
    fn read(&self, key: &str) -> Result<Option<String>, StoreError>;
}

impl Keychain for crate::secrets::Keychain {
    fn read(&self, key: &str) -> Result<Option<String>, StoreError> {
        SecretStore::read(self, key)
    }
}

/// The persisted state of the one-time move for one island. `refused` is a refusal a later run cannot fix; while it is
/// set the migration does not start (a later slice decides how a person clears it). `restore_acknowledged` is the
/// ownership journal of a restore the engine answered, and `migrated` is the marker of a finished retirement (not
/// written by this slice).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationState {
    pub migrated: bool,
    pub restore_acknowledged: bool,
    pub refused: Option<Code>,
    pub retry_budget: u8,
}

impl Default for MigrationState {
    fn default() -> MigrationState {
        MigrationState { migrated: false, restore_acknowledged: false, refused: None, retry_budget: RETRY_BUDGET }
    }
}

/// The state file could not be read or written. No text: the path and any platform message stay out of the answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StateError;

/// The [`Journal`] port failed. A closed unit, exactly like [`StateError`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JournalError;

/// The per-island state file. Production wiring hands it the island directory; tests hand it a private temp dir.
#[derive(Debug)]
pub struct FileState {
    dir: std::path::PathBuf,
}

impl FileState {
    pub fn new(dir: impl Into<std::path::PathBuf>) -> FileState {
        FileState { dir: dir.into() }
    }
    pub fn path(&self) -> std::path::PathBuf {
        self.dir.join(STATE_FILE)
    }

    /// `Ok(None)` for a genuinely absent file (a first run). Every other deviation is [`StateError`]: this is the
    /// read that may never guess, because «migrated:true» is what stops the migration for ever.
    pub fn load(&self) -> Result<Option<MigrationState>, StateError> {
        use std::io::Read;
        let path = self.path();
        // Distinguish an absent file from a dangling symlink, and never block on a FIFO.
        match std::fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(StateError),
            Ok(meta) if !meta.is_file() => return Err(StateError),
            Ok(_) => {}
        }
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.open(&path).map_err(|_| StateError)?;
        let meta = file.metadata().map_err(|_| StateError)?;
        if !meta.is_file() || meta.len() > STATE_MAX_BYTES as u64 {
            return Err(StateError);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // SAFETY: getuid() has no preconditions and cannot fail.
            if meta.uid() != unsafe { libc::getuid() } || meta.mode() & 0o077 != 0 {
                return Err(StateError);
            }
        }
        let mut bytes = Vec::new();
        file.take(STATE_MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| StateError)?;
        if bytes.len() > STATE_MAX_BYTES {
            return Err(StateError);
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| StateError)?;
        parse_state(text).map(Some)
    }

    /// Write the state atomically, 0600, into a private directory that MUST already exist (the island does; nothing is
    /// created here). A state nobody can read is NEVER replaced (the run that found it stops first; this is the second
    /// lock, the same rule the specialists store follows).
    pub fn save(&mut self, state: &MigrationState) -> Result<(), StateError> {
        // Whether a state already existed decides what an UNCONFIRMED save may do (see the unix branch below), and the
        // bytes it held are what a failed directory step must put back: the state file is ≤ [`STATE_MAX_BYTES`].
        #[cfg_attr(not(unix), allow(unused_variables))]
        let previous = self.load()?.is_some().then(|| std::fs::read(self.path()).ok()).flatten();
        let text = state_text(state);
        if text.len() > STATE_MAX_BYTES {
            return Err(StateError);
        }
        let meta = std::fs::symlink_metadata(&self.dir).map_err(|_| StateError)?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(StateError);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // SAFETY: getuid() has no preconditions and cannot fail.
            if meta.uid() != unsafe { libc::getuid() } || meta.mode() & 0o022 != 0 {
                return Err(StateError);
            }
        }
        let tmp = self.dir.join(format!(".{STATE_FILE}.{}.tmp", std::process::id()));
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW);
            let mut file = options.open(&tmp).map_err(|_| StateError)?;
            let written = file.write_all(text.as_bytes()).and_then(|()| file.sync_all());
            drop(file);
            if written.is_err() {
                let _ = std::fs::remove_file(&tmp);
                return Err(StateError);
            }
            // A planted/leftover temp name is never truncated (create_new above), and a symlink target is never written.
            if std::fs::rename(&tmp, self.path()).is_err() {
                let _ = std::fs::remove_file(&tmp);
                return Err(StateError);
            }
            let _ = tmp;
            // The rename is durable only when the directory is: an open or a sync that fails here is an ERROR, never an
            // acknowledgement (the caller feeds `JournalWritten(false)` and the machine ends the run).
            #[cfg(test)]
            let dir_failure = DIR_FAILURE.with(|cell| cell.replace(0));
            #[cfg(not(test))]
            let dir_failure = 0u8;
            if sync_directory(&self.dir, dir_failure).is_err() {
                // An UNCONFIRMED save never leaves a journal a later run would trust: the PREVIOUS bytes go back through
                // the same atomic path, and with no previous state the file is removed. Only a CONFIRMED journal may
                // establish ownership, so a `restoreAcknowledged:true` nobody confirmed must not survive the failure.
                match &previous {
                    Some(bytes) => {
                        let _ = restore_previous(&self.dir, bytes);
                    }
                    None => {
                        let _ = std::fs::remove_file(self.path());
                    }
                }
                return Err(StateError);
            }
            Ok(())
        }
        #[cfg(not(unix))]
        {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|_| StateError)?;
            let written = file.write_all(text.as_bytes()).and_then(|()| file.sync_all());
            drop(file); // Windows cannot rename a file that is still open
            if written.is_err() {
                let _ = std::fs::remove_file(&tmp);
                return Err(StateError);
            }
            // Windows has no mode bits: owner-only is the profile ACL, and the file is a fresh `create_new`.
            if std::fs::rename(&tmp, self.path()).is_err() {
                let _ = std::fs::remove_file(&tmp);
                return Err(StateError);
            }
            Ok(())
        }
    }
}

/// Put back the bytes of the state a failed directory step replaced. BEST EFFORT, and deliberately without the failure
/// seam: this repairs a failure already reported, it does not confirm a new write.
fn restore_previous(dir: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = dir.join(format!(".{STATE_FILE}.{}.restore", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file); // Windows cannot rename a file that is still open
    std::fs::rename(&tmp, dir.join(STATE_FILE))?;
    let _ = sync_directory(dir, 0);
    Ok(())
}

/// Open the directory and `sync_all` it, so the rename is durable (`injected` is the test seam: 1 = open, 2 = sync).
fn sync_directory(dir: &std::path::Path, injected: u8) -> std::io::Result<()> {
    if injected == 1 {
        return Err(std::io::Error::from(std::io::ErrorKind::Other));
    }
    std::fs::File::open(dir)?.sync_all()?;
    if injected == 2 {
        return Err(std::io::Error::from(std::io::ErrorKind::Other));
    }
    Ok(())
}

/// The exact persisted text: the closed shape, five keys, nothing else.
fn state_text(state: &MigrationState) -> String {
    format!(
        "{{\"version\":1,\"migrated\":{},\"restoreAcknowledged\":{},\"refused\":{},\"retryBudget\":{}}}",
        state.migrated,
        state.restore_acknowledged,
        match state.refused {
            Some(code) => format!("\"{}\"", code.as_str()),
            None => "null".to_owned(),
        },
        state.retry_budget
    )
}

/// STRICT parse: every deviation is an error, never a default and never «migrated».
/// The file's closed shape, so `serde` enforces it: `deny_unknown_fields` refuses an unknown key, a missing one and a
/// wrong type, and serde's generated visitor refuses a DUPLICATE key (a `serde_json::Value` would silently keep the last
/// one, so `{"migrated":false,"migrated":true}` could read as «migrated»).
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RawState {
    version: u64,
    migrated: bool,
    #[serde(rename = "restoreAcknowledged")]
    restore_acknowledged: bool,
    refused: Option<String>,
    #[serde(rename = "retryBudget")]
    retry_budget: u64,
}

fn parse_state(text: &str) -> Result<MigrationState, StateError> {
    let raw: RawState = serde_json::from_str(text).map_err(|_| StateError)?;
    if raw.version != 1 || raw.retry_budget > RETRY_BUDGET as u64 {
        return Err(StateError);
    }
    let refused = match raw.refused {
        None => None,
        Some(wire) => {
            let code = Code::from_wire(&wire).ok_or(StateError)?;
            // Only what `RecordRefused` may ever write: a code the ENGINE sends and no later run can fix. A retryable
            // code or the island's own readings there would mean the file was not written by this host.
            if !code.engine_sent() || code.retryable() {
                return Err(StateError);
            }
            Some(code)
        }
    };
    Ok(MigrationState { migrated: raw.migrated, restore_acknowledged: raw.restore_acknowledged, refused, retry_budget: raw.retry_budget as u8 })
}

/// The journal port: the state file, or a fake in tests. A `save` is SYNCHRONOUS and `Ok` IS the confirmation the machine
/// waits for: a caller that cannot confirm the write within its own timeout must answer an error, which the executor
/// feeds as `Event::JournalWritten(false)`.
pub trait Journal {
    fn load(&self) -> Result<Option<MigrationState>, JournalError>;
    fn save(&mut self, state: &MigrationState) -> Result<(), JournalError>;
}

impl Journal for FileState {
    fn load(&self) -> Result<Option<MigrationState>, JournalError> {
        FileState::load(self).map_err(|_| JournalError)
    }
    fn save(&mut self, state: &MigrationState) -> Result<(), JournalError> {
        FileState::save(self, state).map_err(|_| JournalError)
    }
}

/// The engine port: one request line and the frames of the read that answers it. `None` is a timeout (a lost answer),
/// never an empty answer. Frames read while nothing was asked are [`Engine::broadcasts`], which may only ever become
/// observations.
pub trait Engine {
    fn ask(&mut self, line: &str) -> Option<Vec<Value>>;
    fn broadcasts(&mut self) -> Vec<Value> {
        Vec::new()
    }
}

/// «One migration per process»: the injected [`Once`]-like guard. The second [`run_once`] never reaches a port.
#[derive(Debug, Default)]
pub struct Once(std::sync::atomic::AtomicBool);

impl Once {
    pub fn new() -> Once {
        Once::default()
    }
    /// `true` only for the first caller of this process (`SeqCst`, so the claim is a real barrier).
    pub fn claim(&self) -> bool {
        !self.0.swap(true, std::sync::atomic::Ordering::SeqCst)
    }
}

/// What one run leaves for the host to show. Closed: no value, no free text, one reading per run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing to do, now or ever (the marker, or nothing to migrate).
    Nothing,
    /// `present:true` under a durable journal: the keychain is KEPT and nothing is written. Retiring that copy is a
    /// later slice (R28 plus a serialization story for keychain writers).
    CopyOnly,
    /// A transient condition: try again later. The budget was persisted (best effort) and the code the machine
    /// surfaced on the way is carried along when there was one (a retryable restore refusal).
    RetryLater { retries_left: u8, code: Option<Code> },
    /// One closed code for the person and the log.
    Surface(Code),
    /// A refusal a previous run recorded: the migration did not start (a person clears it, DEUDA-0.3).
    Refused(Code),
    /// This process already ran the migration.
    AlreadyRan,
}

/// The ports, injected. `keychain` is the only one the executor reads without asking the machine, and it is READ-ONLY.
pub struct Ports<'a> {
    pub keychain: &'a dyn Keychain,
    pub engine: &'a mut dyn Engine,
    pub journal: &'a mut dyn Journal,
    pub once: &'a Once,
}

/// Execute the migration once. `engine` is the host-judged state of the peer (README «The peer that has no secret
/// lane»): an unreachable engine spends the budget, a peer without the lane surfaces `unavailable`, and neither sends
/// anything.
pub fn run_once(ports: &mut Ports<'_>, engine: EngineState) -> Outcome {
    if !ports.once.claim() {
        return Outcome::AlreadyRan;
    }
    // A state nobody can read stops the run BEFORE anything is sent: the file may not guess and neither may we.
    let mut state = match ports.journal.load() {
        Ok(Some(state)) => state,
        Ok(None) => MigrationState::default(),
        Err(JournalError) => return Outcome::Surface(Code::Failed),
    };
    // README seam 1: a recorded refusal means the migration does not start at all.
    if let Some(code) = state.refused {
        return Outcome::Refused(code);
    }
    // A marker already written means there is nothing left to do: answer BEFORE touching the keychain, so a marked
    // island whose keychain cannot be read is `Nothing`, never `unavailable`.
    if state.migrated {
        return Outcome::Nothing;
    }
    let keychain = match keychain_state(ports.keychain) {
        Ok(keychain) => keychain,
        // No keychain, no migration: the credential stays wherever it is and nothing is invented for it.
        Err(_) => return Outcome::Surface(Code::Unavailable),
    };
    let ctx = Context {
        keychain,
        engine,
        telegram: TelegramState::Disconnected,
        marker: state.migrated,
        restore_acknowledged: state.restore_acknowledged,
        retry_budget: state.retry_budget,
    };
    let mut migration = Migration::new();
    let mut gate = RestoreAnswerGate::new();
    let mut copy_only = false;
    let mut unpersisted = false;
    let mut decision = migration.plan(&ctx);
    loop {
        // Frames read while nothing was asked are observations and nothing else: they may never answer a restore.
        for frame in ports.engine.broadcasts() {
            if let Some(telegram) = observed_state(&frame) {
                let _ = migration.observe(Event::TelegramState(telegram));
            }
        }
        let mut surfaced: Option<Code> = None;
        let mut events: Vec<Event> = Vec::new();
        for action in decision {
            match action {
                Action::Nothing => return terminal(copy_only),
                // The machine answers one decision with exactly one code; the actions of that decision still run, so
                // `RecordRefused`/`RetryLater` of the same decision are honoured before the run ends.
                Action::Surface(code) => surfaced = Some(code),
                Action::RecordRefused(code) => {
                    // Persist, then adopt: a save that failed never leaves the refusal in memory for a later write.
                    let next = MigrationState { refused: Some(code), ..state.clone() };
                    // A refusal nobody could write down is not recorded: the run must not claim it is (rule 4).
                    unpersisted = ports.journal.save(&next).is_err();
                    if !unpersisted {
                        state = next;
                    }
                }
                Action::RetryLater => {
                    // A budget nobody could persist is NOT counted: with an unwritable state the next launch would
                    // resend for ever, so the persistence failure ends the retry loop as `failed` (rule 4).
                    let next = MigrationState { retry_budget: migration.retries_left(), ..state.clone() };
                    if ports.journal.save(&next).is_err() {
                        return Outcome::Surface(Code::Failed);
                    }
                    return Outcome::RetryLater { retries_left: next.retry_budget, code: surfaced.take() };
                }
                Action::AskSecretStatus => events.extend(ask_presence(ports, &migration, &mut copy_only)),
                Action::SendRestore(triple) => events.extend(send_restore(ports, &mut gate, triple)),
                Action::StoreRotatedSession(_session) => {
                    // The rotated session is the ENGINE's: it persisted it in its own store before replying. The host
                    // writes nothing — the keychain copy stays as it is, untouched — and this answers the well-formed
                    // `telegram_session` the gate named.
                    events.push(Event::RotatedSessionStored(true));
                }
                Action::RecordRestoreAcknowledged => {
                    // PERSIST, then ack; adoption only on success, so a failed write cannot be carried to disk by a
                    // later save of the same run.
                    let next = MigrationState { restore_acknowledged: true, ..state.clone() };
                    let ok = ports.journal.save(&next).is_ok();
                    if ok {
                        state = next;
                    }
                    events.push(Event::JournalWritten(ok));
                }
                // DEFENSIVE: with `proved:false` the machine never asks for either of these, and the keychain is
                // READ-ONLY here. If it ever asks, the request is answered as not done and the machine ends the run
                // with `failed` (see [`unreachable`], which is pure so a test can prove the mapping).
                Action::DeleteKeychainEntries | Action::WriteMarker => events.extend(unreachable(&action)),
            }
        }
        if let Some(code) = surfaced {
            return Outcome::Surface(if unpersisted { Code::Failed } else { code });
        }
        if events.is_empty() {
            return terminal(copy_only);
        }
        let mut next = Vec::new();
        for event in events {
            next.extend(migration.observe(event));
        }
        if next.is_empty() {
            return terminal(copy_only);
        }
        decision = next;
    }
}

/// The answer to a request this slice must never honour: nothing deleted, no marker written. Pure, so its mapping can
/// be asserted without the proof the executor can never build.
fn unreachable(action: &Action) -> Option<Event> {
    match action {
        Action::DeleteKeychainEntries => Some(Event::KeychainDeleted(DeleteReport::all(false))),
        Action::WriteMarker => Some(Event::MarkerWritten(false)),
        _ => None,
    }
}

fn terminal(copy_only: bool) -> Outcome {
    if copy_only {
        Outcome::CopyOnly
    } else {
        Outcome::Nothing
    }
}

/// The one presence question of a run: one request, one burst, one answer. Frames of the burst that are not the answer
/// are observations. A `present:true` is NEVER a proof here: the executor cannot delete, so it claims none.
fn ask_presence(ports: &mut Ports<'_>, migration: &Migration, copy_only: &mut bool) -> Vec<Event> {
    let id = SecretId::telegram_session();
    let burst = ports.engine.ask(&id.status_line());
    let reply = burst.as_deref().and_then(|frames| status_reply(frames, &id));
    let answer = match secret_status_answer(&id, reply) {
        StatusAnswer::Present { .. } => {
            if migration.ownership_established() {
                *copy_only = true;
            }
            StatusAnswer::Present { proved: false }
        }
        other => other,
    };
    let mut events = burst.as_deref().map(observations).unwrap_or_default();
    events.push(Event::SecretStatus(answer));
    events
}

/// The restore: write the line, arm the gate AFTER it, and feed only what the gate names as the answer.
fn send_restore(ports: &mut Ports<'_>, gate: &mut RestoreAnswerGate, triple: Triple) -> Vec<Event> {
    let Some(line) = restore_line(triple.api_id(), triple.api_hash().reveal(), triple.session()) else {
        // Off-contract cannot happen (`Triple` validates), and it is a lost answer if it ever does.
        return vec![Event::RestoreAnswered(restore_outcome(None))];
    };
    match ports.engine.ask(&line) {
        Some(frames) => {
            gate.arm();
            let picked = gate.offer(&frames);
            let mut events: Vec<Event> = frames
                .iter()
                .enumerate()
                .filter(|(index, _)| Some(*index) != picked)
                .filter_map(|(_, frame)| observed_state(frame).map(Event::TelegramState))
                .collect();
            events.push(Event::RestoreAnswered(restore_outcome(picked.map(|index| &frames[index]))));
            events
        }
        // A lost answer is retryable: never a proof, never a recorded refusal.
        None => vec![Event::RestoreAnswered(restore_outcome(None))],
    }
}

/// The reply of a presence burst: a `secret_status` about OUR id first (another secret's reply is not ours), then a
/// closed error, then whatever came (which maps to `Unknown`). `None` only when the burst is empty.
fn status_reply<'a>(frames: &'a [Value], id: &SecretId) -> Option<&'a Value> {
    frames
        .iter()
        .find(|frame| parse_secret_status(frame, id).is_some())
        .or_else(|| frames.iter().find(|frame| frame.get("type").and_then(Value::as_str) == Some("error")))
        .or_else(|| frames.first())
}

/// Every `telegram_status` of a read, in arrival order, as the observations they are.
fn observations(frames: &[Value]) -> Vec<Event> {
    frames.iter().filter_map(|frame| observed_state(frame).map(Event::TelegramState)).collect()
}

fn observed_state(frame: &Value) -> Option<TelegramState> {
    if frame.get("type").and_then(Value::as_str) != Some("telegram_status") {
        return None;
    }
    match frame.get("state").and_then(Value::as_str)? {
        "disconnected" => Some(TelegramState::Disconnected),
        "awaiting_code" => Some(TelegramState::AwaitingCode),
        "awaiting_password" => Some(TelegramState::AwaitingPassword),
        "connected" => Some(TelegramState::Connected),
        _ => None,
    }
}

/// What the keychain holds, for the plan: all three on-contract, some of them (or off-contract), or none. A read that
/// fails is an error, never `Absent` (a lost read says nothing about the keychain).
fn keychain_state(store: &dyn Keychain) -> Result<KeychainState, StoreError> {
    let mut values: [Option<String>; 3] = std::array::from_fn(|_| None);
    for (value, key) in values.iter_mut().zip(KEYCHAIN_ENTRIES) {
        *value = store.read(key)?;
    }
    if let (Some(api_id), Some(api_hash), Some(session)) = (&values[0], &values[1], &values[2]) {
        if let Some(triple) = api_id.parse::<u64>().ok().and_then(|api_id| Triple::new(api_id, api_hash, session)) {
            return Ok(KeychainState::Complete(triple));
        }
    }
    let any = values.iter().any(|value| value.as_ref().is_some_and(|value| !value.is_empty()));
    Ok(if any { KeychainState::Partial } else { KeychainState::Absent })
}
