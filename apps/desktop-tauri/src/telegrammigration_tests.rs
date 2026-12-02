//! K3-09 M3 (S1/S2a) — the migration decision, one test per invariant of `telegrammigration.rs`.
//!
//! Everything here is a fake: no keychain, no socket, no clock, no engine. The fixtures are made-up credentials that
//! exist only in this file, so a failure can never print (or point at) a real account.
//!
//! These are MACHINE-level tests: `StatusAnswer::Present { proved }` is an INPUT, so injecting `proved:true` proves a
//! transition, never that a production caller can reach it. Host proof construction and retirement recovery after a
//! halfway delete or a crash are FUTURE work (the retirement slice): the copy-only executor never builds a proof.
use crate::agentclient::SecretValue;
use crate::telegrammigration::{
    Action, Code, Context, DeleteReport, EngineState, Event, KeychainState, Migration, RestoreOutcome, StatusAnswer,
    TelegramState, Triple, KEYCHAIN_ENTRIES, RETRY_BUDGET,
};

const API_ID: u64 = 20_405_128;
const HASH: &str = "8f3c1d9ae2b74c05d61fa8b3c0e7d294";
const SESSION: &str = "AQAAAAAabcdef0123456789+/base64sessionstring==";
const ROTATED: &str = "AQAAAAArotated0123456789+/base64sessionstring==";
/// The closed vocabulary of PROTOCOL.md that the ENGINE can send: the secret-frame errors plus the Telegram refusals.
const SECRET_WIRE_CODES: [&str; 12] = [
    "bad_request",
    "store_not_private",
    "unavailable",
    "failed",
    "rate_limited",
    "paused",
    "telegram_session_invalid",
    "telegram_credentials_invalid",
    "telegram_already_connected",
    "telegram_flood_wait",
    "telegram_unavailable",
    "telegram_failed",
];
/// The island's OWN readings: the engine never sends them, so an `error` carrying one is not a documented refusal.
const ISLAND_CODES: [&str; 2] = ["session_conflict", "session_lost"];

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
/// A `present:true` THAT CARRIES the engine's ownership proof (rule m): the only answer that lets a deletion happen.
fn present() -> StatusAnswer {
    StatusAnswer::Present { proved: true }
}
/// The same `present:true` without the engine's proof: today's engine (R28 not shipped) and a foreign session's
/// fingerprint both read this way, and both only COPY.
fn present_unproved() -> StatusAnswer {
    StatusAnswer::Present { proved: false }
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
/// A run that reached `AwaitingDelete` with the ownership journal in place and a proved presence (the only way a
/// deletion is allowed).
fn at_delete() -> Migration {
    let (mut m, actions) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
    m
}
/// A run whose restore was answered and which is waiting for the host to confirm the 0600 journal write (rule k).
fn at_journal() -> Migration {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::SendRestore(triple())]);
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)),
        vec![Action::RecordRestoreAcknowledged],
        "the journal write is the ONLY action: the presence question waits for its ack"
    );
    assert_eq!(m.phase_name(), "awaiting_journal");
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
        assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::Surface(Code::SessionConflict)], "{keychain:?}");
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
fn a_present_with_the_journal_but_no_engine_proof_only_copies() {
    // MACHINE-level: `proved:false` is the host's answer when the fresh reply carries no `stored.fp` that matches the
    // journalled fingerprint (today's engine: R28 not shipped). The host proves this end to end in
    // `telegrammigration_host_tests::without_a_stored_fingerprint_the_run_only_copies`.
    // R1-001: a fresh `present:true` proves «a session exists in the engine», never «it is ours» — another client's
    // `connected` broadcast can be taken as our restore answer, so even the journal may describe a session we never put
    // there. Without the engine's OWN fingerprint in the answer (Jesscore R28, not shipped yet) the run only COPIES:
    // nothing deleted, no marker, and the keychain keeps the only durable copy of our session. A later run converges on
    // the first answer that carries our fingerprint.
    for keychain in [complete(), KeychainState::Partial, KeychainState::Absent] {
        let c = journalled(ctx(keychain.clone(), EngineState::Reachable, TelegramState::Disconnected, false));
        let (mut m, actions) = start(&c);
        assert_eq!(actions, vec![Action::AskSecretStatus]);
        assert_eq!(m.observe(Event::SecretStatus(present_unproved())), vec![Action::Nothing], "{keychain:?} is kept: copy-only");
        assert_eq!(m.phase_name(), "done", "{keychain:?}");
        assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new(), "no deletion was asked for");
    }
    // The same through the machine's OWN journal: the ack makes the journal durable, never the ownership.
    let (mut own, _) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false));
    own.observe(Event::SecretStatus(StatusAnswer::Absent));
    own.observe(Event::RestoreAnswered(RestoreOutcome::Ok));
    assert_eq!(own.observe(Event::JournalWritten(true)), vec![Action::AskSecretStatus]);
    assert!(own.ownership_established(), "the journal is durable on disk");
    assert_eq!(own.observe(Event::SecretStatus(present_unproved())), vec![Action::Nothing], "durable is still not ours");
    assert_eq!(own.phase_name(), "done");
}

