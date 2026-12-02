//! K3-09 M3 (S2b-2a) — the HOST EXECUTOR against fixtures: fake keychain, fake engine scripts, fake/real journal.
//!
//! Everything here is made up: no OS keychain, no socket, no engine, no Telegram account. The state file is the only
//! real I/O and it lives in a private temp dir that the test removes.
use super::*;
use crate::agentclient::{self, SecretId, SecretValue};
use crate::secrets::{self, SecretStore, StoreError};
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
/// A session another writer stores while our restore is in flight (a re-authorisation, the person's).
const REPLACEMENT: &str = "AQAAAAAreplacement0123456789+/base64sessionstring==";
/// Derived OUTSIDE this crate (`sha256sum`) from `abito.telegram.stored/v1\0 20405128 \0 <HASH> \0 <SESSION>`, first 16
/// bytes. The known-answer test in `tests/agentclient_frames.rs` pins the same vector.
const OUR_FP: &str = "6b19abc974aedf269c0d3c57ec1bce89";
const ROTATED_FP: &str = "6d5f616b97649ca4ccb99febbafac22b";
const FOREIGN_FP: &str = "ffffffffffffffffffffffffffffffff";

fn our_entries() -> [String; 3] {
    [entry_digest("apiId", API_ID), entry_digest("apiHash", HASH), entry_digest("session", SESSION)]
}

// ---- the fakes ---------------------------------------------------------------------------------------------------

