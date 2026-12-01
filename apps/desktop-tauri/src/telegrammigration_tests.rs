//! K3-09 M3 (S1) — the migration decision, one test per invariant of `telegrammigration.rs`.
//!
//! Everything here is a fake: no keychain, no socket, no clock, no engine. The fixtures are made-up credentials that
//! exist only in this file, so a failure can never print (or point at) a real account.
use crate::agentclient::SecretValue;
use crate::telegrammigration::{
    Context, DeleteReport, EngineState, Event, KeychainState, Migration, Presence, RestoreOutcome, TelegramState, Triple,
    Action, Code, KEYCHAIN_ENTRIES,
};

const API_ID: u64 = 20_405_128;
const HASH: &str = "8f3c1d9ae2b74c05d61fa8b3c0e7d294";
const SESSION: &str = "AQAAAAAabcdef0123456789+/base64sessionstring==";
const ROTATED: &str = "AQAAAAArotated0123456789+/base64sessionstring==";

fn triple() -> Triple {
    Triple::new(API_ID, HASH, SESSION).expect("the fixture triple is on-contract")
}
fn session(raw: &str) -> SecretValue {
    SecretValue::new(raw).expect("a fixture session is a value")
}
fn complete() -> KeychainState {
    KeychainState::Complete(triple())
}
fn ctx(keychain: KeychainState, engine: EngineState, telegram: TelegramState, marker: bool) -> Context {
    Context { keychain, engine, telegram, marker }
}
fn start(keychain: KeychainState, engine: EngineState) -> (Migration, Vec<Action>) {
    let mut m = Migration::new();
    let actions = m.plan(&ctx(keychain, engine, TelegramState::Disconnected, false));
    (m, actions)
}
/// A run taken to the point where the presence question is in flight.
fn at_presence() -> Migration {
    let (m, actions) = start(complete(), EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus], "a complete triple asks the engine first");
    m
}
/// A run that reached `AwaitingDelete` (present:true observed before any restore).
fn at_delete() -> Migration {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries]);
    m
}

// ----- (e) the marker ---------------------------------------------------------------------------------------------

#[test]
fn a_marker_means_there_is_nothing_left_to_do() {
    for engine in [EngineState::Unreachable, EngineState::NotNegotiated, EngineState::Reachable] {
        let mut m = Migration::new();
        assert_eq!(m.plan(&ctx(complete(), engine, TelegramState::Connected, true)), vec![Action::Nothing], "{engine:?}");
        assert_eq!(m.phase_name(), "done");
    }
}

#[test]
fn a_run_after_the_marker_is_still_nothing() {
    let mut m = Migration::new();
    assert_eq!(m.plan(&ctx(complete(), EngineState::Reachable, TelegramState::Connected, true)), vec![Action::Nothing]);
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new(), "the machine is done and never reopens");
}

// ----- (c) a complete triple is the only thing that can be sent ---------------------------------------------------

#[test]
fn a_partial_triple_never_restores_and_an_absent_engine_deletes_nothing() {
    // R4-002: the old rule stopped at `Nothing`; that is now the `absent` branch of the presence question.
    let (mut m, actions) = start(KeychainState::Partial, EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus], "a partial triple is never a restore: only the question is sent");
    assert_eq!(m.observe(Event::SecretStatus(Presence::Absent)), vec![Action::Nothing], "nothing sent, nothing deleted");
    assert!(Triple::new(API_ID, HASH, "").is_none(), "an empty session is not a triple");
    assert!(Triple::new(API_ID, "", SESSION).is_none(), "no api hash, no triple");
    assert!(Triple::new(0, HASH, SESSION).is_none(), "api id 0 is off-contract");
    assert!(Triple::new(API_ID, &HASH.to_uppercase(), SESSION).is_none(), "the api hash is lowercase hex");
    assert!(Triple::new(API_ID, HASH, "sesión").is_none(), "the session is printable ASCII");
}

#[test]
fn a_halfway_delete_converges_through_a_partial_keychain() {
    // First run: presence was proved, one of the three deletions refused, so no marker was written.
    let mut first = at_delete();
    let refused = DeleteReport { api_id: true, api_hash: false, session: true };
    assert_eq!(first.observe(Event::KeychainDeleted(refused)), vec![Action::Surface(Code::Failed)], "no marker: the run stops");
    // Second run, same account: the keychain reads Partial and the engine still holds the session.
    let (mut second, actions) = start(KeychainState::Partial, EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries], "the leftovers are redundant copies");
    assert_eq!(second.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker], "an entry already gone reports ok");
    assert_eq!(second.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
}

#[test]
fn a_partial_triple_with_an_unknown_presence_retries_later() {
    let (mut m, actions) = start(KeychainState::Partial, EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(Presence::Unknown)), vec![Action::RetryLater], "not a proof: nothing is deleted");
}

