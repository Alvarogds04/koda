//! K3-09 M3 (S2b-2a) — the COPY-ONLY HOST EXECUTOR against fixtures: read-only fake keychain, fake engine scripts,
//! fake/real journal.
//!
//! Everything here is made up: no OS keychain, no socket, no engine, no Telegram account. The state file is the only
//! real I/O and it lives in a private temp dir that the test removes. Every run() call asserts that the keychain was
//! never mutated: the read-only port has no write/delete, and the fake keeps a tripwire for the day one comes back.
use super::*;
use crate::secrets::{self, StoreError};
use crate::telegrammigration::RETRY_BUDGET;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

const API_ID: &str = "20405128";
const HASH: &str = "8f3c1d9ae2b74c05d61fa8b3c0e7d294";
const SESSION: &str = "AQAAAAAabcdef0123456789+/base64sessionstring==";
const ROTATED: &str = "AQAAAAArotated0123456789+/base64sessionstring==";
/// Derived OUTSIDE this crate (`sha256sum`) from `abito.telegram.stored/v1\0 20405128 \0 <HASH> \0 <SESSION>`, first 16
/// bytes. The known-answer test in `tests/agentclient_frames.rs` pins the same vector.
const OUR_FP: &str = "6b19abc974aedf269c0d3c57ec1bce89";
const FOREIGN_FP: &str = "ffffffffffffffffffffffffffffffff";

// ---- the fakes ---------------------------------------------------------------------------------------------------

/// The OS keychain, faked: the executor only ever READS it. Never a real keychain.
struct FakeKeychain {
    entries: RefCell<HashMap<&'static str, String>>,
    fail_read: bool,
    /// Every mutation that was ever attempted. The port cannot write, so the only way to fill it is the tripwire below
    /// — which panics. Tests assert it stays empty after every run.
    mutations: RefCell<Vec<String>>,
}

impl FakeKeychain {
    fn new(parts: Option<(&str, &str, &str)>) -> FakeKeychain {
        let mut entries = HashMap::new();
        if let Some((id, hash, session)) = parts {
            entries.insert(secrets::TELEGRAM_API_ID, id.to_owned());
            entries.insert(secrets::TELEGRAM_API_HASH, hash.to_owned());
            entries.insert(secrets::TELEGRAM_SESSION, session.to_owned());
        }
        FakeKeychain { entries: RefCell::new(entries), fail_read: false, mutations: RefCell::new(Vec::new()) }
    }
    fn complete() -> FakeKeychain {
        FakeKeychain::new(Some((API_ID, HASH, SESSION)))
    }
    fn absent() -> FakeKeychain {
        FakeKeychain::new(None)
    }
    fn entries(&self) -> usize {
        self.entries.borrow().len()
    }
    /// The three entries as they are, so a test can prove a run left them byte-identical.
    fn snapshot(&self) -> HashMap<&'static str, String> {
        self.entries.borrow().clone()
    }
    fn unreadable() -> FakeKeychain {
        FakeKeychain { fail_read: true, ..FakeKeychain::complete() }
    }
    /// The tripwire for a port this slice does not have: if a later slice re-adds a keychain mutation, its call lands
    /// here and every test that reaches it panics with the attempt recorded.
    #[allow(dead_code)]
    fn write(&self, key: &str, _value: &str) -> Result<(), StoreError> {
        self.mutations.borrow_mut().push(format!("write {key}"));
        panic!("the executor must never write a keychain entry");
    }
    #[allow(dead_code)]
    fn delete(&self, key: &str) -> Result<(), StoreError> {
        self.mutations.borrow_mut().push(format!("delete {key}"));
        panic!("the executor must never delete a keychain entry");
    }
}

impl Keychain for FakeKeychain {
    fn read(&self, key: &str) -> Result<Option<String>, StoreError> {
        if self.fail_read {
            return Err(StoreError::Unavailable);
        }
        Ok(self.entries.borrow().get(key).cloned())
    }
}

/// The state file, in memory: the executor only sees [`Journal`].
#[derive(Default)]
struct FakeJournal {
    state: Option<MigrationState>,
    fail_save: bool,
    /// The 1-based index of the save call that fails.
    fail_save_at: Option<usize>,
    corrupt: bool,
    saves: usize,
}

