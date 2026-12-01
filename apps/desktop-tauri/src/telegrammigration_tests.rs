//! K3-09 M3 (S1/S2a) — the migration decision, one test per invariant of `telegrammigration.rs`.
//!
//! Everything here is a fake: no keychain, no socket, no clock, no engine. The fixtures are made-up credentials that
//! exist only in this file, so a failure can never print (or point at) a real account.
use crate::agentclient::SecretValue;
use crate::telegrammigration::{
    Action, Code, Context, DeleteReport, EngineState, Event, KeychainState, Migration, RestoreOutcome, StatusAnswer,
    TelegramState, Triple, KEYCHAIN_ENTRIES, RETRY_BUDGET,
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
/// A context with no ownership journal: nothing of ours is known to be in the engine's store.
fn ctx(keychain: KeychainState, engine: EngineState, telegram: TelegramState, marker: bool) -> Context {
    Context { keychain, engine, telegram, marker, restore_acknowledged: false, retry_budget: RETRY_BUDGET }
}
/// The same context, with the ownership journal written by an earlier run (rule d'').
fn journalled(mut ctx: Context) -> Context {
    ctx.restore_acknowledged = true;
    ctx
}
fn start(ctx: &Context) -> (Migration, Vec<Action>) {
    let mut m = Migration::new();
    let actions = m.plan(ctx);
    (m, actions)
}
/// A run taken to the point where the presence question is in flight.
fn at_presence() -> Migration {
    let (m, actions) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus], "a complete triple asks the engine first");
    m
}
/// A run that reached `AwaitingDelete` with the ownership journal in place (the only way a deletion is allowed).
fn at_delete() -> Migration {
    let (mut m, actions) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
    m
}

// ----- (e) the marker ---------------------------------------------------------------------------------------------

#[test]
fn a_marker_means_there_is_nothing_left_to_do() {
    for engine in [EngineState::Unreachable, EngineState::NotNegotiated, EngineState::Reachable] {
        for journal in [false, true] {
            let mut c = ctx(complete(), engine, TelegramState::Connected, true);
            c.restore_acknowledged = journal;
            let (m, actions) = start(&c);
            assert_eq!(actions, vec![Action::Nothing], "{engine:?}");
            assert_eq!(m.phase_name(), "done");
        }
    }
}

#[test]
fn a_run_after_the_marker_is_still_nothing() {
    let (mut m, actions) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Connected, true)));
    assert_eq!(actions, vec![Action::Nothing]);
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new(), "the machine is done and never reopens");
}

// ----- (c) a complete triple is the only thing that can be sent ---------------------------------------------------

#[test]
fn a_partial_triple_never_restores_and_an_absent_engine_deletes_nothing() {
    // R4-002: the old rule stopped at `Nothing`; that is now the `absent` branch of the presence question.
    let (mut m, actions) = start(&ctx(KeychainState::Partial, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus], "a partial triple is never a restore: only the question is sent");
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Nothing], "nothing sent, nothing deleted");
    assert!(Triple::new(API_ID, HASH, "").is_none(), "an empty session is not a triple");
    assert!(Triple::new(API_ID, "", SESSION).is_none(), "no api hash, no triple");
    assert!(Triple::new(0, HASH, SESSION).is_none(), "api id 0 is off-contract");
    assert!(Triple::new(API_ID, &HASH.to_uppercase(), SESSION).is_none(), "the api hash is lowercase hex");
    assert!(Triple::new(API_ID, HASH, "sesión").is_none(), "the session is printable ASCII");
}

#[test]
fn a_partial_triple_with_an_unknown_presence_retries_later() {
    let (mut m, actions) = start(&ctx(KeychainState::Partial, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater], "not a proof: nothing is deleted");
}

