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
//! presence → restore with the gate armed → acknowledge IN MEMORY (this slice writes no ownership journal) → ask
//! presence AGAIN.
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
//! 1. **There is NO ownership journal in this slice.** [`Action::RecordRestoreAcknowledged`] is answered
//!    [`Event::JournalWritten(true)`] WITHOUT persisting anything: nothing to remember, and the next action is the
//!    presence question whose `proved:false` answer copies. It comes back WITH the retirement slice (R28 + keychain
//!    writer serialization); the deletion path also needs a proof this host never builds.
//! 2. **A `present:true` is never a proof here.** [`StatusAnswer::Present`] is fed with `proved:false` ALWAYS: the run
//!    COPIES — the keychain is kept, nothing is written and no marker exists. The keychain is never written, deleted or
//!    replaced, and the rotated session belongs to the engine (it persisted it itself). A presence with no ownership
//!    journal is a `session_conflict` (the closed code of «a session we cannot claim»).
//! 3. **The answer gate is armed by the send.** The restore line is written, [`RestoreAnswerGate::arm`] is called, and
//!    only the index it names becomes [`Event::RestoreAnswered`]; every other `telegram_status` of the burst is fed as
//!    [`Event::TelegramState`], which never advances a phase. A read that names no answer is a LOST answer
//!    (`restore_outcome(None)` = retryable `unavailable`), never a proof and never a recorded refusal.
//! 4. **One state write failure stops the run.** A corrupt or unreadable state file stops it BEFORE anything is sent
//!    (`Surface(failed)`, nothing touched); a failed save of the budget or of a refusal ends the run as `failed` (never
//!    a `RetryLater` promising a retry it could not remember), and a save is confirmed only when the directory step of
//!    the rename succeeded. A stale readable file after a failed directory step is HARMLESS here: it holds only a
//!    budget at worst one decrement behind, or a refusal already surfaced.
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
//! `{"version":1,"migrated":false,"retryBudget":3,"refused":null}`
//!
//! FOUR keys and no ownership: `migrated` is READ only (the retirement marker; never written `true` here),
//! `retryBudget` is the counter of the next attempt and `refused` the last non-retryable refusal. Parsing is STRICT and
//! hand-checked: the text must be an OBJECT with every key exactly ONCE (a positional array, a duplicate key and a
//! missing `refused` are all refused), with no unknown key (not even the older `restoreAcknowledged`/
//! `restoreFingerprint`/`restoreEntries`), and no other version, bad type, `refused` that is not a non-retryable engine
//! code, `retryBudget` outside `0..=3`, non-regular file, symlink, group/world-accessible file or unreadable one. A
//! failed read stops the run with `Surface(failed)`, nothing is touched and the unreadable file is never overwritten.
//!
//! POSIX enforces 0600 and the no-symlink/no-`O_NOFOLLOW` rules; on Windows there is no mode bit, so owner-only is the
//! profile ACL and the symlink/`create_new` checks are the only ones that apply (UNVERIFIED there: the permission and
//! atomic-rename semantics are only proven on Linux).

use crate::agentclient::{parse_secret_status, restore_line_with, restore_outcome, secret_status_answer, RestoreAnswerGate, SecretId};
use crate::secrets::StoreError;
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
        // The store is in scope HERE and nowhere else in this module: the port above is read-only, and with the name
        // local to this function a `write`/`delete` added to the executor cannot resolve without an explicit, visible
        // path (C1 — the retirement slice is what will need one, and it will need a decision with it).
        use crate::secrets::SecretStore;
        SecretStore::read(self, key)
    }
}

/// The persisted state of the one-time move for one island: the retry budget and a refusal a later run cannot fix
/// (while it is set the migration does not start; a later slice decides how a person clears it). `migrated` is READ from
/// the file — the marker of a finished retirement, never written `true` by this slice — and there is NO ownership
/// journal: without a deletion nothing consumes one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationState {
    pub migrated: bool,
    pub refused: Option<Code>,
    pub retry_budget: u8,
}