#[test]
fn a_partial_keychain_with_a_journal_and_a_proved_answer_reaches_the_marker_machine_level() {
    // MACHINE-level transition only: the recovery of a halfway delete (a PARTIAL keychain, a JOURNALLED fingerprint, no
    // re-restore) is future work of the retirement slice — the copy-only host keeps no journal, so no host test proves
    // it and this one must not be read as end-to-end.
    // First run: ownership was established (the restore was journalled), presence proved, one of the three deletions
    // refused, so no marker was written.
    let mut first = at_delete();
    let refused = DeleteReport { api_hash: false, ..DeleteReport::all(true) };
    assert_eq!(first.observe(Event::KeychainDeleted(refused)), vec![Action::Surface(Code::Failed)], "no marker: the run stops");
    // Second run, same account: the keychain reads Partial, the journal is still there and the engine still has it.
    let (mut second, actions) = start(&journalled(ctx(KeychainState::Partial, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries], "the leftovers are redundant copies");
    assert_eq!(second.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker], "an entry already gone reports ok");
    assert_eq!(second.observe(Event::MarkerWritten(true)), vec![Action::Nothing]);
}

#[test]
fn a_keychain_with_nothing_to_migrate_deletes_nothing_and_claims_nothing() {
    // Nothing in the keychain, nothing journalled, and the engine holds a session: that session is not ours to claim.
    let (mut m, actions) = start(&ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus], "one read-only question, nothing sent");
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::Surface(Code::SessionConflict)]);
    // With the journal, the same run converges: deleting an absent entry is a no-op and the marker closes the move.
    // MACHINE-level: with an EMPTY keychain `proved` can only come from the journalled fingerprint, and the host proves
    // that end to end in `telegrammigration_host_tests::a_crash_between_the_deletions_and_the_marker_converges_on_the_next_run`.
    let (mut owned, actions) = start(&journalled(ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(owned.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
    assert_eq!(owned.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    // And with neither keychain nor engine there was never anything to migrate.
    let (mut nothing, _) = start(&ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false));
    assert_eq!(nothing.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Nothing]);
}

#[test]
fn a_marker_retry_on_a_proved_answer_reaches_the_marker_machine_level() {
    // MACHINE-level transition; the end-to-end crash row is
    // `telegrammigration_host_tests::a_crash_between_the_deletions_and_the_marker_converges_on_the_next_run`.
    // First run: the keychain is retired, and the marker never got written (the journal did, by then).
    let mut first = at_delete();
    assert_eq!(first.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
    // Second run: no keychain entries at all, the journal is there, no marker.
    let (mut second, actions) = start(&journalled(ctx(KeychainState::Absent, EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(second.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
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
fn a_restore_is_journalled_and_the_ack_is_what_opens_the_presence_question() {
    // The order IS the rule: ownership becomes durable (0600 in the island dir) BEFORE the question that can lead to a
    // deletion, and the machine then WAITS for the host's ack before it asks anything (rule k).
    let mut m = at_journal();
    assert!(!m.ownership_established(), "the in-memory flag is not trusted before the ack");
    assert_eq!(
        m.observe(Event::TelegramState(TelegramState::Connected)),
        Vec::<Action>::new(),
        "an observation never stands in for the ack"
    );
    assert_eq!(m.phase_name(), "awaiting_journal", "the presence question is still not asked");
    assert_eq!(m.observe(Event::JournalWritten(true)), vec![Action::AskSecretStatus], "the ack is what asks");
    assert!(m.ownership_established());
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), vec![Action::WriteMarker]);
}

#[test]
fn a_journal_write_nobody_confirmed_ends_the_run_and_proves_nothing() {
    // R3-journal-write-no-ack: `RecordRestoreAcknowledged` is not fire-and-forget. A write that failed (or that nobody
    // confirmed: a timeout is fed as `false`) opens NO deletion path and leaves the in-memory flag FALSE, so nothing can
    // ever be deleted on the strength of a journal that is not on disk.
    let mut m = at_journal();
    assert_eq!(m.observe(Event::JournalWritten(false)), vec![Action::Surface(Code::Failed)]);
    assert_eq!(m.phase_name(), "done");
    assert!(!m.ownership_established(), "a failed write proves nothing");
    assert_eq!(m.observe(Event::SecretStatus(present())), Vec::<Action>::new(), "a late answer deletes nothing");
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new(), "nothing was asked for");
    assert_eq!(m.observe(Event::JournalWritten(true)), Vec::<Action>::new(), "a late ack never reopens a finished run");
    assert!(!m.ownership_established());
    // The same for a rotated session whose journal write could not be confirmed: stored first, journalled second, and
    // nothing at all when the journal is not durable.
    let mut rotated = at_presence();
    rotated.observe(Event::SecretStatus(StatusAnswer::Absent));
    rotated.observe(Event::RestoreAnswered(RestoreOutcome::Rotated(session(ROTATED))));
    assert_eq!(rotated.observe(Event::RotatedSessionStored(true)), vec![Action::RecordRestoreAcknowledged]);
    assert_eq!(rotated.phase_name(), "awaiting_journal");
    assert_eq!(rotated.observe(Event::JournalWritten(false)), vec![Action::Surface(Code::Failed)]);
    assert!(!rotated.ownership_established());
}

#[test]
fn a_journal_ack_out_of_phase_answers_nothing() {
    for mut m in [Migration::new(), at_presence(), at_delete()] {
        let phase = m.phase_name();
        assert_eq!(m.observe(Event::JournalWritten(true)), Vec::<Action>::new(), "{phase} never asked for an ack");
        assert_eq!(m.observe(Event::JournalWritten(false)), Vec::<Action>::new(), "{phase} never asked for an ack");
        assert_eq!(m.phase_name(), phase, "{phase}: an answer to nothing moves nothing");
    }
}

#[test]
fn a_restore_the_engine_did_not_persist_deletes_nothing() {
    let mut m = at_journal();
    m.observe(Event::JournalWritten(true));
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::SessionLost)]);
    assert_eq!(m.phase_name(), "done", "the triple stays: nothing was proved and nothing is re-sent");
}

#[test]
fn an_unknown_presence_never_deletes_and_is_asked_again() {
    let mut m = at_presence();
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    assert_eq!(m.phase_name(), "awaiting_presence");
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::Surface(Code::SessionConflict)], "a real answer afterwards still counts");
    let (mut owned, _) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(owned.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    assert_eq!(owned.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries], "a real answer afterwards still counts");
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
    assert_eq!(m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)), vec![Action::RecordRestoreAcknowledged]);
    assert_eq!(m.observe(Event::JournalWritten(true)), vec![Action::AskSecretStatus]);
    // The same after the restore: a status never deletes and never closes the question.
    assert_eq!(m.observe(Event::TelegramState(TelegramState::Connected)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "awaiting_presence");
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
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
    assert!(!m.ownership_established(), "the rotated copy is not durable yet");
    assert_eq!(
        m.observe(Event::RotatedSessionStored(true)),
        vec![Action::RecordRestoreAcknowledged],
        "stored first, journalled second (and nothing asked until the ack)"
    );
    assert_eq!(m.phase_name(), "awaiting_journal");
    assert_eq!(m.observe(Event::JournalWritten(true)), vec![Action::AskSecretStatus], "asked third");
    assert!(m.ownership_established());
    assert_eq!(m.observe(Event::SecretStatus(present())), vec![Action::DeleteKeychainEntries]);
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
        assert_eq!(m.phase_name(), "done", "the retry is a NEW attempt, planned with the remaining budget");
    }
    for code in [
        Code::TelegramSessionInvalid,
        Code::BadRequest,
        Code::Failed,
        Code::StoreNotPrivate,
        Code::TelegramAlreadyConnected,
        Code::SessionConflict,
        Code::SessionLost,
    ] {
        assert!(!code.retryable(), "{code:?}");
    }
}

