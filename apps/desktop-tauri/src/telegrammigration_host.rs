//! K3-09 M3 (S2b-2a) — the HOST EXECUTOR of the pure Telegram migration.
//!
//! [`crate::telegrammigration`] is the DECISION: it is given what the host knows and answers with ordered [`Action`]s.
//! This module is the half that executes them, against three injected ports and with no global state:
//!
//! - the **keychain** ([`secrets::SecretStore`]): the Telegram triple lives there, and this is the only module that
//!   reads it, replaces a rotated session and deletes the three entries (S2b-2b is what calls [`run_once`] with the
//!   real `secrets::Keychain`; nothing here touches one);
//! - the **engine** ([`Engine`]): one request line in, the frames of the read that answers it out (or a timeout), plus
//!   the frames read while nothing was asked (observations);
//! - the **journal** ([`Journal`]): the per-island state file `<island>/telegram-migration.json` ([`FileState`]).
//!
//! The loop is the seam `apps/desktop-tauri/README.md` («The seam S2b (the host) must implement») describes, in order:
//! ask presence → restore with the gate armed → persist the ownership journal and wait for its ack → ask presence
//! AGAIN → delete → marker. Every answer is fed back as exactly one [`Event`], and the machine decides what is next.
//!
//! ## Rules this module enforces (each one has a test and a mutation)
//!
//! 1. **The journal is on disk before the question that can delete.** [`Action::RecordRestoreAcknowledged`] writes the
//!    state file synchronously and only then feeds [`Event::JournalWritten(true)`]; a failed (or unconfirmed) write is
//!    `false`, the machine ends the run with `failed` and nothing is deleted. The in-memory state is not updated on a
//!    failed write, so a later `RetryLater`/`RecordRefused` save cannot carry an unconfirmed flag to disk.
//! 2. **The ownership proof is the JOURNALLED fingerprint, compared with the fresh answer.** When the restore is
//!    acknowledged, the state file gains `restoreFingerprint`: the R28 fingerprint of the triple WE sent (after a
//!    rotation, of the rotated session we stored), in the SAME atomic write as `restoreAcknowledged:true`. A
//!    `present:true` is upgraded to `StatusAnswer::Present { proved }` only by [`presence_proved`], and only from the
//!    reply to the presence question THIS executor just asked: `stored.fp` must equal the JOURNALLED fingerprint. The
//!    CURRENT keychain is never consulted FOR THE PROOF — after a halfway delete or a crash before the marker it is
//!    partial or empty, and the journalled proof is what lets that next run delete the leftovers. No fingerprint (today's
//!    engine: R28 is not shipped), a malformed one or a mismatching one means `proved:false`: the run COPIES — keychain
//!    kept, no marker. A run with no journal (never restored by us) has no fingerprint and therefore never a proof. A
//!    run whose journal was already durable (a previous run, or a crash after the write) asks exactly ONE presence
//!    question and that question IS its fresh one: the fingerprint — not the position of the ask — is what makes the
//!    answer a proof, so that run converges.
//! 3. **The answer gate is armed by the send.** The restore line is written, [`RestoreAnswerGate::arm`] is called, and
//!    only the index it names becomes [`Event::RestoreAnswered`]; every other `telegram_status` of the burst is fed as
//!    [`Event::TelegramState`], which never advances a phase. A read that names no answer is a LOST answer
//!    (`restore_outcome(None)` = retryable `unavailable`), never a proof and never a recorded refusal.
//! 4. **One journal/marker write failure stops the run.** A corrupt or unreadable state file stops it BEFORE anything is
//!    sent (`Surface(failed)`, nothing touched); a write that fails feeds `false` and the machine ends it, and a save is
//!    confirmed only when the directory step of the rename succeeded.
//! 5. **Never twice in one process.** [`Once`] is the guard: the second call answers [`Outcome::AlreadyRan`] before it
//!    can touch a port. It is injected so the test can prove it.
//! 6. **No credential in any `Debug`.** The session only travels inside [`secrets::SecretStore`] calls and the restore
//!    line; nothing in [`Outcome`], [`MigrationState`] or this module's log-less path prints it.
//! 7. **The keychain is only touched while it is still ours.** The rotated session is written COMPARE-BEFORE-WRITE against
//!    the triple WE sent, and every retirement re-reads its entry immediately before deleting it (the snapshot is a first
//!    gate, never the last word): a replacement that lands meanwhile is kept, and the run fails with nothing deleted.
//!
//! ## The state file
//!
//! `<island>/telegram-migration.json`, 0600, written atomically (temp in the same directory, `sync_all`, `rename`,
//! and the directory `sync_all`), at most [`STATE_MAX_BYTES`]:
//!
//! `{"version":1,"migrated":false,"restoreAcknowledged":false,"restoreFingerprint":null,"restoreEntries":null,"refused":null,"retryBudget":3}`
//!
//! `restoreFingerprint` is `null` until a restore of OUR triple was acknowledged, and then the 32 lowercase hex R28
//! fingerprint of that triple, written TOGETHER with `restoreEntries` (see [`MigrationState::restore_entries`]): any
//! of them alone is corrupt.
//!
//! Parsing is STRICT: an unknown key, a missing key, another version, a bad type, a `refused` that is not a
//! non-retryable code the engine can send, a `retryBudget` outside `0..=3`, a fingerprint that is not `null`/32
//! lowercase hex, the acknowledgement/fingerprint pair disagreeing, a non-regular file, a symlink, a group/world-accessible
//! file or an unreadable one are all a FAILED read — never «migrated», never a guess. A failed read stops the run with
//! `Surface(failed)` and nothing is touched (and the unreadable file is never overwritten).
//!
//! POSIX enforces 0600 and the no-symlink/no-`O_NOFOLLOW` rules; on Windows there is no mode bit, so owner-only is the
//! profile ACL and the symlink/`create_new` checks are the only ones that apply (UNVERIFIED there: the permission and
//! atomic-rename semantics are only proven on Linux).
//!
//! ## Convergence after a half-finished deletion
//!
//! The journalled fingerprint does not need the keychain, so the two rows that used to be dead ends converge: a half
//! delete leaves a PARTIAL keychain, a crash between the deletions and the marker leaves it EMPTY, and the next run —
//! journal + a fresh `present` whose `stored.fp` matches — deletes whatever is left (a missing entry is ok), writes the
//! marker and closes. Nothing is ever deleted without that matching fingerprint.