#[test]
fn an_engine_that_cannot_serve_the_secret_lane_gets_nothing() {
    for engine in [EngineState::Unreachable, EngineState::NotNegotiated] {
        let (_, actions) = start(&ctx(complete(), engine, TelegramState::Disconnected, false));
        assert!(!actions.iter().any(|a| matches!(a, Action::SendRestore(_) | Action::DeleteKeychainEntries)), "{engine:?}");
    }
    assert_eq!(start(&ctx(complete(), EngineState::Unreachable, TelegramState::Disconnected, false)).1, vec![Action::RetryLater]);
    assert_eq!(start(&ctx(complete(), EngineState::NotNegotiated, TelegramState::Disconnected, false)).1, vec![Action::Surface(Code::Unavailable)]);
}

// ----- (a)/(d) presence is only half the proof: the journal is the other half --------------------------------

#[test]
fn a_presence_without_the_ownership_journal_is_a_conflict() {
    // The engine holds A session (its store is only ever written when it is empty or already holds exactly the session
    // being restored), but nothing tells us it is OURS. Deleting the keychain here would leave our session authorised
    // on Telegram with no way to log it out, so nothing is touched and no marker claims a migration that did not happen.
    for keychain in [complete(), KeychainState::Partial, KeychainState::Absent] {
        let (mut m, actions) = start(&ctx(keychain.clone(), EngineState::Reachable, TelegramState::Disconnected, false));
        assert_eq!(actions, vec![Action::AskSecretStatus]);
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::Surface(Code::SessionConflict)], "{keychain:?}");
        assert_eq!(m.phase_name(), "done", "the person decides later: the run stops here");
        assert!(!m.ownership_established(), "no journal is written for a session we cannot claim");
        assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new(), "a conflict never deletes");
    }
    assert_eq!(Code::SessionConflict.as_str(), "session_conflict");
}

#[test]
fn a_presence_with_the_ownership_journal_deletes_and_marks() {
    let mut m = at_delete();
    assert!(m.ownership_established());
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    assert_eq!(m.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
    assert_eq!(m.phase_name(), "done");
}

#[test]
fn a_halfway_delete_converges_through_a_partial_keychain() {
    // First run: ownership was established (the restore was journalled), presence proved, one of the three deletions
    // refused, so no marker was written.
    let mut first = at_delete();
    let refused = DeleteReport { api_hash: false, ..DeleteReport::all(true) };
    assert_eq!(first.observe(Event::KeychainDeleted(refused)), vec![Action::Surface(Code::Failed)], "no marker: the run stops");
    // Second run, same account: the keychain reads Partial, the journal is still there and the engine still has it.
    let (mut second, actions) = start(&journalled(ctx(KeychainState::Partial, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries], "the leftovers are redundant copies");
    assert_eq!(second.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker], "an entry already gone reports ok");
    assert_eq!(second.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
}

#[test]
fn a_keychain_with_nothing_to_migrate_deletes_nothing_and_claims_nothing() {
    // Nothing in the keychain, nothing journalled, and the engine holds a session: that session is not ours to claim.
    let (mut m, actions) = start(&ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus], "one read-only question, nothing sent");
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::Surface(Code::SessionConflict)]);
    // With the journal, the same run converges: deleting an absent entry is a no-op and the marker closes the move.
    let (mut owned, actions) = start(&journalled(ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(owned.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
    assert_eq!(owned.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    // And with neither keychain nor engine there was never anything to migrate.
    let (mut nothing, _) = start(&ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(nothing.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Nothing]);
}

#[test]
fn a_crash_between_the_deletions_and_the_marker_converges() {
    // First run: the keychain is retired, and the marker never got written (the journal did, by then).
    let mut first = at_delete();
    assert_eq!(first.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    // Second run: no keychain entries at all, the journal is there, no marker.
    let (mut second, actions) = start(&journalled(ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
    assert_eq!(second.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    assert_eq!(second.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
}

// ----- (a)/(j) the restore is sent only into an empty store, and answered by one frame -----------------------

#[test]
fn the_restore_is_only_sent_when_the_engine_has_nothing() {
    let mut m = at_presence();
    let actions = m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(actions, vec![Action::SendRestore(triple())]);
    assert_eq!(m.phase_name(), "awaiting_restore");
}

#[test]
fn a_successful_restore_is_journalled_before_the_presence_question() {
    // The order IS the rule: ownership is made durable (0600 in the island dir) before the question that can lead to a
    // deletion, so a crash right after this point converges on the next run (rule d''/e).
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)),
        vec![Action::RecordRestoreAcknowledged, Action::AskSecretStatus],
        "the journal is written BEFORE the presence question"
    );
    assert!(m.ownership_established());
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
}

#[test]
fn a_restore_the_engine_did_not_persist_deletes_nothing() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    m.observe(Event::RestoreAnswered(RestoreOutcome::Ok));
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done", "the triple stays: nothing was proved");
}

#[test]
fn an_unknown_presence_never_deletes_and_is_asked_again() {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    assert_eq!(m.phase_name(), "awaiting_presence");
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::Surface(Code::SessionConflict)], "a real answer afterwards still counts");
    let (mut owned, _) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(owned.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    assert_eq!(owned.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries], "a real answer afterwards still counts");
}

#[test]
fn a_bad_request_to_the_presence_ask_is_a_peer_without_the_lane() {
    // There is no `ready.features.secrets` yet: the peer without the secret lane is detected by its answer.
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::NotNegotiated)), vec![Action::Surface(Code::Unavailable)]);
    assert_eq!(m.phase_name(), "done");
    assert!(!m.ownership_established());
}