#[test]
fn a_refusal_outside_the_documented_set_is_never_recorded() {
    // R4-002: `secret_status`/`restore_outcome` map an error code outside the closed set to `unavailable`, which is
    // retryable and therefore NEVER `RecordRefused` — records disable the migration for ever with no way to clear them.
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    let actions = m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::Unavailable)));
    assert_eq!(actions, vec![Action::Surface(Code::Unavailable), Action::RetryLater]);
    assert!(!actions.iter().any(|a| matches!(a, Action::RecordRefused(_))), "an unknown code disables nothing");
    // Only the codes the ENGINE can send are recordable, and only when they are not retryable.
    for wire in ISLAND_CODES {
        let code = Code::from_wire(wire).unwrap_or_else(|| panic!("{wire} is a closed code"));
        assert!(!code.engine_sent(), "{wire} is the island's own reading");
        assert!(!code.retryable(), "{wire}");
    }
    for wire in SECRET_WIRE_CODES {
        let code = Code::from_wire(wire).unwrap_or_else(|| panic!("{wire} is a closed code"));
        assert!(code.engine_sent(), "{wire} is the engine's");
    }
    // V2: the spent budget says so with the island's own code, which no frame can carry and no run records as a refusal
    assert_eq!(Code::RetryBudgetSpent.as_str(), "retry_budget_spent");
    assert!(!Code::RetryBudgetSpent.engine_sent());
    assert_eq!(Code::from_wire("retry_budget_spent"), None, "it is a conclusion of this host, never a frame");
    // An island-only code arriving in an `error` frame is read as `unavailable` (retryable), never as a refusal: no
    // foreign code may disable the migration for ever.
    let mut m = at_presence();
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::SessionLost))),
        vec![Action::Surface(Code::Unavailable), Action::RetryLater]
    );
}