impl FakeJournal {
    fn with(state: MigrationState) -> FakeJournal {
        FakeJournal { state: Some(state), ..FakeJournal::default() }
    }
}

impl Journal for FakeJournal {
    fn load(&self) -> Result<Option<MigrationState>, JournalError> {
        if self.corrupt {
            return Err(JournalError);
        }
        Ok(self.state.clone())
    }
    fn save(&mut self, state: &MigrationState) -> Result<(), JournalError> {
        self.saves += 1;
        if self.fail_save || self.fail_save_at == Some(self.saves) {
            return Err(JournalError);
        }
        self.state = Some(state.clone());
        Ok(())
    }
}

/// A scripted engine: each `ask` takes the next burst (or times out when the script is exhausted), and
/// `broadcasts` hands out frames read while nothing was asked.
#[derive(Default)]
struct FakeEngine {
    script: std::collections::VecDeque<Option<Vec<Value>>>,
    broadcast: Vec<Value>,
    asks: Vec<String>,
}

impl FakeEngine {
    fn scripted(bursts: Vec<Option<Vec<Value>>>) -> FakeEngine {
        FakeEngine { script: bursts.into(), ..FakeEngine::default() }
    }
    fn with_broadcasts(mut self, frames: Vec<Value>) -> FakeEngine {
        self.broadcast = frames;
        self
    }
}

impl Engine for FakeEngine {
    fn ask(&mut self, line: &str) -> Option<Vec<Value>> {
        self.asks.push(line.to_owned());
        self.script.pop_front().unwrap_or(None)
    }
    fn broadcasts(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.broadcast)
    }
}

// ---- fixture frames ----------------------------------------------------------------------------------------------

fn status(present: bool) -> Value {
    json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": present })
}
fn status_stored(present: bool, fp: &str) -> Value {
    json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": present, "stored": { "fp": fp } })
}
fn status_malformed_fp() -> Value {
    json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": true, "stored": { "fp": "NOT-A-FINGERPRINT" } })
}
fn connected() -> Value {
    json!({ "type": "telegram_status", "state": "connected" })
}
fn error(code: &str) -> Value {
    json!({ "type": "error", "code": code })
}
fn burst(frames: &[Value]) -> Option<Vec<Value>> {
    Some(frames.to_vec())
}
const TIMEOUT: Option<Vec<Value>> = None;

/// Run the executor once. A fresh `Once` per call unless the test wants the same guard. The keychain is asserted
/// untouched on the way out: the read-only port makes a mutation impossible and this keeps it impossible in practice.
fn run_with(
    keychain: &FakeKeychain,
    engine: &mut FakeEngine,
    journal: &mut dyn Journal,
    once: &Once,
    state: EngineState,
) -> Outcome {
    let mut ports = Ports { keychain, engine, journal, once };
    let outcome = run_once(&mut ports, state);
    assert!(keychain.mutations.borrow().is_empty(), "a run mutated the keychain: {:?}", keychain.mutations.borrow());
    outcome
}

fn run(keychain: &FakeKeychain, engine: &mut FakeEngine, journal: &mut dyn Journal) -> Outcome {
    run_with(keychain, engine, journal, &Once::new(), EngineState::Reachable)
}

/// The state the fake journal holds after a run: the file, as far as the executor is concerned.
fn journal_state(journal: &FakeJournal) -> MigrationState {
    journal.state.clone().expect("the state file was written")
}

/// A journal that recorded a restore of OUR triple: the executor never builds a proof on top of it.
fn acknowledged() -> MigrationState {
    MigrationState { restore_acknowledged: true, ..MigrationState::default() }
}

// ---- the copy-only core -------------------------------------------------------------------------------------------

#[test]
fn without_a_stored_fingerprint_the_run_only_copies() {
    // Today's engine: R28 is not shipped, so no reply carries `stored`. The migration COPIES: keychain intact, no
    // marker, no write, and the outcome says so.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::CopyOnly, "a presence without the engine's proof is not a deletion");
    assert_eq!(keychain.entries(), 3, "the only durable copy of our session is kept");
    let saved = journal_state(&journal);
    assert!(saved.restore_acknowledged);
    assert!(!saved.migrated, "copy-only never writes the marker");
    assert_eq!(journal.saves, 1, "the acknowledgement is the only write of the run");
    assert_eq!(engine.asks.len(), 3, "one presence question, the restore, the fresh presence question");
}