#[test]
fn an_unsolicited_connected_status_never_answers_the_restore() {
    // Another client's `telegram_status{connected}` broadcast can arrive BEFORE the reply to our own restore.
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(m.phase_name(), "awaiting_restore");
    assert_eq!(m.observe(Event::TelegramState(TelegramState::Connected)), Vec::<Action>::new(), "an observation is not an answer");
    assert_eq!(m.phase_name(), "awaiting_restore", "the restore is still open");
    assert!(!m.ownership_established(), "an observation proves nothing");
    // ... and the real answer is still the one that decides.
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)),
        vec![Action::RecordRestoreAcknowledged, Action::AskSecretStatus]
    );
    // The same after the restore: a status never deletes and never closes the question.
    assert_eq!(m.observe(Event::TelegramState(TelegramState::Connected)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "awaiting_presence");
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
}

#[test]
fn an_unsolicited_status_before_the_ask_never_sends_a_restore_it_could_not_take() {
    // A broadcast `connected` observed while the presence question is open makes the read-only state fresher, so a
    // restore is not sent over a session the engine would refuse — and nothing is deleted on the strength of it.
    let (mut m, actions) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::TelegramState(TelegramState::Connected)), Vec::<Action>::new());
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::TelegramAlreadyConnected)]);
    assert_eq!(m.phase_name(), "done");
}

// ----- (b) a rotated session is replaced before anything is deleted -----------------------------------------------

#[test]
fn a_rotated_session_replaces_the_keychain_copy_before_any_deletion() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Rotated(session(ROTATED)))),
        vec![Action::StoreRotatedSession(session(ROTATED))],
        "nothing is journalled before the rotated copy is durable"
    );
    assert_eq!(m.phase_name(), "awaiting_rotated");
    assert!(!m.ownership_established());
    assert_eq!(
        m.observe(Event::RotatedSessionStored(true)),
        vec![Action::RecordRestoreAcknowledged, Action::AskSecretStatus],
        "stored first, journalled second, asked third"
    );
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), vec![Action::DeleteKeychainEntries]);
}