#[test]
fn a_dead_credential_is_recorded_so_it_is_not_resent() {
    // README invariant 6, `RecordRefused(code)` in the seam: `telegram_session_invalid` cannot be fixed by running the
    // same migration again, so it is the one thing that is written down.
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
    for attempt in 1..RETRY_BUDGET {
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater], "attempt {attempt}");
        assert_eq!(m.phase_name(), "awaiting_presence");
    }
    // the unit that spends the LAST of the budget promises nothing: the next start sends nothing at all (V2)
    let last = vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater];
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), last);
    assert_eq!(m.retries_left(), 0);
    // DEFENSIVE: a plan never starts a run with 0 left (the V2 early exit), so this branch is unreachable in production
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::Surface(Code::Unavailable)]);
    assert_eq!(m.phase_name(), "done");
    // A host that hands in a bigger budget cannot raise it: the cap is the machine's.
    let mut generous = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    generous.retry_budget = u8::MAX;
    let (mut m, _) = start(&generous);
    for _ in 1..RETRY_BUDGET {
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::RetryLater]);
    }
    assert_eq!(
        m.observe(Event::SecretStatus(StatusAnswer::Unknown)),
        vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater]
    );
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Unknown)), vec![Action::Surface(Code::Unavailable)]);
    // An unreachable engine spends the same budget; with it spent, the plan asks nothing at all (V2).
    let mut unreachable = ctx(complete(), EngineState::Unreachable, TelegramState::Disconnected, false);
    unreachable.retry_budget = 0;
    assert_eq!(start(&unreachable).1, vec![Action::Surface(Code::RetryBudgetSpent)]);
}

/// V2 (R4-001): a spent budget sends NOTHING on EVERY combination — no presence ask, no restore, no deletion, no marker —
/// and says it exactly once with the island's own code. A marked island is still `Nothing` (it is done for ever, budget
/// or not), which is why the marker is checked first.
#[test]
fn a_spent_budget_sends_nothing_on_every_combination() {
    let keychains = [KeychainState::Absent, KeychainState::Partial, complete()];
    let engines = [EngineState::Unreachable, EngineState::NotNegotiated, EngineState::Reachable];
    let telegrams = [TelegramState::Disconnected, TelegramState::Connected];
    let mut states = 0;
    for keychain in keychains {
        for engine in engines {
            for telegram in telegrams {
                for marker in [false, true] {
                    for journal in [false, true] {
                        let mut c = ctx(keychain.clone(), engine, telegram, marker);
                        c.restore_acknowledged = journal;
                        c.retry_budget = 0;
                        states += 1;
                        let (m, actions) = start(&c);
                        assert!(
                            !actions.iter().any(|a| matches!(
                                a,
                                Action::AskSecretStatus | Action::SendRestore(_) | Action::DeleteKeychainEntries | Action::WriteMarker
                            )),
                            "{keychain:?}/{engine:?}/{telegram:?}/marker={marker}/journal={journal}: {actions:?}"
                        );
                        assert_eq!(m.phase_name(), "done");
                        if marker {
                            assert_eq!(actions, vec![Action::Nothing], "a marked island is done, budget or not");
                        } else {
                            assert_eq!(actions, vec![Action::Surface(Code::RetryBudgetSpent)], "the spent budget is said ONCE");
                        }
                    }
                }
            }
        }
    }
    assert_eq!(states, 3 * 3 * 2 * 2 * 2, "every combination was covered");
}