impl Default for MigrationState {
    fn default() -> MigrationState {
        MigrationState { migrated: false, refused: None, retry_budget: RETRY_BUDGET }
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
        // A state nobody can read is never replaced: `load` refuses it here, before anything is written.
        self.load()?;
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
                // Not durable, so not confirmed: `Err` and nothing is trusted. A stale readable file is HARMLESS here
                // (it holds only a budget or a refusal), which is why nothing is rolled back.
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

/// The same durability rule for the callers outside this module (K3-09 M6a-3's `window-mcp.json`): a rename into a
/// directory is durable only once that directory is synced.
pub(crate) fn sync_directory_now(dir: &std::path::Path) -> std::io::Result<()> {
    sync_directory(dir, 0)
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

/// The exact persisted text: the closed shape, four keys, nothing else.
fn state_text(state: &MigrationState) -> String {
    format!(
        "{{\"version\":1,\"migrated\":{},\"retryBudget\":{},\"refused\":{}}}",
        state.migrated,
        state.retry_budget,
        match state.refused {
            Some(code) => format!("\"{}\"", code.as_str()),
            None => "null".to_owned(),
        }
    )
}

/// The file, deserialised by the hand-written visitor below: an OBJECT with all four keys, each exactly ONCE, and the
/// closed readings (`version` 1, `retryBudget` in `0..=3`, `refused` a non-retryable engine code or null).
impl<'de> serde::Deserialize<'de> for MigrationState {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<MigrationState, D::Error> {
        deserializer.deserialize_map(RawVisitor)
    }
}

/// `visit_map` only: a POSITIONAL ARRAY cannot map to the fields (a derived visitor accepts a sequence, which is how
/// `[1,false,3,null]` could be read as a state). Inside the map an unknown key, a REPEATED key and a missing one are all
/// errors — `refused` included, because serde would default a missing `Option` to `None`.
struct RawVisitor;

impl<'de> serde::de::Visitor<'de> for RawVisitor {
    type Value = MigrationState;
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the migration state object")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<MigrationState, A::Error> {
        use serde::de::Error as _;
        let (mut version, mut migrated, mut retry_budget, mut refused, mut seen) = (None, None, None, None, 0u8);
        while let Some(key) = map.next_key::<String>()? {
            let bit = match key.as_str() {
                "version" => 1,
                "migrated" => 2,
                "retryBudget" => 4,
                "refused" => 8,
                _ => return Err(A::Error::custom("unknown key")),
            };
            let repeated = seen & bit != 0;
            seen |= bit;
            if repeated {
                return Err(A::Error::custom("duplicate key"));
            }
            match bit {
                1 => version = Some(map.next_value::<u64>()?),
                2 => migrated = Some(map.next_value::<bool>()?),
                4 => retry_budget = Some(map.next_value::<u64>()?),
                _ => refused = Some(map.next_value::<Option<String>>()?),
            }
        }
        let (Some(version), Some(migrated), Some(retry_budget), Some(refused)) = (version, migrated, retry_budget, refused) else {
            return Err(A::Error::custom("missing key"));
        };
        if version != 1 || retry_budget > RETRY_BUDGET as u64 {
            return Err(A::Error::custom("not a state this host wrote"));
        }
        let refused = match refused {
            None => None,
            Some(wire) => {
                let code = Code::from_wire(&wire).ok_or_else(|| A::Error::custom("unknown refusal"))?;
                // Only what `RecordRefused` may ever write: a code the ENGINE sends and no later run can fix. A
                // retryable code or one of the island's own readings would mean the file was not written by this host.
                if !code.engine_sent() || code.retryable() {
                    return Err(A::Error::custom("not a refusal"));
                }
                Some(code)
            }
        };
        Ok(MigrationState { migrated, refused, retry_budget: retry_budget as u8 })
    }
}

/// STRICT parse: every deviation is an error, never a default and never «migrated».
fn parse_state(text: &str) -> Result<MigrationState, StateError> {
    serde_json::from_str(text).map_err(|_| StateError)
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
    /// R29: a FRESH request id for the next ask, or `None` when the engine does not echo one. It is generated by the
    /// adapter (one place: `ConnEngine`) and never here, so the host only asks for it and hands it to the builder. A
    /// default of `None` keeps every other engine (and every fake) byte-identical to before R29.
    fn req_id(&mut self) -> Option<String> {
        None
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

/// What the host knows BEFORE the run, and therefore what the machine is GIVEN: the engine's reachability (README «The
/// peer that has no secret lane») and the Telegram state of this moment (R1-002). There is no default for either: a
/// caller that cannot read one of them does not run at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunInput {
    pub engine: EngineState,
    pub telegram: TelegramState,
}

/// Execute the migration once. An unreachable engine spends the budget, a peer without the lane surfaces `unavailable`,
/// and neither sends anything; a Telegram that is already `connected` takes the machine's own branch (no restore).
pub fn run_once(ports: &mut Ports<'_>, input: RunInput) -> Outcome {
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
        engine: input.engine,
        telegram: input.telegram,
        marker: state.migrated,
        // No ownership journal exists in this slice: the machine always starts ownerless.
        restore_acknowledged: false,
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
                    // Nothing is persisted: no ownership journal in this slice (the retirement slice brings it back).
                    // `true` is honest for what follows — the presence question, whose `proved:false` answer copies —
                    // and the deletion it could open needs a proof this host never builds.
                    events.push(Event::JournalWritten(true));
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
    // R29: the id the engine echoes this ask with — `None` once this connection proved the engine does not echo one.
    let req_id = ports.engine.req_id();
    let burst = ports.engine.ask(&id.status_line_with(req_id.as_deref()));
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
    // R29: the id the answer of THIS restore is echoed with, generated by the adapter (the probe's job is to know whether
    // this engine can echo at all).
    let req_id = ports.engine.req_id();
    let Some(line) = restore_line_with(triple.api_id(), triple.api_hash().reveal(), triple.session(), req_id.as_deref()) else {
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