#[test]
fn a_rotated_session_that_cannot_be_stored_deletes_nothing_and_journals_nothing() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    m.observe(Event::RestoreAnswered(RestoreOutcome::Rotated(session(ROTATED))));
    assert_eq!(m.observe(Event::RotatedSessionStored(false)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done");
    assert!(!m.ownership_established(), "a failed store never records ownership");
}

// ----- (f)/(i) every failure keeps the triple and surfaces only a closed code ------------------------------------

#[test]
fn a_refused_restore_keeps_the_triple_and_surfaces_the_code() {
    for (code, expected) in [
        (Code::TelegramSessionInvalid, vec![Action::Surface(Code::TelegramSessionInvalid), Action::RecordRefused(Code::TelegramSessionInvalid)]),
        (Code::StoreNotPrivate, vec![Action::Surface(Code::StoreNotPrivate), Action::RecordRefused(Code::StoreNotPrivate)]),
        (Code::Failed, vec![Action::Surface(Code::Failed), Action::RecordRefused(Code::Failed)]),
        (Code::TelegramCredentialsInvalid, vec![Action::Surface(Code::TelegramCredentialsInvalid), Action::RecordRefused(Code::TelegramCredentialsInvalid)]),
        (Code::TelegramAlreadyConnected, vec![Action::Surface(Code::TelegramAlreadyConnected), Action::RecordRefused(Code::TelegramAlreadyConnected)]),
    ] {
        let mut m = at_presence();
        m.observe(Event::SecretStatus(StatusAnswer::Absent));
        let actions = m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(code)));
        assert_eq!(actions, expected, "{code:?}");
        assert_eq!(m.phase_name(), "done");
        assert!(!m.ownership_established(), "{code:?}: a refusal is not an ownership");
        assert!(!format!("{actions:?}").contains(HASH) && !format!("{actions:?}").contains(SESSION));
    }
}

#[test]
fn a_restore_bad_request_is_a_peer_without_the_lane_and_invents_nothing() {
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::BadRequest))), vec![Action::Surface(Code::Unavailable)]);
    assert_eq!(m.phase_name(), "done");
}

#[test]
fn a_transient_refusal_also_asks_to_retry_later() {
    for code in [Code::Paused, Code::RateLimited, Code::TelegramFloodWait, Code::TelegramUnavailable, Code::Unavailable] {
        assert!(code.retryable(), "{code:?}");
        let mut m = at_presence();
        m.observe(Event::SecretStatus(StatusAnswer::Absent));
        assert_eq!(m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(code))), vec![Action::Surface(code), Action::RetryLater]);
    }
    for code in [Code::TelegramSessionInvalid, Code::BadRequest, Code::Failed, Code::StoreNotPrivate, Code::TelegramAlreadyConnected, Code::SessionConflict] {
        assert!(!code.retryable(), "{code:?}");
    }
}

#[test]
fn a_dead_credential_is_recorded_so_it_is_not_resent() {
    // S2 obligation 10: `telegram_session_invalid` cannot be fixed by running the same migration again.
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::TelegramSessionInvalid))),
        vec![Action::Surface(Code::TelegramSessionInvalid), Action::RecordRefused(Code::TelegramSessionInvalid)]
    );
    assert!(!m.ownership_established());
}

#[test]
fn the_retry_budget_is_bounded_per_run() {
    // Rule (i): the engine allows 30 secret frames per minute per connection, so a run that keeps learning nothing stops.
    let (mut m, _) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false));
    for attempt in 1..=RETRY_BUDGET {
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater], "attempt {attempt}");
        assert_eq!(m.phase_name(), "awaiting_presence");
    }
    assert_eq!(
        m.observe(Event::SecretStatus(StatusAnswer::Unknown)),
        vec![Action::Surface(Code::Unavailable)],
        "the budget is spent: one closed code and the run ends"
    );
    assert_eq!(m.phase_name(), "done");
    // A host that hands in a bigger budget cannot raise it: the cap is the machine's.
    let mut generous = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    generous.retry_budget = u8::MAX;
    let (mut m, _) = start(&generous);
    for _ in 0..RETRY_BUDGET {
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    }
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::Surface(Code::Unavailable)]);
    // An unreachable engine spends the same budget.
    let mut unreachable = ctx(complete(), EngineState::Unreachable, TelegramState::Disconnected, false);
    unreachable.retry_budget = 0;
    assert_eq!(start(&unreachable).1, vec![Action::Surface(Code::Unavailable)]);
}