/// The OS keychain, faked with interior mutability (`SecretStore` reads take `&self`). Never a real keychain.
struct FakeKeychain {
    entries: RefCell<HashMap<&'static str, String>>,
    fail_delete: Option<&'static str>,
    fail_read: bool,
    fail_write: bool,
    written: RefCell<Vec<String>>,
    /// A writer racing us: on this 1-based read of `telegram-session` the entry BECOMES this value.
    replace_session_on_read: Option<(usize, &'static str)>,
    session_reads: RefCell<usize>,
}

impl FakeKeychain {
    fn new(parts: Option<(&str, &str, &str)>) -> FakeKeychain {
        let mut entries = HashMap::new();
        if let Some((id, hash, session)) = parts {
            entries.insert(secrets::TELEGRAM_API_ID, id.to_owned());
            entries.insert(secrets::TELEGRAM_API_HASH, hash.to_owned());
            entries.insert(secrets::TELEGRAM_SESSION, session.to_owned());
        }
        FakeKeychain { entries: RefCell::new(entries), fail_delete: None, fail_read: false, fail_write: false, written: RefCell::new(Vec::new()), replace_session_on_read: None, session_reads: RefCell::new(0) }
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
    fn replacing_session_on_read(mut self, at: usize, replacement: &'static str) -> FakeKeychain {
        self.replace_session_on_read = Some((at, replacement));
        self
    }
    fn failing_delete(mut self, key: &'static str) -> FakeKeychain {
        self.fail_delete = Some(key);
        self
    }
}

/// The keychain names this file fakes, as `&'static str` (the fake's map key).
fn telegram_key(key: &str) -> Option<&'static str> {
    crate::telegrammigration::KEYCHAIN_ENTRIES.into_iter().find(|name| *name == key)
}

impl SecretStore for FakeKeychain {
    fn read(&self, key: &str) -> Result<Option<String>, StoreError> {
        if self.fail_read {
            return Err(StoreError::Unavailable);
        }
        if key == secrets::TELEGRAM_SESSION {
            let mut reads = self.session_reads.borrow_mut();
            *reads += 1;
            if self.replace_session_on_read.is_some_and(|(at, _)| *reads == at) {
                let (_, replacement) = self.replace_session_on_read.expect("checked just above");
                self.entries.borrow_mut().insert(secrets::TELEGRAM_SESSION, replacement.to_owned());
            }
        }
        Ok(self.entries.borrow().get(key).cloned())
    }
    fn write(&self, key: &str, value: &str) -> Result<(), StoreError> {
        if self.fail_write {
            return Err(StoreError::Failed);
        }
        self.written.borrow_mut().push(key.to_owned());
        if let Some(name) = telegram_key(key) {
            self.entries.borrow_mut().insert(name, value.to_owned());
        }
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<(), StoreError> {
        if self.fail_delete == Some(key) {
            return Err(StoreError::Failed);
        }
        if let Some(name) = telegram_key(key) {
            self.entries.borrow_mut().remove(name);
        }
        Ok(())
    }
}

/// The state file, in memory: the executor only sees [`Journal`].
#[derive(Default)]
struct FakeJournal {
    state: Option<MigrationState>,
    fail_save: bool,
    /// The 1-based index of the save call that fails (a crash between the journal and the marker, for example).
    fail_save_at: Option<usize>,
    corrupt: bool,
    saves: usize,
    /// The durability re-confirmation fails (a journal that is visible but not on disk).
    fail_confirm: bool,
    confirms: usize,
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
    fn confirm_durable(&mut self) -> Result<(), JournalError> {
        self.confirms += 1;
        if self.fail_confirm {
            return Err(JournalError);
        }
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

/// Run the executor once. A fresh `Once` per call unless the test wants the same guard.
fn run_with(
    keychain: &FakeKeychain,
    engine: &mut FakeEngine,
    journal: &mut dyn Journal,
    once: &Once,
    state: EngineState,
) -> Outcome {
    let mut ports = Ports { keychain, engine, journal, once };
    run_once(&mut ports, state)
}

fn run(keychain: &FakeKeychain, engine: &mut FakeEngine, journal: &mut dyn Journal) -> Outcome {
    run_with(keychain, engine, journal, &Once::new(), EngineState::Reachable)
}

/// The state the fake journal holds after a run: the file, as far as the executor is concerned.
fn journal_state(journal: &FakeJournal) -> MigrationState {
    journal.state.clone().expect("the state file was written")
}

// ---- (a) R1-001/R3-001: a MATCHING fingerprint from the fresh answer is what deletes and marks ------------------

/// End to end: the engine answers the restore, the executor journals the fingerprint of the triple it sent, the FRESH
/// presence answer carries that same fingerprint, and only then are the three entries deleted and the marker written.
/// This is the test that connects `secret_status_answer`'s `proved:false` (the frame layer has no proof) with
/// `presence_proved` (the host's construction): nothing deletes without it.
#[test]
fn a_matching_fingerprint_from_the_fresh_answer_deletes_and_marks_the_island() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[connected()]),
        burst(&[status_stored(true, OUR_FP)]),
    ]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::Nothing);
    assert_eq!(
        engine.asks,
        vec![
            SecretId::telegram_session().status_line(),
            agentclient::restore_line(API_ID.parse().unwrap(), HASH, &SecretValue::new(SESSION).unwrap()).unwrap(),
            SecretId::telegram_session().status_line(),
        ],
        "one presence question, the restore, and the fresh presence question — in that order"
    );
    assert_eq!(keychain.entries(), 0, "all three entries are retired");
    let saved = journal_state(&journal);
    assert!(saved.migrated, "the marker is the last thing written");
    assert!(saved.restore_acknowledged, "the journal was confirmed BEFORE the fresh question");
    assert_eq!(saved.restore_fingerprint.as_deref(), Some(OUR_FP), "the proof of the triple we sent is journalled with the ack");
    assert_eq!(saved.refused, None);
    assert_eq!(saved.retry_budget, RETRY_BUDGET, "a successful run spends no budget");
}

#[test]
fn the_journal_is_on_disk_before_the_fresh_presence_question() {
    // Rule (k): the machine asks for the journal write and waits. The executor persists it synchronously and only then
    // feeds the ack that opens the presence question; the fake journal records the order.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert_eq!(journal.saves, 2, "one journal write and one marker write");
    assert!(journal.state.as_ref().is_some_and(|s| s.restore_acknowledged && s.migrated));
}

// ---- (b)/(c) no proof, or somebody else's -----------------------------------------------------------------------

#[test]
fn without_a_stored_fingerprint_the_run_only_copies() {
    // Today's engine: R28 is not shipped, so no reply carries `stored`. The migration COPIES: keychain intact,
    // no marker, and the outcome says so.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status(true)])]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::CopyOnly, "a presence without the engine's proof is not a deletion");
    assert_eq!(keychain.entries(), 3, "the only durable copy of our session is kept");
    let saved = journal_state(&journal);
    assert!(saved.restore_acknowledged);
    assert!(!saved.migrated, "copy-only never writes the marker");
    assert_eq!(engine.asks.len(), 3);
}