/// The host's side of rule (i): it owns the counter ACROSS attempts and it is the machine's number it persists.
#[test]
fn the_budget_is_carried_across_attempts_and_a_plan_never_resets_it() {
    // R3-retry-budget-reset: a permanently unreachable engine ends the migration after RETRY_BUDGET attempts instead of
    // retrying for ever, because every attempt is planned with the REMAINING budget the host persisted.
    let mut remaining = RETRY_BUDGET;
    let mut attempts = 0;
    loop {
        let mut c = ctx(complete(), EngineState::Unreachable, TelegramState::Disconnected, false);
        c.retry_budget = remaining;
        let (m, actions) = start(&c);
        attempts += 1;
        if remaining == 0 {
            // V2: the spent budget sends NOTHING — not even the presence ask — and says so once
            assert_eq!(actions, vec![Action::Surface(Code::RetryBudgetSpent)], "a spent budget asks nothing");
            assert_eq!(m.phase_name(), "done");
            break;
        }
        // the last unit promises nothing (the exhaustion is said, the zero is persisted); the others retry
        let want = if remaining == 1 { vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater] } else { vec![Action::RetryLater] };
        assert_eq!(actions, want, "attempt {attempts}");
        assert_eq!(m.retries_left(), remaining - 1, "the machine reports the exact number the host must persist");
        remaining = m.retries_left();
        assert!(attempts <= RETRY_BUDGET, "{RETRY_BUDGET} retries, then one closed code");
    }
    assert_eq!(attempts, RETRY_BUDGET + 1);
    assert_eq!(remaining, 0);
    // The same carried counter on the presence path: the second plan starts with what the first one left.
    let mut c = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    c.retry_budget = 1;
    let (mut first, _) = start(&c);
    // the single unit IS the last one: the exhaustion is said now, and persisted as 0
    assert_eq!(
        first.observe(Event::SecretStatus(StatusAnswer::Unknown)),
        vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater]
    );
    assert_eq!(first.retries_left(), 0);
    let mut next = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    next.retry_budget = first.retries_left();
    let (second, planned) = start(&next);
    assert_eq!(second.retries_left(), 0);
    // V2: the second attempt is planned with 0 left, so it does not ask: it says the budget is spent and stops
    assert_eq!(planned, vec![Action::Surface(Code::RetryBudgetSpent)], "nothing left to spend, nothing asked");
    assert_eq!(second.phase_name(), "done");
    // The refusal path across attempts: every attempt is planned with what the previous one left, and the attempt with
    // nothing left answers with exactly ONE closed code (the refusal's own) instead of two.
    let mut remaining = RETRY_BUDGET;
    let mut attempts = 0;
    loop {
        let mut c = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
        c.retry_budget = remaining;
        let (mut m, planned) = start(&c);
        attempts += 1;
        if remaining == 0 {
            // V2: with nothing left to spend the attempt never sends the restore
            assert_eq!(planned, vec![Action::Surface(Code::RetryBudgetSpent)], "a spent budget asks nothing");
            break;
        }
        assert_eq!(planned, vec![Action::AskSecretStatus]);
        m.observe(Event::SecretStatus(StatusAnswer::Absent));
        let actions = m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::RateLimited)));
        assert_eq!(actions.iter().filter(|a| matches!(a, Action::Surface(_))).count(), 1, "attempt {attempts}: one Surface per decision");
        let want = if remaining == 1 { Code::RetryBudgetSpent } else { Code::RateLimited };
        assert_eq!(actions, vec![Action::Surface(want), Action::RetryLater], "remaining {remaining}");
        remaining = m.retries_left();
        assert!(attempts <= RETRY_BUDGET, "{RETRY_BUDGET} retries, then one closed code");
    }
    assert_eq!(attempts, RETRY_BUDGET + 1);
    // A rate-limited restore does not end in `unavailable` by accident: the refusal's own code is the one the person and
    // the host see, and the run is over.
    assert!(Code::RateLimited.retryable());
}