#[test]
fn a_connected_engine_that_did_not_persist_is_not_restored_over() {
    let (mut m, actions) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Connected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::TelegramAlreadyConnected)], "a restore would be refused; the keychain is the only durable copy");
    assert_eq!(m.phase_name(), "done");
}

#[test]
fn a_journalled_ownership_with_an_empty_store_does_not_resend_the_restore() {
    // The journal says the engine acknowledged OUR restore and its store is empty now: the two facts disagree, nothing
    // is re-sent and the keychain stays the durable copy.
    let (mut m, actions) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done");
}

// ----- (h) the marker waits for every entry ---------------------------------------------------------------------

#[test]
fn the_marker_waits_until_all_three_entries_report_ok() {
    for report in [
        DeleteReport { api_id: false, ..DeleteReport::all(true) },
        DeleteReport { api_hash: false, ..DeleteReport::all(true) },
        DeleteReport { session: false, ..DeleteReport::all(true) },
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
        format!("{:?}", journalled(ctx(complete(), EngineState::Reachable, TelegramState::Connected, false))),
        format!("{:?}", Event::RestoreAnswered(RestoreOutcome::Rotated(session(ROTATED)))),
        format!("{:?}", Event::RestoreAnswered(RestoreOutcome::Refused(Code::Failed))),
        format!("{:?}", Action::SendRestore(triple())),
        format!("{:?}", Action::StoreRotatedSession(session(ROTATED))),
        format!("{:?}", Action::Surface(Code::TelegramSessionInvalid)),
        format!("{:?}", Action::RecordRestoreAcknowledged),
        format!("{:?}", Action::RecordRefused(Code::TelegramSessionInvalid)),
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
        "session_conflict",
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
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Present)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "start");
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new());
    assert_eq!(m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "start", "nothing was asked, so nothing happened and nothing moved");
}

// ----- brute force: every state × every event × every phase ------------------------------------------------------

/// The candidate events, including the ones no phase asked for and the ones that must never prove anything.
fn every_event() -> Vec<Event> {
    vec![
        Event::SecretStatus(StatusAnswer::Present),
        Event::SecretStatus(StatusAnswer::Absent),
        Event::SecretStatus(StatusAnswer::Unknown),
        Event::SecretStatus(StatusAnswer::NotNegotiated),
        Event::RestoreAnswered(RestoreOutcome::Ok),
        Event::RestoreAnswered(RestoreOutcome::Rotated(session(ROTATED))),
        Event::RestoreAnswered(RestoreOutcome::Refused(Code::RateLimited)),
        Event::RestoreAnswered(RestoreOutcome::Refused(Code::TelegramSessionInvalid)),
        Event::RestoreAnswered(RestoreOutcome::Refused(Code::BadRequest)),
        Event::RotatedSessionStored(true),
        Event::RotatedSessionStored(false),
        Event::KeychainDeleted(DeleteReport::all(true)),
        Event::KeychainDeleted(DeleteReport { session: false, ..DeleteReport::all(true) }),
        Event::MarkerWritten(true),
        Event::MarkerWritten(false),
        Event::TelegramState(TelegramState::Connected),
        Event::TelegramState(TelegramState::Disconnected),
    ]
}

/// What the path has established so far: everything a violation needs to know, tracked independently of the machine.
struct Path {
    /// The ownership journal: `ctx.restore_acknowledged` or a `RecordRestoreAcknowledged` this walk produced.
    owned: bool,
    /// The answer to the presence question that was just observed, when the event was one (`None` for any other).
    answer: Option<StatusAnswer>,
    /// The read-only Telegram state the walk has observed so far.
    telegram: TelegramState,
}