#[test]
fn a_different_stored_fingerprint_never_deletes() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[connected()]),
        burst(&[status_stored(true, FOREIGN_FP)]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3);
    assert!(!journal_state(&journal).migrated);
}

#[test]
fn a_malformed_fingerprint_is_never_proof() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[connected()]),
        burst(&[status_malformed_fp()]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3, "a malformed fingerprint proves nothing");
}

#[test]
fn the_restore_replys_fingerprint_is_never_the_proof() {
    // R28 attaches `stored` to the restore reply too, but the proof must come from the FRESH presence answer: the
    // restore reply describes what the engine stored BEFORE it restored, and reusing it would be a cached read.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_status", "state": "connected", "stored": { "fp": OUR_FP } })]),
        burst(&[status(true)]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::CopyOnly);
    assert_eq!(keychain.entries(), 3, "the fresh answer had no proof, so nothing was deleted");
}

// ---- (d) the broadcast the gate cannot tell from our answer ------------------------------------------------------

#[test]
fn a_broadcast_taken_by_the_gate_still_never_deletes_a_foreign_session() {
    // R1-001: another client's `connected` lands in its own read before the engine's real refusal; the gate takes it,
    // the journal is written, and the fresh presence proves the engine holds A session. Its fingerprint is not ours, so
    // nothing is deleted even though the gate and the journal both said «ours».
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

// ---- (e) a rotated session ---------------------------------------------------------------------------------------

#[test]
fn within_one_burst_the_refusal_wins_over_a_broadcast() {
    // The gate's own rule: an `error` is only ever a reply, so it beats a `connected` status of the same read. The
    // executor must feed the frame the gate NAMED, never the first frame of the burst.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[connected(), error("telegram_session_invalid")]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::TelegramSessionInvalid));
    assert_eq!(journal_state(&journal).refused, Some(Code::TelegramSessionInvalid));
    assert_eq!(keychain.entries(), 3);
    assert_eq!(engine.asks.len(), 2, "the refusal ends the run: no further question");
}

#[test]
fn a_rotated_session_is_stored_first_and_compared_by_its_own_fingerprint() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_session", "session": ROTATED })]),
        burst(&[status_stored(true, ROTATED_FP)]),
    ]);
    assert_ne!(OUR_FP, ROTATED_FP, "the two fingerprints are different, so the comparison is real");
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert_eq!(
        journal_state(&journal).restore_fingerprint.as_deref(),
        Some(ROTATED_FP),
        "the journal describes the rotated session the engine now holds, not the one we sent"
    );
    assert_eq!(
        keychain.written.borrow().as_slice(),
        [secrets::TELEGRAM_SESSION],
        "the rotated session replaced the keychain copy BEFORE anything was deleted"
    );
    assert_eq!(keychain.entries(), 0, "and then the whole triple was retired");
    assert!(journal_state(&journal).migrated);
}

#[test]
fn a_replacement_that_appears_during_the_restore_is_never_overwritten() {
    // A writer re-authorises the session while our restore is in flight, so by the time the engine answers with a rotated
    // session the entry is not the one we sent. The rotated write is compare-before-write: nothing is written, nothing is
    // journalled, nothing is deleted, no marker, `failed`, and the replacement is untouched.
    let keychain = FakeKeychain::complete().replacing_session_on_read(2, REPLACEMENT);
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[json!({ "type": "telegram_session", "session": ROTATED })])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((keychain.written.borrow().len(), keychain.entries()), (0, 3), "the replacement is the person's");
    assert_eq!(keychain.read(secrets::TELEGRAM_SESSION).unwrap().as_deref(), Some(REPLACEMENT));
    assert_eq!((journal.saves, journal.state.is_some()), (0, false), "no journal, so no proof and no deletion ever");
    assert_eq!(engine.asks.len(), 2, "nothing is asked after the failed store");
}

#[test]
fn a_replacement_that_appears_between_the_check_and_a_delete_stops_the_loop() {
    // The all-or-nothing pre-check passed, then the session is replaced right before its own delete. The loop stops: the
    // two entries already deleted stay deleted, the replacement is kept, no marker, `failed`.
    let journalled = MigrationState { restore_acknowledged: true, restore_fingerprint: Some(OUR_FP.to_owned()), restore_entries: Some(our_entries()), ..MigrationState::default() };
    let keychain = FakeKeychain::complete().replacing_session_on_read(3, REPLACEMENT);
    let mut journal = FakeJournal::with(journalled);
    assert_eq!(run(&keychain, &mut FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]), &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((keychain.entries(), journal_state(&journal).migrated), (1, false), "the replacement is kept, no marker");
    assert_eq!(keychain.read(secrets::TELEGRAM_SESSION).unwrap().as_deref(), Some(REPLACEMENT));
}