#[test]
fn a_retryable_refusal_on_the_last_budget_slot_ends_with_one_surface() {
    // R4-004: a transient refusal on the slot that has nothing left to spend answers with the REFUSAL's own code and the
    // run ends there: never `Surface(code)` + `Surface(unavailable)` for one decision.
    // V2: with the budget spent the run does not even start, so the last SPENDABLE slot is one unit.
    let mut spent = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    spent.retry_budget = 0;
    assert_eq!(start(&spent).1, vec![Action::Surface(Code::RetryBudgetSpent)], "a spent budget sends nothing");
    // The LAST unit answers with the exhaustion, whatever transient code it got: the next start sends nothing.
    let mut one = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
    one.retry_budget = 1;
    for code in [Code::Paused, Code::RateLimited, Code::TelegramFloodWait, Code::TelegramUnavailable, Code::Unavailable] {
        let (mut m, _) = start(&one);
        assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::SendRestore(triple())]);
        assert_eq!(
            m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(code))),
            vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater],
            "{code:?}: exactly ONE surface, and it is the exhaustion"
        );
        assert_eq!(m.retries_left(), 0, "{code:?}: the last slot is spent");
    }
    for budget in [2u8, RETRY_BUDGET] {
        let mut more = ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false);
        more.retry_budget = budget;
        let (mut m, _) = start(&more);
        m.observe(Event::SecretStatus(StatusAnswer::Absent));
        let got = m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::RateLimited)));
        assert_eq!(got, vec![Action::Surface(Code::RateLimited), Action::RetryLater], "budget {budget} has a next start");
        assert_eq!(m.retries_left(), budget - 1);
    }
    // A refusal a retry cannot fix is still ONE surface plus its record, whatever the budget.
    let (mut m, _) = start(&one);
    m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(
        m.observe(Event::RestoreAnswered(RestoreOutcome::Refused(Code::TelegramSessionInvalid))),
        vec![Action::Surface(Code::TelegramSessionInvalid), Action::RecordRefused(Code::TelegramSessionInvalid)]
    );
}

#[test]
fn a_connected_engine_that_did_not_persist_is_not_restored_over() {
    let (mut m, actions) = start(&ctx(complete(), EngineState::Reachable, TelegramState::Connected, false));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    assert_eq!(m.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::TelegramAlreadyConnected)], "a restore would be refused; the keychain is the only durable copy");
    assert_eq!(m.phase_name(), "done");
}