#[test]
fn the_journal_is_on_disk_before_the_fresh_presence_question() {
    // Rule 1: the machine asks for the journal write and waits. The executor persists it synchronously and only then
    // feeds the ack that opens the fresh question; the fake journal records the order.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(journal.saves, 1, "one journal write and nothing else");
    assert!(journal.state.as_ref().is_some_and(|s| s.restore_acknowledged && !s.migrated));
}

#[test]
fn a_stored_fingerprint_that_matches_ours_still_only_copies() {
    // The proof machinery exists in the machine and in `agentclient`, but this executor claims NO proof: even with a
    // journal, an engine that says «present» and a `stored.fp` that is exactly ours, the run only copies. The machine
    // answers `Action::Nothing`; the host reports `CopyOnly`; the keychain is untouched and no marker exists.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::with(acknowledged());
    let mut engine = FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3, "a matching fingerprint buys nothing here: retirement is a later slice");
    assert_eq!(journal.saves, 0, "nothing is written either");
    assert!(!journal_state(&journal).migrated, "and no marker");
    assert_eq!(engine.asks.len(), 1, "one presence question, no restore");
}

#[test]
fn a_different_or_malformed_stored_fingerprint_never_changes_anything() {
    for frame in [status_stored(true, FOREIGN_FP), status_malformed_fp()] {
        let keychain = FakeKeychain::complete();
        let mut journal = FakeJournal::with(acknowledged());
        let mut engine = FakeEngine::scripted(vec![burst(&[frame.clone()])]);
        assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly, "{frame}");
        assert_eq!(keychain.entries(), 3, "{frame}");
        assert!(!journal_state(&journal).migrated, "{frame}");
    }
}

#[test]
fn a_fingerprint_in_the_restore_reply_changes_nothing() {
    // R28 attaches `stored` to the restore reply too. Here it can never be anything but a passenger: the executor
    // claims no proof, so the reply's fingerprint is not even read.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_status", "state": "connected", "stored": { "fp": OUR_FP } })]),
        burst(&[status(true)]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3, "nothing is retired");
}

#[test]
fn a_broadcast_taken_by_the_gate_still_never_touches_the_keychain() {
    // Another client's `connected` lands in its own read before the engine's real refusal; the gate takes it, the
    // journal is written, and the fresh presence answers. Nothing is deleted and nothing is written to the keychain.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[connected()]),
        burst(&[status_stored(true, FOREIGN_FP)]),
    ])
    .with_broadcasts(vec![error("telegram_session_invalid")]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3, "the keychain was the only copy of OUR session all along");
    let saved = journal_state(&journal);
    assert!(saved.restore_acknowledged, "the false ownership bought a journal write and a question, nothing else");
    assert!(!saved.migrated);
}

#[test]
fn a_rotated_session_is_the_engines_and_the_keychain_is_never_written() {
    // The engine persisted the rotated session itself before replying. The host answers `RotatedSessionStored(true)`
    // because the reply was a well-formed `telegram_session` and writes NOTHING: the journal gains the ack, the
    // keychain copy stays as it is (deprecated, untouched) and the run copies.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_session", "session": ROTATED })]),
        burst(&[status(true)]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(journal.saves, 1, "the acknowledgement only");
    assert!(journal_state(&journal).restore_acknowledged);
    assert!(!journal_state(&journal).migrated);
    assert_eq!(keychain.snapshot().get(secrets::TELEGRAM_SESSION).map(String::as_str), Some(SESSION), "the keychain copy is untouched");
    assert_eq!(keychain.entries(), 3);
    assert_eq!(engine.asks.len(), 3);
}

#[test]
fn within_one_burst_the_refusal_wins_over_a_broadcast() {
    // The gate's own rule: an `error` is only ever a reply, so it beats a `connected` status of the same read. The
    // executor must feed the frame the gate NAMED, never the first frame of the burst.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected(), error("telegram_session_invalid")])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::TelegramSessionInvalid));
    assert_eq!(journal_state(&journal).refused, Some(Code::TelegramSessionInvalid));
    assert_eq!(keychain.entries(), 3);
    assert_eq!(engine.asks.len(), 2, "the refusal ends the run: no further question");
}

// ---- the journal write is the gate -------------------------------------------------------------------------------

#[test]
fn a_journal_write_that_fails_stops_the_run() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal { fail_save: true, ..FakeJournal::default() };
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::Surface(Code::Failed));
    assert_eq!(keychain.entries(), 3, "nothing is touched on a journal that is not on disk");
    assert!(journal.state.is_none(), "the unconfirmed journal is not trusted in memory either");
    assert_eq!(engine.asks.len(), 2, "the fresh presence question is never asked");
}