#[test]
fn a_rotated_copy_that_cannot_be_stored_deletes_nothing() {
    let keychain = FakeKeychain { fail_write: true, ..FakeKeychain::complete() };
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![
        burst(&[status(false)]),
        burst(&[json!({ "type": "telegram_session", "session": ROTATED })]),
    ]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!(keychain.entries(), 3, "a rotated session that could not be stored is never journalled or deleted");
    assert!(journal.state.is_none());
    assert_eq!(engine.asks.len(), 2, "nothing is asked after the failed store");
}

// ---- (f) the journal write is the gate ---------------------------------------------------------------------------

#[test]
fn a_journal_write_that_fails_stops_the_run_before_anything_is_deleted() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal { fail_save: true, ..FakeJournal::default() };
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    let outcome = run(&keychain, &mut engine, &mut journal);

    assert_eq!(outcome, Outcome::Surface(Code::Failed));
    assert_eq!(keychain.entries(), 3, "nothing is deleted on a journal that is not on disk");
    assert!(journal.state.is_none(), "the unconfirmed journal is not trusted in memory either");
    assert_eq!(engine.asks.len(), 2, "the fresh presence question is never asked");
}

// ---- (g) the retry budget is the host's --------------------------------------------------------------------------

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
    let mut engine = FakeEngine::scripted(vec![TIMEOUT, burst(&[status(false)]), burst(&[status_stored(true, OUR_FP)])]);
    // First run: the presence read times out -> Unknown -> RetryLater, and the budget is persisted.
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::RetryLater { retries_left: RETRY_BUDGET - 1, code: None });
    assert_eq!(keychain.entries(), 3, "a lost answer proves nothing");
    // Second run: the question is asked again and the run completes.
    let mut fresh = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut fresh, &mut journal), Outcome::Nothing);
}

// ---- (h)/(i) the two island-only readings ------------------------------------------------------------------------

#[test]
fn a_session_conflict_touches_nothing_and_returns_the_code() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status_stored(true, FOREIGN_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::SessionConflict));
    assert_eq!(keychain.entries(), 3, "no journal, no restore, no deletion, no marker");
    assert!(journal.state.is_none(), "nothing is persisted for a conflict");
    assert_eq!(engine.asks.len(), 1);
}

#[test]
fn a_journalled_ownership_with_an_empty_store_is_session_lost() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::with(MigrationState {
        restore_acknowledged: true,
        restore_fingerprint: Some(OUR_FP.to_owned()),
        restore_entries: Some(our_entries()),
        ..MigrationState::default()
    });
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::SessionLost));
    assert_eq!(keychain.entries(), 3, "the only durable copy stays");
    assert!(!journal_state(&journal).migrated);
    assert_eq!(engine.asks.len(), 1, "nothing is re-sent");
}

// ---- (j)/(k) the file decides -------------------------------------------------------------------------------------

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
fn a_second_run_in_one_process_never_executes() {
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal::default();
    let once = Once::new();
    let mut first = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run_with(&keychain, &mut first, &mut journal, &once, EngineState::Reachable), Outcome::Nothing);
    let mut second = FakeEngine::default();
    assert_eq!(run_with(&keychain, &mut second, &mut journal, &once, EngineState::Reachable), Outcome::AlreadyRan);
    assert!(second.asks.is_empty(), "the second attempt is refused before it can ask anything");
}

// ---- (l) a deletion that fails midway CONVERGES on the next run ---------------------------------------------------