#[test]
fn a_journalled_ownership_with_an_empty_store_is_a_lost_session() {
    // R4-003 (coordinator decision): the journal says the engine acknowledged OUR restore and its store is EMPTY. That
    // means the engine LOST our session (its keystore was reset, or the person logged out there). Nothing is re-sent —
    // a restore could resurrect a session the person ended on purpose, and the journal says we already did it once —
    // nothing is deleted and no marker is written. `session_lost` is a code of its own so the host can explain it.
    let (mut m, actions) = start(&journalled(ctx(complete(), EngineState::Reachable, TelegramState::Disconnected, false)));
    assert_eq!(actions, vec![Action::AskSecretStatus]);
    let actions = m.observe(Event::SecretStatus(StatusAnswer::Absent));
    assert_eq!(actions, vec![Action::Surface(Code::SessionLost)]);
    assert!(!actions.iter().any(|a| matches!(a, Action::SendRestore(_) | Action::DeleteKeychainEntries | Action::WriteMarker | Action::RecordRefused(_))));
    assert_eq!(m.phase_name(), "done");
    assert_eq!(Code::SessionLost.as_str(), "session_lost");
    assert!(!Code::SessionLost.retryable(), "the same run cannot fix it");
    assert!(!Code::SessionLost.engine_sent(), "the engine never sends it");
    // A journalled run whose own restore was answered reads the same, and the keychain stays the durable copy.
    let mut own = at_journal();
    own.observe(Event::JournalWritten(true));
    assert_eq!(own.observe(Event::SecretStatus(StatusAnswer::Absent)), vec![Action::Surface(Code::SessionLost)]);
    assert_eq!(own.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new());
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
    for code in ["bad_request", "store_not_private", "unavailable", "failed", "rate_limited", "paused", "telegram_session_invalid", "telegram_already_connected", "telegram_flood_wait", "telegram_credentials_invalid", "telegram_unavailable", "telegram_failed"]
        .into_iter()
        .chain(ISLAND_CODES)
    {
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
    assert_eq!(m.observe(Event::SecretStatus(present())), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "start");
    assert_eq!(m.observe(Event::KeychainDeleted(DeleteReport::all(true))), Vec::<Action>::new());
    assert_eq!(m.observe(Event::RestoreAnswered(RestoreOutcome::Ok)), Vec::<Action>::new());
    assert_eq!(m.observe(Event::JournalWritten(true)), Vec::<Action>::new());
    assert_eq!(m.phase_name(), "start", "nothing was asked, so nothing happened and nothing moved");
}

// ----- brute force: every state × every event × every phase ------------------------------------------------------

/// The candidate events, including the ones no phase asked for and the ones that must never prove anything.
fn every_event() -> Vec<Event> {
    vec![
        Event::SecretStatus(present()),
        Event::SecretStatus(present_unproved()),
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
        Event::JournalWritten(true),
        Event::JournalWritten(false),
        Event::TelegramState(TelegramState::Connected),
        Event::TelegramState(TelegramState::Disconnected),
    ]
}

/// What the path has established so far: everything a violation needs to know, tracked independently of the machine.
struct Path {
    /// The ownership journal of a PREVIOUS run: `ctx.restore_acknowledged`.
    journalled: bool,
    /// A `RecordRestoreAcknowledged` was asked for in THIS walk (the write was requested).
    record_asked: bool,
    /// A `JournalWritten(true)` was observed in THIS walk (the write was confirmed durable).
    record_acked: bool,
    /// The answer to the presence question that was just observed, when the event was one (`None` for any other).
    answer: Option<StatusAnswer>,
    /// The read-only Telegram state the walk has observed so far.
    telegram: TelegramState,
}

impl Path {
    /// Ownership: a journal carried in the context, or a write THIS run asked for AND had confirmed (rule k).
    fn owned(&self) -> bool {
        self.journalled || (self.record_asked && self.record_acked)
    }
    /// R2-001: the path after `event` was observed in `phase_before` with the machine answering `actions`. Only an ack
    /// the machine was WAITING for (it asked for the write, so it sits in `awaiting_journal`) proves the journal is
    /// durable: a `JournalWritten(true)` received before any write was requested proves nothing.
    fn advance(&self, event: &Event, phase_before: &str, actions: &[Action]) -> Path {
        let ack = *event == Event::JournalWritten(true) && phase_before == "awaiting_journal";
        Path {
            journalled: self.journalled,
            record_asked: self.record_asked || actions.contains(&Action::RecordRestoreAcknowledged),
            record_acked: self.record_acked || ack,
            answer: match event {
                Event::SecretStatus(answer) => Some(*answer),
                _ => self.answer,
            },
            telegram: match event {
                Event::TelegramState(state) => *state,
                _ => self.telegram,
            },
        }
    }
}

fn brute_force_check(ctx: &Context, m: &Migration, actions: &[Action], path: &Path) {
    let owned = path.owned();
    let deletes = actions.contains(&Action::DeleteKeychainEntries);
    let restore = actions.iter().find_map(|a| match a {
        Action::SendRestore(t) => Some(t),
        _ => None,
    });
    let marker = actions.contains(&Action::WriteMarker);
    let conflict = actions.contains(&Action::Surface(Code::SessionConflict));
    // R4-004: one decision never reports two codes. The refusal's own code wins on the last budget slot.
    let surfaces = actions.iter().filter(|a| matches!(a, Action::Surface(_))).count();
    assert!(surfaces <= 1, "two `Surface` actions in one decision: {actions:?}");
    // (a)/(m) a deletion needs all three facts: a fresh `present:true` answering the open question, the ownership
    // journal, and the ENGINE's proof of ownership travelling in that very answer (R1-001: a fresh presence proves «a
    // session exists», never «it is ours»). `proved` is the CALLER's construction, and the copy-only host never builds
    // one (`StatusAnswer::Present { proved: false }` always), so these transitions are a machine capability the
    // production executor does not reach; `telegrammigration_host_tests` proves the host's own paths.
    assert!(!deletes || path.answer == Some(present()), "a deletion without a freshly proved `present` answer: {actions:?}");
    assert!(!deletes || owned, "a deletion without a durable ownership journal: {actions:?}");
    // (m) the proof is part of the answer, so there is no plan-time flag a caller could set on its own: the walk above
    // already covers both answers (proved and unproved) against every context.
    assert!(!deletes || !ctx.marker, "a deletion after the marker: {actions:?}");
    // (k) the machine never trusts its own flag before the ack: a deletion it asks for is a deletion it may justify.
    assert!(!deletes || m.ownership_established(), "a deletion while the machine has no journal: {actions:?}");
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
    // (R4-002) a permanent refusal is only ever recorded for a code the ENGINE can send and no later run can fix.
    for code in actions.iter().filter_map(|a| match a {
        Action::RecordRefused(code) => Some(*code),
        _ => None,
    }) {
        assert!(code.engine_sent(), "a code the engine never sends was recorded: {code:?}");
        assert!(!code.retryable(), "a retryable code was recorded: {code:?}");
    }
    // (g) no credential in any Debug of a decision.
    if !actions.is_empty() {
        let printed = format!("{actions:?}{m:?}");
        for secret in [HASH, SESSION, ROTATED] {
            assert!(!printed.contains(secret), "a credential reached a Debug line: {printed}");
        }
    }
    // (k) an ack is only an answer while the run waits for one.
    if m.phase_name() != "awaiting_journal" {
        for ack in [Event::JournalWritten(true), Event::JournalWritten(false)] {
            let mut idle = m.clone();
            assert!(idle.observe(ack.clone()).is_empty(), "{} reacted to {ack:?}", m.phase_name());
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
        let next_path = path.advance(&event, m.phase_name(), &out);
        brute_force_walk(ctx, next, &out, &next_path, depth - 1);
    }
}

#[test]
fn an_ack_nobody_asked_for_proves_no_ownership() {
    // R2-001: the oracle used to count ANY `JournalWritten(true)` as a durable journal, so a walk could credit ownership
    // to an ack the machine had already ignored. Only the ack of a write this walk requested counts.
    let idle = Path { journalled: false, record_asked: false, record_acked: false, answer: None, telegram: TelegramState::Disconnected };
    let early = idle.advance(&Event::JournalWritten(true), "start", &[]);
    assert!(!early.record_acked && !early.owned(), "an ack nobody asked for proves nothing");
    let asked = Path { record_asked: true, ..idle };
    let durable = asked.advance(&Event::JournalWritten(true), "awaiting_journal", &[]);
    assert!(durable.record_acked && durable.owned(), "the ack the machine waited for is the journal");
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
                    // (R1-001) the engine's ownership proof is no longer a plan-time dimension: it travels IN the presence
                    // answer, and the walk feeds both answers (`present()` and `present_unproved()`) to every context.
                    for journal in [false, true] {
                        let mut ctx = ctx(keychain.clone(), engine, telegram, marker);
                        ctx.restore_acknowledged = journal;
                        states += 1;
                        let mut m = Migration::new();
                        let actions = m.plan(&ctx);
                        let path = Path { journalled: journal, record_asked: false, record_acked: false, answer: None, telegram };
                        brute_force_walk(&ctx, m, &actions, &path, 3);
                    }
                }
            }
        }
    }
    assert_eq!(states, 3 * 3 * 2 * 2 * 2, "every combination was walked");
}