use crate::agentclient::{
    entry_digest, parse_secret_status, parse_stored_fingerprint, restore_line, restore_outcome, secret_status_answer,
    session_fingerprint, RestoreAnswerGate, SecretId,
};
use crate::secrets::{self, SecretStore, StoreError};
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
/// Its hard bound: the state is seven fields and nothing else is read.
pub const STATE_MAX_BYTES: usize = 4096;

/// The persisted state of the one-time move for one island. `refused` is a refusal a later run cannot fix; while it is
/// set the migration does not start (a later slice decides how a person clears it). `restore_fingerprint` is the R28
/// proof of the triple this island restored, written together with [`MigrationState::restore_acknowledged`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationState {
    pub migrated: bool,
    pub restore_acknowledged: bool,
    /// `Some(<32 lowercase hex>)` exactly when [`MigrationState::restore_acknowledged`] is true: the fingerprint of the
    /// triple WE sent to the engine (the rotated session's when Telegram rotated it). It is a hash, never a credential.
    pub restore_fingerprint: Option<String>,
    /// `Some` exactly when the two above are: the `entry_digest` of each of `KEYCHAIN_ENTRIES`, in that order, of the
    /// values WE restored (hashes, never credentials), so a replacement triple is never deleted.
    pub restore_entries: Option<[String; 3]>,
    pub refused: Option<Code>,
    pub retry_budget: u8,
}