#[test]
fn a_halfway_delete_converges_on_the_next_run_with_the_journalled_fingerprint() {
    // The engine proved ownership and the journal is durable; one of the three deletions refuses. No marker.
    let mut keychain = FakeKeychain::complete().failing_delete(secrets::TELEGRAM_API_HASH);
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!(keychain.entries(), 1, "the refused entry stays; the other two are gone");
    let saved = journal_state(&journal);
    assert!(saved.restore_acknowledged);
    assert!(!saved.migrated, "the marker waits for every entry");

    // Next run: the keychain is PARTIAL, so it cannot fingerprint anything — and it does not have to. The journal kept
    // the fingerprint of the triple we sent, the fresh answer carries the same one, the leftovers are deleted (a missing
    // entry is ok) and the marker closes the move. This is the row the durable fingerprint exists for.
    keychain.fail_delete = None;
    let mut second = FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut second, &mut journal), Outcome::Nothing);
    assert_eq!(keychain.entries(), 0, "the leftover is retired");
    assert!(journal_state(&journal).migrated, "and the marker is written");
    assert_eq!(second.asks.len(), 1, "one fresh presence question, and nothing was re-sent");
}

#[test]
fn a_crash_between_the_deletions_and_the_marker_converges_on_the_next_run() {
    // First run: every deletion reported ok and the MARKER write failed (the second save of the run). The keychain is
    // empty and the journal — acknowledgement AND fingerprint — is durable.
    let keychain = FakeKeychain::complete();
    let mut journal = FakeJournal { fail_save_at: Some(2), ..FakeJournal::default() };
    let mut engine = FakeEngine::scripted(vec![burst(&[status(false)]), burst(&[connected()]), burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!(keychain.entries(), 0, "the deletions had already happened");
    let saved = journal_state(&journal);
    assert!(saved.restore_acknowledged);
    assert_eq!(saved.restore_fingerprint.as_deref(), Some(OUR_FP));
    assert!(!saved.migrated);

    // Next run: an EMPTY keychain needs no fingerprint of its own; the journalled one still matches the engine, the
    // idempotent deletions are re-issued (all missing = ok) and the marker is written.
    let mut second = FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]);
    assert_eq!(run(&keychain, &mut second, &mut journal), Outcome::Nothing);
    assert_eq!(journal.confirms, 2, "EVERY run that deletes re-confirms, including the one that loads the journal");
    assert!(journal_state(&journal).migrated, "the marker closes the move");
    assert_eq!(second.asks.len(), 1, "one fresh presence question, and no restore is re-sent");
}