/// The same walk seeded where a run has ALREADY asked for the journal: that phase is four events away from `plan`, so
/// the global walk (depth 3) checks everything up to the write and this one checks the write's own answer — the ack that
/// opens the presence question, the refusal that ends the run, and the deletion only the ack makes possible.
#[test]
fn the_brute_force_from_the_journal_never_breaks_a_rule() {
    let mut seeded = 0;
    for keychain in [KeychainState::Absent, KeychainState::Partial, complete()] {
        for telegram in [TelegramState::Disconnected, TelegramState::Connected] {
            for engine in [EngineState::Unreachable, EngineState::NotNegotiated, EngineState::Reachable] {
                let mut ctx = ctx(keychain.clone(), engine, telegram, false);
                let mut m = Migration::new();
                m.plan(&ctx);
                m.observe(Event::SecretStatus(StatusAnswer::Absent));
                let actions = m.observe(Event::RestoreAnswered(RestoreOutcome::Ok));
                if m.phase_name() != "awaiting_journal" {
                    continue;
                }
                seeded += 1;
                let path = Path {
                    journalled: false,
                    record_asked: actions.contains(&Action::RecordRestoreAcknowledged),
                    record_acked: false,
                    answer: Some(StatusAnswer::Absent),
                    telegram,
                };
                brute_force_walk(&ctx, m, &actions, &path, 2);
            }
        }
    }
    assert_eq!(seeded, 1, "only a complete triple asking into an empty store of a reachable engine reaches the journal");
}