#[test]
fn an_engine_that_cannot_serve_the_secret_lane_gets_nothing() {
    assert_eq!(start(complete(), EngineState::Unreachable).1, vec![Action::RetryLater]);
    assert_eq!(start(complete(), EngineState::NotNegotiated).1, vec![Action::Surface(Code::Unavailable)]);
    for engine in [EngineState::Unreachable, EngineState::NotNegotiated] {
        let (_, actions) = start(complete(), engine);
        assert!(!actions.iter().any(|a| matches!(a, Action::SendRestore(_) | Action::DeleteKeychainEntries)), "{engine:?}");
    }
}

// ----- (d) both copies exist: the engine wins --------------------------------------------------------------------

#[test]
fn the_engine_copy_wins_and_no_restore_is_sent_over_it() {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries]);
    assert_eq!(m.phase_name(), "awaiting_delete");
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    assert_eq!(m.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
    assert_eq!(m.phase_name(), "done");
}

#[test]
fn a_keychain_with_nothing_to_migrate_still_lands_the_marker_when_the_engine_has_it() {
    let (mut m, actions) = start(KeychainState::Absent, EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus], "one read-only question, nothing sent");
    assert_eq!(m.observe(Event::SecretStatus(Presence::Absent)), vec![Action::Nothing], "nothing to migrate and nothing to prove");
}

#[test]
fn a_crash_between_the_deletions_and_the_marker_converges() {
    // First run: the keychain is retired, and the marker never got written.
    let mut first = at_delete();
    assert_eq!(first.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    // Second run: no keychain entries at all, no marker.
    let (mut second, actions) = start(KeychainState::Absent, EngineState::Reachable);
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries], "deleting an absent entry is a no-op");
    assert_eq!(second.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    assert_eq!(second.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
}

// ----- (a) presence is the only proof ---------------------------------------------------------------------------

#[test]
fn the_restore_is_only_sent_when_the_engine_has_nothing() {
    let mut m = at_presence();
    let actions = m.observe(Event::SecretStatus(Presence::Absent));
    assert_eq!(actions, vec![Action::SendRestore(triple())]);
    assert_eq!(m.phase_name(), "awaiting_restore");
}

#[test]
fn deletion_waits_for_the_presence_proof_after_a_successful_restore() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(Presence::Absent));
    assert_eq!(m.observe(Event::Restore(RestoreOutcome::Ok)), vec![Action::AskSecretStatus], "the restore itself proves nothing");
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries]);
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
}

#[test]
fn a_restore_the_engine_did_not_persist_deletes_nothing() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(Presence::Absent));
    m.observe(Event::Restore(RestoreOutcome::Ok));
    assert_eq!(m.observe(Event::SecretStatus(Presence::Absent)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done", "the triple stays: nothing was proved");
}

#[test]
fn an_unknown_presence_never_deletes_and_is_asked_again() {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(Presence::Unknown)), vec![Action::RetryLater]);
    assert_eq!(m.phase_name(), "awaiting_presence");
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries], "a real answer afterwards still counts");
}

// ----- (b) a rotated session is replaced before anything is deleted -----------------------------------------------

#[test]
fn a_rotated_session_replaces_the_keychain_copy_before_any_deletion() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(Presence::Absent));
    assert_eq!(m.observe(Event::Restore(RestoreOutcome::Rotated(session(ROTATED)))), vec![Action::StoreRotatedSession(session(ROTATED))]);
    assert_eq!(m.phase_name(), "awaiting_rotated");
    assert_eq!(m.observe(Event::RotatedSessionStored(true)), vec![Action::AskSecretStatus], "the rotated copy is stored before the proof");
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), vec![Action::DeleteKeychainEntries]);
}