#[test]
fn a_replacement_triple_in_the_keychain_is_never_deleted() {
    let journalled = MigrationState { restore_acknowledged: true, restore_fingerprint: Some(OUR_FP.to_owned()), restore_entries: Some(our_entries()), ..MigrationState::default() };
    let stored = |keychain: &FakeKeychain, journal: &mut FakeJournal| run(keychain, &mut FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]), journal);
    // ALL-OR-NOTHING: another account's triple (all three differ) ⇒ nothing deleted, no marker, the run surfaces failed.
    let other = FakeKeychain::new(Some(("20405129", "9f3c1d9ae2b74c05d61fa8b3c0e7d294", ROTATED)));
    let mut journal = FakeJournal::with(journalled.clone());
    assert_eq!(stored(&other, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((other.entries(), journal_state(&journal).migrated), (3, false), "the replacement is the person's");
    let ours = FakeKeychain::complete();
    ours.write(secrets::TELEGRAM_SESSION, ROTATED).unwrap();
    let mut journal = FakeJournal::with(journalled.clone());
    assert_eq!(stored(&ours, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((ours.entries(), journal_state(&journal).migrated), (3, false), "one different present entry keeps them all");
    let partial = FakeKeychain::new(Some((API_ID, HASH, ROTATED)));
    partial.write(secrets::TELEGRAM_SESSION, SESSION).unwrap();
    partial.delete(secrets::TELEGRAM_API_ID).unwrap();
    let mut journal = FakeJournal::with(journalled.clone());
    assert_eq!(stored(&partial, &mut journal), Outcome::Nothing);
    assert_eq!((partial.entries(), journal_state(&journal).migrated), (0, true), "the remaining entries were ours");
    // One REMAINING entry replaced after a partial delete: nothing is deleted, no marker.
    let partial = FakeKeychain::new(Some((API_ID, HASH, ROTATED)));
    partial.delete(secrets::TELEGRAM_API_HASH).unwrap();
    let mut journal = FakeJournal::with(journalled);
    assert_eq!(stored(&partial, &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((partial.entries(), journal_state(&journal).migrated), (2, false), "the api id and the replaced session stay");
}

// ---- (m) a refusal nobody can fix is recorded and never re-sent ---

#[test]
fn a_deletion_needs_the_journal_reconfirmed_as_durable() {
    let keychain = FakeKeychain::complete();
    let journalled = MigrationState { restore_acknowledged: true, restore_fingerprint: Some(OUR_FP.to_owned()), restore_entries: Some(our_entries()), ..MigrationState::default() };
    let mut journal = FakeJournal { fail_confirm: true, ..FakeJournal::with(journalled) };
    assert_eq!(run(&keychain, &mut FakeEngine::scripted(vec![burst(&[status_stored(true, OUR_FP)])]), &mut journal), Outcome::Surface(Code::Failed));
    assert_eq!((keychain.entries(), journal.confirms, journal_state(&journal).migrated), (3, 1, false), "an unconfirmed journal deletes nothing");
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

// ---- an unreadable keychain ----------------------------------------------------------------------------------------

#[test]
fn an_unreadable_keychain_touches_nothing() {
    let keychain = FakeKeychain { fail_read: true, ..FakeKeychain::complete() };
    let mut journal = FakeJournal::default();
    let mut engine = FakeEngine::default();
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Surface(Code::Unavailable));
    assert!(engine.asks.is_empty());
    assert_eq!(keychain.entries(), 3);
    assert!(journal.state.is_none(), "no state is invented for a keychain nobody could read");
}

// ---- (n) no credential ever reaches a Debug line -------------------------------------------------------------------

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
    let state = MigrationState {
        migrated: true,
        restore_acknowledged: true,
        restore_fingerprint: Some(OUR_FP.to_owned()),
        restore_entries: Some(our_entries()),
        refused: Some(Code::Failed),
        retry_budget: 0,
    };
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
        "{{\"version\":1,\"migrated\":{},\"restoreAcknowledged\":{},\"restoreFingerprint\":{},\"restoreEntries\":{},\"refused\":{},\"retryBudget\":{}}}",
        state.migrated,
        state.restore_acknowledged,
        match &state.restore_fingerprint {
            Some(fingerprint) => format!("\"{fingerprint}\""),
            None => "null".to_owned(),
        },
        match &state.restore_entries {
            Some([api_id, api_hash, session]) => format!("{{\"apiId\":\"{api_id}\",\"apiHash\":\"{api_hash}\",\"session\":\"{session}\"}}"),
            None => "null".to_owned(),
        },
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
    let state = MigrationState {
        migrated: false,
        restore_acknowledged: true,
        restore_fingerprint: Some(OUR_FP.to_owned()),
        restore_entries: Some(our_entries()),
        refused: None,
        retry_budget: 2,
    };
    file.save(&state).expect("the state file is written");
    assert_eq!(std::fs::read_to_string(dir.join(STATE_FILE)).unwrap(), state_text(&state), "the persisted shape is the contract");
    assert_eq!(file.load(), Ok(Some(state)));
    // The marker and the refusal persist their own shapes, and only the file is left behind (no temp file).
    let marked = MigrationState {
        migrated: true,
        restore_acknowledged: true,
        restore_fingerprint: Some(ROTATED_FP.to_owned()),
        restore_entries: Some([entry_digest("apiId", API_ID), entry_digest("apiHash", HASH), entry_digest("session", ROTATED)]),
        refused: Some(Code::TelegramSessionInvalid),
        retry_budget: 0,
    };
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
        // Version 2 is not ours, and the FIVE-key shape of the previous slice is not either (version stayed 1, and no
        // file with the old shape ever existed on disk: this is a compatibility guard, not a migration).
        "{\"version\":2,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3,\"extra\":true}",
        "{\"version\":1,\"migrated\":\"yes\",\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":0,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3}",
        // The pair IS the durable proof: an acknowledgement without its fingerprint (or a fingerprint without the
        // acknowledgement) is a file this host never writes.
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"NOT-A-FINGERPRINT\",\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"6b19abc974aedf269c0d3c57ec1bce8\",\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"6B19ABC974AEDF269C0D3C57EC1BCE89\",\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"6b19abc974aedf269c0d3c57ec1bce89\",\"restoreEntries\":null,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":true,\"restoreFingerprint\":\"6b19abc974aedf269c0d3c57ec1bce89\",\"restoreEntries\":{\"apiId\":\"bda1067de101a2e03b072363524b41e9\",\"apiHash\":\"7865bc3c3fb5cbbd7367ae9c2ebc4a08\",\"session\":\"NOT-A-DIGEST\"},\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":\"6b19abc974aedf269c0d3c57ec1bce89\",\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":7,\"refused\":null,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":7,\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":\"rate_limited\",\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":\"session_conflict\",\"retryBudget\":3}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":4}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":-1}",
        "{\"version\":1,\"migrated\":false,\"restoreAcknowledged\":false,\"restoreFingerprint\":null,\"refused\":null,\"retryBudget\":3.5}",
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
    // The four call sites (ack, marker, refusal, budget): a failed directory step is an error at each of them.
    let ack = MigrationState { restore_acknowledged: true, restore_fingerprint: Some(OUR_FP.to_owned()), restore_entries: Some(our_entries()), ..MigrationState::default() };
    for (tag, kind, journalled, bursts, engine, expected, kept) in [
        ("dirs-ack", 1, None, vec![burst(&[status(false)]), burst(&[connected()])], EngineState::Reachable, Outcome::Surface(Code::Failed), 3),
        ("dirs-marker", 2, Some(ack), vec![burst(&[status_stored(true, OUR_FP)])], EngineState::Reachable, Outcome::Surface(Code::Failed), 0),
        ("dirs-refusal", 1, None, vec![burst(&[status(false)]), burst(&[error("telegram_session_invalid")])], EngineState::Reachable, Outcome::Surface(Code::Failed), 3),
        ("dirs-budget", 2, None, Vec::new(), EngineState::Unreachable, Outcome::RetryLater { retries_left: RETRY_BUDGET, code: None }, 3),
    ] {
        let dir = fresh_dir(tag);
        let mut file = FileState::new(&dir);
        if let Some(state) = &journalled {
            file.save(state).expect("the pre-written journal");
        }
        fail_dir(kind);
        let (keychain, mut scripted) = (FakeKeychain::complete(), FakeEngine::scripted(bursts));
        assert_eq!((run_with(&keychain, &mut scripted, &mut file, &Once::new(), engine), keychain.entries()), (expected, kept), "{tag}");
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[test]
fn confirm_durable_propagates_every_sync_error() {
    let dir = fresh_dir("confirm-durable");
    let mut file = FileState::new(&dir);
    file.save(&MigrationState::default()).expect("the journal is written");
    assert_eq!(FileState::confirm_durable(&mut FileState::new(&dir)), Ok(()), "a durable journal confirms");
    for kind in [3, 4, 5] {
        fail_dir(kind);
        assert_eq!(FileState::confirm_durable(&mut FileState::new(&dir)), Err(StateError), "kind {kind}");
    }
    let _ = std::fs::remove_dir_all(dir);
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
    assert_eq!(FileState::new(&dir).load().map(|state| state.is_some_and(|state| state.retry_budget == 1)), Ok(true), "kept, not unlinked");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_marked_island_answers_nothing_before_reading_the_keychain() {
    // R3-002: the marker is honoured BEFORE the keychain, so a marked island whose keychain cannot be read is done.
    let keychain = FakeKeychain { fail_read: true, ..FakeKeychain::complete() };
    let mut journal = FakeJournal::with(MigrationState { migrated: true, ..MigrationState::default() });
    let mut engine = FakeEngine::scripted(Vec::new());
    assert_eq!(run(&keychain, &mut engine, &mut journal), Outcome::Nothing);
    assert!(engine.asks.is_empty(), "nothing is asked");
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
    let first = MigrationState {
        restore_acknowledged: true,
        restore_fingerprint: Some(OUR_FP.to_owned()),
        restore_entries: Some(our_entries()),
        ..MigrationState::default()
    };
    file.save(&first).unwrap();
    let before = std::fs::read(dir.join(STATE_FILE)).unwrap();
    // A leftover temp file under OUR name makes the next create_new fail: the write is refused and the old file stays.
    std::fs::write(dir.join(format!(".{STATE_FILE}.{}.tmp", std::process::id())), b"poison").unwrap();
    assert_eq!(file.save(&MigrationState { migrated: true, ..MigrationState::default() }), Err(StateError));
    assert_eq!(std::fs::read(dir.join(STATE_FILE)).unwrap(), before, "the previous state is byte-identical");
    assert_eq!(file.load(), Ok(Some(first)), "and it is still the state the host reads");
    let _ = std::fs::remove_dir_all(dir);
}