impl Default for MigrationState {
    fn default() -> MigrationState {
        MigrationState {
            migrated: false,
            restore_acknowledged: false,
            restore_fingerprint: None,
            restore_entries: None,
            refused: None,
            retry_budget: RETRY_BUDGET,
        }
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

    /// Re-confirm the state file and its directory are on disk. The test seam is the same `DIR_FAILURE` cell, with kinds
    /// of its own: `3` = the file's `sync_all` fails, `4`/`5` = the directory's open/`sync_all` fails (`1`/`2` are save's).
    pub fn confirm_durable(&mut self) -> Result<(), StateError> {
        // Only ITS kinds are taken: a save's injection (1/2) stays armed for the save that follows.
        #[cfg(test)]
        let injected = DIR_FAILURE.with(|cell| if (3..=5).contains(&cell.get()) { cell.replace(0) } else { 0 });
        #[cfg(not(test))]
        let injected = 0u8;
        let file = std::fs::File::open(self.path()).map_err(|_| StateError)?;
        if injected == 3 {
            return Err(StateError);
        }
        file.sync_all().map_err(|_| StateError)?;
        sync_directory(&self.dir, match injected { 4 => 1, 5 => 2, _ => 0 }).map_err(|_| StateError)
    }

    /// Write the state atomically, 0600, into a private directory that MUST already exist (the island does; nothing is
    /// created here). A state nobody can read is NEVER replaced (the run that found it stops first; this is the second
    /// lock, the same rule the specialists store follows).
    pub fn save(&mut self, state: &MigrationState) -> Result<(), StateError> {
        // Whether a state already existed decides what an UNCONFIRMED save may remove (see the unix branch below).
        #[cfg_attr(not(unix), allow(unused_variables))]
        let had_state = self.load()?.is_some();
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
            // acknowledgement (the caller feeds `JournalWritten(false)`/`MarkerWritten(false)` and nothing is deleted).
            #[cfg(test)]
            let dir_failure = DIR_FAILURE.with(|cell| cell.replace(0));
            #[cfg(not(test))]
            let dir_failure = 0u8;
            if sync_directory(&self.dir, dir_failure).is_err() {
                // An UNCONFIRMED save never leaves a journal a later run would trust: unlink it if it was the FIRST.
                if !had_state {
                    let _ = std::fs::remove_file(self.path());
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

fn digest_field(entries: &serde_json::Map<String, Value>, name: &str) -> Result<String, StateError> {
    match entries.get(name).and_then(Value::as_str) {
        Some(value) if value.len() == 32 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) => Ok(value.to_owned()),
        _ => Err(StateError),
    }
}

/// The exact persisted text: the closed shape, seven keys, nothing else.
fn state_text(state: &MigrationState) -> String {
    format!(
        "{{\"version\":1,\"migrated\":{},\"restoreAcknowledged\":{},\"restoreFingerprint\":{},\"restoreEntries\":{},\"refused\":{},\"retryBudget\":{}}}",
        state.migrated,
        state.restore_acknowledged,
        match &state.restore_fingerprint {
            Some(fingerprint) => format!("\"{fingerprint}\""),
            None => "null".to_owned(),
        },
        state.restore_entries.as_ref().map_or_else(|| "null".to_owned(), |[id, hash, session]| format!("{{\"apiId\":\"{id}\",\"apiHash\":\"{hash}\",\"session\":\"{session}\"}}")),
        match state.refused {
            Some(code) => format!("\"{}\"", code.as_str()),
            None => "null".to_owned(),
        },
        state.retry_budget
    )
}

/// STRICT parse: every deviation is an error, never a default and never «migrated».
fn parse_state(text: &str) -> Result<MigrationState, StateError> {
    let value: Value = serde_json::from_str(text).map_err(|_| StateError)?;
    let object = value.as_object().ok_or(StateError)?;
    if object.len() != 7 {
        return Err(StateError);
    }
    if object.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(StateError);
    }
    let migrated = object.get("migrated").and_then(Value::as_bool).ok_or(StateError)?;
    let restore_acknowledged = object.get("restoreAcknowledged").and_then(Value::as_bool).ok_or(StateError)?;
    let restore_fingerprint = match object.get("restoreFingerprint").ok_or(StateError)? {
        Value::Null => None,
        raw => {
            let fingerprint = raw.as_str().ok_or(StateError)?;
            let shaped = fingerprint.len() == 32 && fingerprint.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
            if !shaped {
                return Err(StateError);
            }
            Some(fingerprint.to_owned())
        }
    };
    let restore_entries = match object.get("restoreEntries").ok_or(StateError)? {
        Value::Null => None,
        Value::Object(entries) if entries.len() == 3 => {
            Some([digest_field(entries, "apiId")?, digest_field(entries, "apiHash")?, digest_field(entries, "session")?])
        }
        _ => return Err(StateError),
    };
    // ALL THREE or NONE: one journal, one atomic save. Any of them alone is a file this host never wrote.
    if restore_acknowledged != restore_fingerprint.is_some() || restore_acknowledged != restore_entries.is_some() {
        return Err(StateError);
    }
    let refused = match object.get("refused").ok_or(StateError)? {
        Value::Null => None,
        raw => {
            let code = Code::from_wire(raw.as_str().ok_or(StateError)?).ok_or(StateError)?;
            // Only what `RecordRefused` may ever write: a code the ENGINE sends and no later run can fix. A retryable
            // code or the island's own readings there would mean the file was not written by this host.
            if !code.engine_sent() || code.retryable() {
                return Err(StateError);
            }
            Some(code)
        }
    };
    let retry_budget = object.get("retryBudget").and_then(Value::as_u64).ok_or(StateError)?;
    if retry_budget > RETRY_BUDGET as u64 {
        return Err(StateError);
    }
    Ok(MigrationState { migrated, restore_acknowledged, restore_fingerprint, restore_entries, refused, retry_budget: retry_budget as u8 })
}

/// The journal port: the state file, or a fake in tests. A `save` is SYNCHRONOUS and `Ok` IS the confirmation the machine
/// waits for: a caller that cannot confirm the write within its own timeout must answer an error, which the executor
/// feeds as `Event::JournalWritten(false)`/`Event::MarkerWritten(false)`.
pub trait Journal {
    fn load(&self) -> Result<Option<MigrationState>, JournalError>;
    fn save(&mut self, state: &MigrationState) -> Result<(), JournalError>;
    /// Re-confirm the journal is ON DISK (the file's `sync_all` and the island directory's): called immediately before a
    /// deletion, including on a run that loaded a journal another process wrote. An unconfirmed journal is no licence.
    fn confirm_durable(&mut self) -> Result<(), JournalError>;
}

impl Journal for FileState {
    fn load(&self) -> Result<Option<MigrationState>, JournalError> {
        FileState::load(self).map_err(|_| JournalError)
    }
    fn save(&mut self, state: &MigrationState) -> Result<(), JournalError> {
        FileState::save(self, state).map_err(|_| JournalError)
    }
    fn confirm_durable(&mut self) -> Result<(), JournalError> {
        FileState::confirm_durable(self).map_err(|_| JournalError)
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
    /// Nothing to do, now or ever (the marker, or nothing to migrate and nothing to prove).
    Nothing,
    /// `present:true` under a durable journal with NO engine proof: the keychain is kept and no marker is written.
    /// The migration only COPIES until an answer carries our fingerprint (today's engine), and a later run converges.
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

/// The ports, injected. `keychain` is the only one the executor reads without asking the machine.
pub struct Ports<'a> {
    pub keychain: &'a dyn SecretStore,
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
    // The triple THIS run handed to the engine (after a rotation, with the session Telegram answered with): what the
    // ownership fingerprint must describe when the journal is written.
    let mut sent: Option<Triple> = None;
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
                    // Best effort on purpose: a budget nobody could persist makes the next run start from the last
                    // number it saw, and the run still ends (the machine caps it and the host backs off between runs).
                    let next = MigrationState { retry_budget: migration.retries_left(), ..state.clone() };
                    if ports.journal.save(&next).is_ok() {
                        state = next;
                    }
                    return Outcome::RetryLater { retries_left: state.retry_budget, code: surfaced.take() };
                }
                Action::AskSecretStatus => events.extend(ask_presence(ports, &migration, &mut copy_only, &state)),
                Action::SendRestore(triple) => {
                    sent = Some(triple.clone());
                    events.extend(send_restore(ports, &mut gate, triple));
                }
                Action::StoreRotatedSession(session) => {
                    // COMPARE BEFORE WRITE: another writer may have re-authorised the session while our restore was in
                    // flight. Store the rotated session only while the entries are still the triple WE SENT; otherwise
                    // the replacement is the person's: no write, no journal, no deletion, no marker, `failed`.
                    let ours = matches!(keychain_entries(ports.keychain), Ok(current) if still_ours(&current, sent.as_ref()));
                    let ok = ours && ports.keychain.write(secrets::TELEGRAM_SESSION, session.reveal()).is_ok();
                    if ok {
                        // The journal must describe what the ENGINE will hold: the rotated session, not the old one.
                        if let Some(triple) = &sent {
                            sent = Triple::new(triple.api_id(), triple.api_hash().reveal(), session.reveal());
                        }
                    }
                    events.push(Event::RotatedSessionStored(ok));
                }
                Action::RecordRestoreAcknowledged => {
                    // The ownership proof and the acknowledgement are ONE atomic write: `restoreAcknowledged:true`
                    // without its fingerprint is a file this host never writes and the next run refuses as corrupt.
                    // PERSIST, then ack; adoption only on success, so a failed write cannot be carried to disk by a
                    // later save of the same run.
                    let next = sent.as_ref().map(|triple| MigrationState {
                        restore_acknowledged: true,
                        restore_fingerprint: Some(session_fingerprint(
                            &triple.api_id().to_string(),
                            triple.api_hash().reveal(),
                            triple.session().reveal(),
                        )),
                        restore_entries: Some([entry_digest("apiId", &triple.api_id().to_string()), entry_digest("apiHash", triple.api_hash().reveal()), entry_digest("session", triple.session().reveal())]),
                        ..state.clone()
                    });
                    let ok = match &next {
                        Some(next) => ports.journal.save(next).is_ok(),
                        // No triple means no restore happened; an acknowledgement with no fingerprint is not a journal.
                        None => false,
                    };
                    if ok {
                        if let Some(next) = next {
                            state = next;
                        }
                    }
                    events.push(Event::JournalWritten(ok));
                }
                Action::DeleteKeychainEntries => {
                    // Nothing is deleted unless the journal is durable AND every PRESENT entry is the journalled generation.
                    let report = if ports.journal.confirm_durable().is_err() {
                        DeleteReport::all(false)
                    } else {
                        delete_journalled(ports.keychain, state.restore_entries.as_ref())
                    };
                    events.push(Event::KeychainDeleted(report));
                }
                Action::WriteMarker => {
                    let next = MigrationState { migrated: true, ..state.clone() };
                    let ok = ports.journal.save(&next).is_ok();
                    if ok {
                        state = next;
                    }
                    events.push(Event::MarkerWritten(ok));
                }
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

fn terminal(copy_only: bool) -> Outcome {
    if copy_only {
        Outcome::CopyOnly
    } else {
        Outcome::Nothing
    }
}

/// Read every PRESENT entry FIRST: if ANY of them is not the journalled generation, the keychain belongs to somebody else
/// now and NOTHING is deleted — no marker, `failed`, clearing is a person action (DEUDA-0.3). Only when every present
/// entry matches are the matching ones deleted (missing = ok, which is what lets a re-run converge).
fn delete_journalled(store: &dyn SecretStore, ours: Option<&[String; 3]>) -> DeleteReport {
    let current: Result<Vec<Option<String>>, StoreError> = KEYCHAIN_ENTRIES.iter().map(|key| store.read(key)).collect();
    let (Ok(current), Some(ours)) = (current, ours) else { return DeleteReport::all(false) };
    let changed = current.iter().zip(["apiId", "apiHash", "session"]).zip(ours).any(|((current, name), digest)| current.as_deref().is_some_and(|value| entry_digest(name, value) != *digest));
    if changed {
        return DeleteReport::all(false);
    }
    let mut results = [true; 3];
    for (index, key) in KEYCHAIN_ENTRIES.iter().enumerate() {
        if current[index].is_none() {
            continue;
        }
        // SECOND GATE, immediately before THIS delete: the snapshot above can be stale by now.
        let verified = store.read(key).ok().flatten().is_some_and(|value| entry_digest(["apiId", "apiHash", "session"][index], &value) == ours[index]);
        if !verified {
            for slot in results.iter_mut().skip(index) {
                *slot = false;
            }
            return DeleteReport { api_id: results[0], api_hash: results[1], session: results[2] };
        }
        results[index] = store.delete(key).is_ok();
    }
    DeleteReport { api_id: results[0], api_hash: results[1], session: results[2] }
}

/// The three Telegram entries as they are NOW, in [`KEYCHAIN_ENTRIES`] order.
fn keychain_entries(store: &dyn SecretStore) -> Result<[Option<String>; 3], StoreError> {
    Ok([store.read(KEYCHAIN_ENTRIES[0])?, store.read(KEYCHAIN_ENTRIES[1])?, store.read(KEYCHAIN_ENTRIES[2])?])
}

/// Whether every entry is still the triple WE sent to the engine (the comparison the rotated write is gated on).
fn still_ours(current: &[Option<String>; 3], sent: Option<&Triple>) -> bool {
    let Some(sent) = sent else { return false };
    let ours = [entry_digest("apiId", &sent.api_id().to_string()), entry_digest("apiHash", sent.api_hash().reveal()), entry_digest("session", sent.session().reveal())];
    current.iter().zip(["apiId", "apiHash", "session"]).zip(ours).all(|((value, name), digest)| value.as_deref().is_some_and(|value| entry_digest(name, value) == digest))
}

/// The one presence question of a run: one request, one burst, one answer. Frames of the burst that are not the answer
/// are observations, and the answer is upgraded with the engine's proof ONLY here (and only from this reply).
fn ask_presence(ports: &mut Ports<'_>, migration: &Migration, copy_only: &mut bool, state: &MigrationState) -> Vec<Event> {
    let id = SecretId::telegram_session();
    let burst = ports.engine.ask(&id.status_line());
    let reply = burst.as_deref().and_then(|frames| status_reply(frames, &id));
    let answer = match secret_status_answer(&id, reply) {
        StatusAnswer::Present { .. } => {
            let proved = presence_proved(state.restore_fingerprint.as_deref(), reply);
            if !proved && migration.ownership_established() {
                *copy_only = true;
            }
            StatusAnswer::Present { proved }
        }
        other => other,
    };
    let mut events = burst.as_deref().map(observations).unwrap_or_default();
    events.push(Event::SecretStatus(answer));
    events
}

/// Whether THIS reply proves the engine stores the session WE journalled: an R28 `stored.fp` equal to
/// [`MigrationState::restore_fingerprint`], the fingerprint written with `restoreAcknowledged:true` (the triple we sent,
/// or the rotated session Telegram answered with). The CURRENT keychain is deliberately NOT consulted: after a halfway
/// delete or a crash before the marker it is partial or empty, and the journalled proof is what lets the next run delete
/// the leftovers and close. Nothing else is a proof: no journal, no fingerprint, a malformed one or another session's
/// all answer `false` (the run then only COPIES).
pub fn presence_proved(journalled_fingerprint: Option<&str>, reply: Option<&Value>) -> bool {
    match (journalled_fingerprint, reply.and_then(parse_stored_fingerprint)) {
        (Some(journalled), Some(stored)) => journalled == stored,
        _ => false,
    }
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
fn keychain_state(store: &dyn SecretStore) -> Result<KeychainState, StoreError> {
    match secrets::telegram_credentials(store) {
        Ok(Some(credentials)) => Ok(match Triple::new(credentials.api_id, &credentials.api_hash, &credentials.session) {
            Some(triple) => KeychainState::Complete(triple),
            // Unreachable in practice (`telegram_credentials` validates the same shapes) and honest if it ever happens.
            None => KeychainState::Partial,
        }),
        Ok(None) => {
            let mut any = false;
            for key in KEYCHAIN_ENTRIES {
                if store.read(key)?.is_some_and(|value| !value.is_empty()) {
                    any = true;
                }
            }
            Ok(if any { KeychainState::Partial } else { KeychainState::Absent })
        }
        Err(secrets::SecretError::Unavailable) => Err(StoreError::Unavailable),
        Err(_) => Err(StoreError::Failed),
    }
}