#[test]
fn a_rotated_session_that_cannot_be_stored_deletes_nothing() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(Presence::Absent));
    m.observe(Event::Restore(RestoreOutcome::Rotated(session(ROTATED))));
    assert_eq!(m.observe(Event::RotatedSessionStored(false)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done");
}

// ----- (f) every failure keeps the triple and surfaces only a closed code ----------------------------------------

#[test]
fn a_refused_restore_keeps_the_triple_and_surfaces_the_code() {
    for code in [Code::TelegramSessionInvalid, Code::BadRequest, Code::StoreNotPrivate, Code::Failed, Code::TelegramCredentialsInvalid] {
        let mut m = at_presence();
        m.observe(Event::SecretStatus(Presence::Absent));
        let actions = m.observe(Event::Restore(RestoreOutcome::Refused(code)));
        assert_eq!(actions, vec![Action::Surface(code)], "{code:?}");
        assert_eq!(m.phase_name(), "done");
        assert!(!format!("{actions:?}").contains(HASH) && !format!("{actions:?}").contains(SESSION));
    }
}

#[test]
fn a_transient_refusal_also_asks_to_retry_later() {
    for code in [Code::Paused, Code::RateLimited, Code::TelegramFloodWait, Code::TelegramUnavailable, Code::Unavailable] {
        assert!(code.retryable(), "{code:?}");
        let mut m = at_presence();
        m.observe(Event::SecretStatus(Presence::Absent));
        assert_eq!(m.observe(Event::Restore(RestoreOutcome::Refused(code))), vec![Action::Surface(code), Action::RetryLater]);
    }
    for code in [Code::TelegramSessionInvalid, Code::BadRequest, Code::Failed, Code::StoreNotPrivate, Code::TelegramAlreadyConnected] {
        assert!(!code.retryable(), "{code:?}");
    }
}

#[test]
fn a_connected_engine_that_did_not_persist_is_not_restored_over() {
    let mut m = Migration::new();
    let actions = m.plan(&ctx(complete(), EngineState::Reachable, TelegramState::Connected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(Presence::Absent)), vec![Action::Surface(Code::TelegramAlreadyConnected)], "a restore would be refused; the keychain is the only durable copy");
    assert_eq!(m.phase_name(), "done");
}

// ----- (h) the marker waits for every entry ---------------------------------------------------------------------

#[test]
fn the_marker_waits_until_all_three_entries_report_ok() {
    for report in [
        DeleteReport { api_id: false, api_hash: true, session: true },
        DeleteReport { api_id: true, api_hash: false, session: true },
        DeleteReport { api_id: true, api_hash: true, session: false },
        DeleteReport::all(false),
    ] {
        let mut m = at_delete();
        let actions = m.observe(Event::KeychainDeleted(report));
        assert_eq!(actions, vec![Action::Surface(Code::Failed)], "{report:?}");
        assert_eq!(m.phase_name(), "done");
        assert_eq!(report.failed_entries().len(), 3 - [report.api_id, report.api_hash, report.session].iter().filter(|ok| **ok).count());
    }
    assert_eq!(KEYCHAIN_ENTRIES, [crate::secrets::TELEGRAM_API_ID, crate::secrets::TELEGRAM_API_HASH, crate::secrets::TELEGRAM_SESSION]);
    assert_eq!(DeleteReport::all(true).failed_entries(), Vec::<&'static str>::new());
}

#[test]
fn a_marker_that_could_not_be_written_surfaces_a_code_and_stops() {
    let mut m = at_delete();
    m.observe(Event::KeychainDeleted(DeleteReport::all(true)));
    assert_eq!(m.observe(Event::MarkerWritten(false)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done", "a later run converges: nothing left to delete, presence still present");
}

// ----- (g) no secret in any Debug -------------------------------------------------------------------------------

#[test]
fn no_secret_ever_appears_in_a_debug_line() {
    let secrets = [HASH, SESSION, ROTATED];
    let printed = [
        format!("{:?}", triple()),
        format!("{:?}", KeychainState::Complete(triple())),
        format!("{:?}", ctx(complete(), EngineState::Reachable, TelegramState::Connected, false)),
        format!("{:?}", Event::Restore(RestoreOutcome::Rotated(session(ROTATED)))),
        format!("{:?}", Event::Restore(RestoreOutcome::Refused(Code::Failed))),
        format!("{:?}", Action::SendRestore(triple())),
        format!("{:?}", Action::StoreRotatedSession(session(ROTATED))),
        format!("{:?}", Action::Surface(Code::TelegramSessionInvalid)),
        format!("{:?}", Migration::new()),
        format!("{:?}", DeleteReport::all(true)),
    ];
    for line in &printed {
        for secret in secrets {
            assert!(!line.contains(secret), "a credential reached a Debug line: {line}");
        }
    }
    assert_eq!(format!("{:?}", session(SESSION)), "<redacted>");
}

#[test]
fn the_closed_vocabulary_is_the_documents() {
    for code in [
        "bad_request",
        "store_not_private",
        "unavailable",
        "failed",
        "rate_limited",
        "paused",
        "telegram_session_invalid",
        "telegram_already_connected",
        "telegram_flood_wait",
        "telegram_credentials_invalid",
        "telegram_unavailable",
        "telegram_failed",
    ] {
        let parsed = Code::from_wire(code).unwrap_or_else(|| panic!("{code} is a closed code"));
        assert_eq!(parsed.as_str(), code);
    }
    for invented in ["", "telegram_anything", "Success", "failed "] {
        assert!(Code::from_wire(invented).is_none(), "{invented:?} is not a code");
    }
}

#[test]
fn an_event_the_machine_did_not_ask_for_changes_nothing() {
    let mut m = Migration::new();
    assert_eq!(m.observe(Event::SecretStatus(Presence::Present)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "start");
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new());
}