fn brute_force_check(ctx: &Context, m: &Migration, actions: &[Action], path: &Path) {
    let owned = path.owned || ctx.restore_acknowledged;
    let deletes = actions.contains(&Action::DeleteKeychainEntries);
    let restore = actions.iter().find_map(|a| match a {
        Action::SendRestore(t) => Some(t),
        _ => None,
    });
    let marker = actions.contains(&Action::WriteMarker);
    let conflict = actions.contains(&Action::Surface(Code::SessionConflict));
    // (a) a deletion needs BOTH halves: a fresh `present:true` answered the open question, and the ownership journal.
    assert!(!deletes || path.answer == Some(StatusAnswer::Present), "a deletion without a fresh `present` answer: {actions:?}");
    assert!(!deletes || owned, "a deletion without the ownership journal: {actions:?}");
    assert!(!deletes || !ctx.marker, "a deletion after the marker: {actions:?}");
    // (c)/(a) a restore needs the triple, an empty store, no journalled ownership and no connected engine.
    if let Some(sent) = restore {
        assert!(ctx.keychain.triple().is_some(), "a restore without a keychain triple: {actions:?}");
        assert_eq!(Some(sent), ctx.keychain.triple(), "a restore carries exactly the keychain triple");
        assert_eq!(path.answer, Some(StatusAnswer::Absent), "a restore without an `absent` answer: {actions:?}");
        assert!(!owned, "a restore over a journalled ownership: {actions:?}");
        assert!(!ctx.marker, "a restore after the marker: {actions:?}");
        assert_ne!(path.telegram, TelegramState::Connected, "a restore over a connected engine: {actions:?}");
    }
    // (d') a conflict never claims anything and never touches the keychain.
    assert!(!conflict || !deletes, "a conflict deleted something: {actions:?}");
    assert!(!conflict || !marker, "a conflict wrote the marker: {actions:?}");
    // (h) the marker is only ever written under an established ownership.
    assert!(!marker || owned, "a marker without ownership: {actions:?}");
    // (g) no credential in any Debug of a decision.
    if !actions.is_empty() {
        let printed = format!("{actions:?}{m:?}");
        for secret in [HASH, SESSION, ROTATED] {
            assert!(!printed.contains(secret), "a credential reached a Debug line: {printed}");
        }
    }
    // Out of phase: a machine that has not started or has finished answers nothing at all.
    if matches!(m.phase_name(), "start" | "done") {
        for event in every_event() {
            let mut idle = m.clone();
            assert!(idle.observe(event.clone()).is_empty(), "{} reacted to {event:?}", m.phase_name());
        }
    }
}

fn brute_force_walk(ctx: &Context, m: Migration, actions: &[Action], path: &Path, depth: u8) {
    brute_force_check(ctx, &m, actions, path);
    if depth == 0 {
        return;
    }
    for event in every_event() {
        let mut next = m.clone();
        let out = next.observe(event.clone());
        let owned = path.owned || out.contains(&Action::RecordRestoreAcknowledged);
        let answer = match event {
            Event::SecretStatus(answer) => Some(answer),
            _ => path.answer,
        };
        let telegram = match event {
            Event::TelegramState(state) => state,
            _ => path.telegram,
        };
        brute_force_walk(ctx, next, &out, &Path { owned, answer, telegram }, depth - 1);
    }
}

#[test]
fn the_brute_force_never_breaks_a_rule() {
    let keychains = [KeychainState::Absent, KeychainState::Partial, complete()];
    let engines = [EngineState::Unreachable, EngineState::NotNegotiated, EngineState::Reachable];
    let telegrams = [TelegramState::Disconnected, TelegramState::Connected];
    let mut states = 0;
    for keychain in keychains {
        for engine in engines {
            for telegram in telegrams {
                for marker in [false, true] {
                    for journal in [false, true] {
                        let mut ctx = ctx(keychain.clone(), engine, telegram, marker);
                        ctx.restore_acknowledged = journal;
                        states += 1;
                        let mut m = Migration::new();
                        let actions = m.plan(&ctx);
                        let path = Path { owned: ctx.restore_acknowledged, answer: None, telegram };
                        brute_force_walk(&ctx, m, &actions, &path, 3);
                    }
                }
            }
        }
    }
    assert_eq!(states, 3 * 3 * 2 * 2 * 2, "every combination was walked");
}