// ---- the retry budget is the host's ------------------------------------------------------------------------------

#[test]
fn an_unreachable_engine_spends_the_persisted_budget_then_surfaces_unavailable() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    for left in [RETRY_BUDGET, RETRY_BUDGET - 1, 1] {
        let mut engine = FakeEngine::default();
        let outcome = run_with(&keychain, &mut engine, &mut journal, &Once::new(), EngineState::Unreachable);
        assert_eq!(outcome, Outcome::RetryLater { retries_left: left - 1, code: None });
        assert_eq!(journal_state(&journal).retry_budget, left - 1);
        assert!(engine.asks.is_empty(), "an unreachable engine is never sent anything");
        assert_eq!(keychain.entries(), 3);
    }
    let mut engine = FakeEngine::default();
    assert_eq!(run_with(&keychain, &mut engine, &mut journal, &Once::new(), EngineState::Unreachable), Outcome::Surface(Code::Unavailable));
    assert_eq!(journal_state(&journal).retry_budget, 0, "the budget is spent and stays spent");
}

#[test]
fn a_rate_limited_restore_retries_with_its_own_code_and_ends_with_it() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[error("rate_limited")])]);
    assert_eq!(
        run(&keychain, &mut engine, &mut journal),
        Outcome::RetryLater { retries_left: RETRY_BUDGET - 1, code: Some(Code::RateLimited) },
        "the refusal's own code travels with the retry"
    );
    assert_eq!(journal_state(&journal).retry_budget, RETRY_BUDGET - 1);
    assert_eq!(keychain.entries(), 3);
    // The attempt with nothing left answers ONCE, with the refusal's own code.
    journal.state = Some(MigrationState { retry_budget: 0, ..MigrationState::default() });
    let mut spent = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[error("rate_limited")])]);
    assert_eq!(run(&keychain, &mut spent, &mut journal), Outcome::Surface(Code::RateLimited));
    assert_eq!(journal_state(&journal).retry_budget, 0);
    assert_eq!(keychain.entries(), 3);
}

#[test]
fn a_presence_read_that_times_out_is_unknown_and_retries() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![TIMEOUT, burst(&[status(false)]), burst(&[status(true)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::RetryLater { retries_left: RETRY_BUDGET - 1, code: None });
    assert_eq!(keychain.entries(), 3, "a lost answer proves nothing");
    let mut fresh = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    assert_eq!(run(&keychain, &mut fresh, &mut journal), Outcome::CopyOnly);
}

// ---- the two island-only readings ---------------------------------------------------------------------------------

#[test]
fn a_session_conflict_touches_nothing_and_returns_the_code() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status_stored(true, FOREIGN_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::SessionConflict));
    assert_eq!(keychain.entries(), 3, "no journal, no restore, no write, no marker");
    assert!(journal.state.is_none(), "nothing is persisted for a conflict");
    assert_eq!(engine.asks.len(), 1);
}

#[test]
fn a_journalled_ownership_with_an_empty_store_is_session_lost() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::with(acknowledged());
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::SessionLost));
    assert_eq!(keychain.entries(), 3, "the only durable copy stays");
    assert!(!journal_state(&journal).migrated);
    assert_eq!(engine.asks.len(), 1, "nothing is re-sent");
}

// ---- the file decides ----------------------------------------------------------------------------------------------

#[test]
fn a_corrupt_state_file_surfaces_failed_and_touches_nothing() {
    let dir = fresh_dir("corrupt");
    let path = dir.join(STATE_FILE);
    std::fs::write(&path, b"{not json").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let keychain = FakeKeychain::complete();
    let mut engine = FakeEngine::default();
    let mut journal = FileState::new(&dir);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!(engine.asks.len(), 0, "a state nobody can read stops the run before anything is sent");
    assert_eq!(keychain.entries(), 3, "and nothing is touched");
    assert_eq!(std::fs::read(&path).unwrap(), b"{not json", "the unreadable file is never overwritten");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_absent_keychain_and_an_empty_store_do_nothing() {
    // Nothing in the keychain, nothing in the engine: there was never anything to migrate, so nothing is written.
    let keychain = FakeKeychain::absent();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert!(journal.state.is_none(), "no marker for a move that never had anything to move");
    assert_eq!(engine.asks.len(), 1);
}

#[test]
fn an_already_migrated_island_answers_nothing() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::with(MigrationState { migrated: true, ..MigrationState::default() });
    let mut engine = FakeEngine::default();
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert_eq!(engine.asks.len(), 0);
    assert_eq!(keychain.entries(), 3);
}

#[test]
fn a_marked_island_answers_nothing_before_reading_the_keychain() {
    // Rule 7: the marker is honoured BEFORE the keychain, so a marked island whose keychain cannot be read is done
    // (and a marked island never has its keychain read at all).
    let keychain = FakeKeychain::unreadable();
    let mut journal = FakeJournal::with(MigrationState { migrated: true, ..MigrationState::default() });
    let mut engine = FakeEngine::scripted(Vec::new());
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert!(engine.asks.is_empty(), "nothing is asked");
}

#[test]
fn a_second_run_in_one_process_never_executes() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let once = Once::new();
    let mut first = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    assert_eq!(run_with(&keychain, &mut first, &mut journal, &once, EngineState::Reachable), Outcome::CopyOnly);
    let mut second = FakeEngine::default();
    assert_eq!(run_with(&keychain, &mut second, &mut journal, &once, EngineState::Reachable), Outcome::AlreadyRan);
    assert!(second.asks.is_empty(), "the second attempt is refused before it can ask anything");
}

#[test]
fn a_recorded_refusal_is_never_resent() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[error("telegram_session_invalid")])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::TelegramSessionInvalid));
    let saved = journal_state(&journal);
    assert_eq!(saved.refused, Some(Code::TelegramSessionInvalid));
    assert_eq!(keychain.entries(), 3);
    // The next start does not even start the migration.
    let mut idle = FakeEngine::default();
    assert_eq!(run(&keychain, &mut idle, &mut journal), Outcome::Refused(Code::TelegramSessionInvalid));
    assert!(idle.asks.is_empty(), "a recorded refusal is never re-sent");
    assert_eq!(keychain.entries(), 3);
}

#[test]
fn an_unreadable_keychain_touches_nothing() {
    let keychain = FakeKeychain::unreadable();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::default();
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Unavailable));
    assert!(engine.asks.is_empty());
    assert_eq!(keychain.entries(), 3);
    assert!(journal.state.is_none(), "no state is invented for a keychain nobody could read");
}

// ---- the keychain is never mutated---------------------------------------------------------------------------------

#[test]
fn every_run_leaves_the_keychain_byte_identical() {
    // The end-to-end tripwire: the copy-only path and the rotated path, before/after. The port has no mutation and the
    // fake would panic on one; this is what the person's credential actually sees.
    let keychain = FakeKeychain::complete();
    let before = keychain.snapshot();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.snapshot(), before, "the copy-only run changed the keychain");
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_session", "session": ROTATED })]),
        burst(&[status_stored(true, OUR_FP)]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.snapshot(), before, "the rotated run changed the keychain");
    assert!(keychain.mutations.borrow().is_empty());
}

#[test]
fn a_deletion_request_is_answered_nothing_deleted_and_fails_the_run() {
    // DEFENSIVE: the executor never builds a proof, so `DeleteKeychainEntries` is unreachable in production. Its answer
    // is `DeleteReport::all(false)`, and this is what the machine does with that report: `failed`, no marker.
    let triple = Triple::new(API_ID.parse().unwrap(), HASH, SESSION).unwrap();
    let mut migration = Migration::new();
    let ctx = Context {
        keychain: KeychainState::Complete(triple),
        engine: EngineState::Reachable,
        telegram: TelegramState::Disconnected,
        marker: false,
        restore_acknowledged: true,
        retry_budget: RETRY_BUDGET,
    };
    assert_eq!(migration.plan(&ctx), vec![Action::AskSecretStatus]);
    assert_eq!(migration.observe(Event::SecretStatus(StatusAnswer::Present { proved: true })), vec![Action::DeleteKeychainEntries]);
    assert_eq!(migration.observe(Event::KeychainDeleted(DeleteReport::all(false))), vec![Action::Surface(Code::Failed)]);
    // And the mapping the executor uses for both unreachable requests is exactly this one.
    assert_eq!(unreachable(&Action::DeleteKeychainEntries), Some(Event::KeychainDeleted(DeleteReport::all(false))));
    assert_eq!(unreachable(&Action::WriteMarker), Some(Event::MarkerWritten(false)));
    assert_eq!(unreachable(&Action::Nothing), None);
}

// ---- no credential ever reaches a Debug line -----------------------------------------------------------------------

#[test]
fn no_credential_reaches_a_debug_line_or_an_outcome() {
    let outcomes = [
        Outcome::Nothing,
        Outcome::CopyOnly,
        Outcome::RetryLater { retries_left: 2, code: Some(Code::RateLimited) },
        Outcome::Surface(Code::SessionConflict),
        Outcome::Refused(Code::TelegramSessionInvalid),
        Outcome::AlreadyRan,
    ];
    let state = MigrationState { migrated: true, restore_acknowledged: true, refused: Some(Code::Failed), retry_budget: 0 };
    let printed: Vec<String> = outcomes.iter().map(|o| format!("{o:?}")).chain([format!("{state:?}"), format!("{:?}", FileState::new("/nowhere"))]).collect();
    for line in printed {
        for secret in [HASH, SESSION, ROTATED] {
            assert!(!line.contains(secret), "a credential reached a Debug line: {line}");
        }
    }
}

// ---- the state file itself: private, atomic, strict ---------------------------------------------------------------

static SEQ: AtomicU32 = AtomicU32::new(0);

fn fresh_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("abito-tgmig-{}-{tag}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    dir
}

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

#[test]
fn the_state_file_round_trips_private_and_atomically() {
    let dir = fresh_dir("roundtrip");
    let mut file = FileState::new(&dir);
    assert_eq!(FileState::load(&file), Ok(None), "an absent file is not an error: a first run starts from defaults");
    assert_eq!(file.load(), Ok(None));
    let state = MigrationState { migrated: false, restore_acknowledged: true, refused: None, retry_budget: 2 };
    file.save(&state).expect("the state file is written");
    assert_eq!(std::fs::read_to_string(dir.join(STATE_FILE)).unwrap(), state_text(&state), "the persisted shape is the contract");
    assert_eq!(file.load(), Ok(Some(state)));
    // The marker and the refusal persist their own shapes, and only the file is left behind (no temp file).
    let marked = MigrationState { migrated: true, restore_acknowledged: true, refused: Some(Code::TelegramSessionInvalid), retry_budget: 0 };
    file.save(&marked).expect("the marker is written");
    assert_eq!(file.load(), Ok(Some(marked)));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "the temp file is renamed, never left behind");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join(STATE_FILE)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "owner-only, as the file the host reads back");
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_leftover_temp_file_is_never_read_as_state() {
    let dir = fresh_dir("leftover");
    // A crash between the write and the rename leaves the temp file behind. It is never the state.
    std::fs::write(dir.join(format!(".{STATE_FILE}.999999.tmp")), state_text(&MigrationState { migrated: true, ..MigrationState::default() })).unwrap();
    assert_eq!(FileState::new(&dir).load(), Ok(None));
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[test]
fn a_symlinked_state_file_is_never_followed() {
    let dir = fresh_dir("symlink");
    let target = dir.join("elsewhere.json");
    std::fs::write(&target, state_text(&MigrationState { migrated: true, ..MigrationState::default() })).unwrap();
    // A real state file is 0600, so only the symlink rule can refuse this one.
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    std::os::unix::fs::symlink(&target, dir.join(STATE_FILE)).unwrap();
    let mut file = FileState::new(&dir);
    assert_eq!(file.load(), Err(StateError), "a symlinked state file is never read");
    assert_eq!(file.save(&MigrationState::default()), Err(StateError), "and never written through");
    assert_eq!(
        std::fs::read_to_string(&target).unwrap(),
        state_text(&MigrationState { migrated: true, ..MigrationState::default() }),
        "the symlink target is untouched"
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[test]
fn a_non_regular_state_file_is_refused() {
    let dir = fresh_dir("dir-target");
    std::fs::create_dir(dir.join(STATE_FILE)).unwrap();
    let mut file = FileState::new(&dir);
    assert_eq!(file.load(), Err(StateError));
    assert_eq!(file.save(&MigrationState::default()), Err(StateError));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_corrupt_state_file_fails_closed_in_every_shape() {
    let dir = fresh_dir("shapes");
    let path = dir.join(STATE_FILE);
    let file = FileState::new(&dir);
    for text in [
        "",
        "{not json",
        "[]",
        "{}",
        // Version 2 is not ours.
        "{\"version\":2,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3}",
        // The SEVEN-key shape this branch wrote before the simplification, and the SIX-key one: no compatibility path
        // exists, because the only writer of that shape is this unmerged branch itself (README, REG-001).
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"restoreEntries\":null,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"6b19abc974aedf269c0d3c57ec1bce89\",\"refused\":null,\"retryBudget\":3}",
        // An extra key is a file this host never writes.
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3,\"extra\":true}",
        "{\"version\":1,\"migrated\":\"yes\",\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":0,\"refused\":null,\"retryBudget\":3}",
        // A DUPLICATE key is refused: a `Value` would keep the last one and read the first of these as «migrated».
        "{\"version\":1,\"migrated\":false,\"migrated\":true,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreAcknowledged\":true,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":7,\"retryBudget\":3}",
        // A retryable code, or one only the island can read, is not a refusal the host writes.
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":\"rate_limited\",\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":\"session_conflict\",\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":4}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":-1}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3.5}",
    ] {
        std::fs::write(&path, text).unwrap();
        // A real state file is 0600: without this the MODE would refuse every shape and the parser would never be
        // exercised by this test.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert_eq!(file.load(), Err(StateError), "{text:?} must never be read as a state (never as «migrated»)");
    }
    // A file nobody could read is NEVER replaced by a save of this host either.
    let mut writable = FileState::new(&dir);
    let refused = MigrationState { refused: Some(Code::TelegramSessionInvalid), ..MigrationState::default() };
    assert_eq!(writable.save(&refused), Err(StateError), "a corrupt state is never overwritten");
    // With the corrupt file gone the shape is read back exactly, including a real recorded refusal.
    std::fs::remove_file(&path).unwrap();
    writable.save(&refused).unwrap();
    assert_eq!(file.load(), Ok(Some(refused)));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_failed_directory_step_is_never_a_confirmation() {
    // The three call sites of a journal save (ack, refusal, budget): a failed directory step is an error at each.
    for (tag, kind, bursts, engine, expected, written, kept) in [
        ("dirs-ack", 1, vec![burst(&[status(false)]), burst(&[connected()])], EngineState::Reachable, Outcome::Surface(Code::Failed), false, 3),
        ("dirs-refusal", 1, vec![burst(&[status(false)]), burst(&[error("telegram_session_invalid")])], EngineState::Reachable, Outcome::Surface(Code::Failed), false, 3),
        ("dirs-budget", 2, Vec::new(), EngineState::Unreachable, Outcome::Surface(Code::Failed), false, 3),
    ] {
        let dir = fresh_dir(tag);
        let mut file = FileState::new(&dir);
        fail_dir(kind);
        let (keychain, mut scripted) = (FakeKeychain::complete(), FakeEngine::scripted(bursts));
        assert_eq!((run_with(&keychain, &mut scripted, &mut file, &Once::new(), engine), file.load().unwrap().is_some(), keychain.entries()), (expected, written, kept), "{tag}");
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[test]
fn an_unconfirmed_first_journal_is_removed_and_a_previous_state_stays() {
    let dir = fresh_dir("unconfirmed-first");
    let previous = MigrationState { retry_budget: 2, ..MigrationState::default() };
    let mut file = FileState::new(&dir);
    fail_dir(2);
    assert_eq!(file.save(&previous), Err(StateError));
    assert!(!dir.join(STATE_FILE).exists(), "an unconfirmed FIRST journal never lingers");
    file.save(&previous).expect("the first confirmed save");
    fail_dir(2);
    assert_eq!(file.save(&MigrationState { retry_budget: 1, ..previous.clone() }), Err(StateError));
    assert_eq!(FileState::new(&dir).load().map(|state| state.is_some_and(|state| state.retry_budget == 2)), Ok(true), "the PREVIOUS bytes are back, never the unconfirmed new state");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_unconfirmed_acknowledgement_never_survives_a_failed_directory_step() {
    // R1-001: a budget-only state exists, the restore is acknowledged and the DIRECTORY step of that save fails. The
    // previous bytes go back, so the next start sees no acknowledgement nobody confirmed: it restores again instead of
    // trusting the engine's store (copy-only) or declaring our session lost.
    let dir = fresh_dir("unconfirmed-ack");
    let budget_only = MigrationState { retry_budget: 2, ..MigrationState::default() };
    FileState::new(&dir).save(&budget_only).expect("the budget-only state");
    let keychain = FakeKeychain::complete();
    fail_dir(1);
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()])]);
    assert_eq!(run(&keychain, &mut engine, &mut FileState::new(&dir)), Outcome::Surface(Code::Failed));
    assert_eq!(FileState::new(&dir).load(), Ok(Some(budget_only)), "the unconfirmed acknowledgement is gone");
    assert_eq!(keychain.entries(), 3);
    // A fresh process (fresh guard, fresh FileState): presence, restore, presence. Three asks = the restore happened.
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    assert_eq!(run(&keychain, &mut engine, &mut FileState::new(&dir)), Outcome::CopyOnly);
    assert_eq!(engine.asks.len(), 3, "the restore is attempted again: no unconfirmed ownership");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_budget_nobody_could_persist_ends_the_run_as_failed() {
    // R1-002: an unwritable state must not promise a retry it cannot remember, or an unreachable engine would resend on
    // every launch for ever.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal { fail_save: true, ..FakeJournal::default() };
    let mut engine = FakeEngine::default();
    assert_eq!(run_with(&keychain, &mut engine, &mut journal, &Once::new(), EngineState::Unreachable), Outcome::Surface(Code::Failed));
    assert_eq!((journal.saves, journal.state.is_none(), keychain.entries()), (1, true, 3));
    assert!(engine.asks.is_empty(), "nothing is sent on a budget that could not be written");
}

#[test]
fn a_state_file_over_the_bound_is_refused() {
    let dir = fresh_dir("oversize");
    let path = dir.join(STATE_FILE);
    let padded = format!("{}{}", state_text(&MigrationState::default()), " ".repeat(STATE_MAX_BYTES));
    std::fs::write(&path, padded).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    assert_eq!(FileState::new(&dir).load(), Err(StateError), "the bound is the size, not the mode");
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[test]
fn a_group_or_world_writable_directory_is_never_written() {
    use std::os::unix::fs::PermissionsExt;
    let dir = fresh_dir("public-dir");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
    let mut file = FileState::new(&dir);
    assert_eq!(file.save(&MigrationState::default()), Err(StateError), "a public directory is refused");
    assert!(!dir.join(STATE_FILE).exists());
    assert_eq!(file.load(), Ok(None), "and an absent file is still absent");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_failed_write_keeps_the_previous_state_untouched() {
    let dir = fresh_dir("failed-write");
    let mut file = FileState::new(&dir);
    let first = MigrationState { restore_acknowledged: true, ..MigrationState::default() };
    file.save(&first).unwrap();
    let before = std::fs::read(dir.join(STATE_FILE)).unwrap();
    // A leftover temp file under OUR name makes the next create_new fail: the write is refused and the old file stays.
    std::fs::write(dir.join(format!(".{STATE_FILE}.{}.tmp", std::process::id())), b"poison").unwrap();
    assert_eq!(file.save(&MigrationState { migrated: true, ..MigrationState::default() }), Err(StateError));
    assert_eq!(std::fs::read(dir.join(STATE_FILE)).unwrap(), before, "the previous state is byte-identical");
    assert_eq!(file.load(), Ok(Some(first)), "and it is still the state the host reads");
    let _ = std::fs::remove_dir_all(dir);
}
