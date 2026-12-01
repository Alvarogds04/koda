//! K3-09 M3 (S1/S2a) — the ONE-TIME move of the island's keychain Telegram triple to the engine's SecretStore.
//!
//! Until JC-14 Koda was the only owner of the Telegram credentials: `secrets.rs` keeps the api id, the api hash and the
//! exported session in the OS keychain and hands the session to the daemon with `telegram_session_restore` at start.
//! The engine now persists the same triple itself (`<island>/keystore/telegram/session`, 0600) and restores it at boot
//! with no login and no frame from the island. Two owners of one account is the bug this unit removes: after the move
//! the engine holds the session and the island holds nothing.
//!
//! This module is the PURE decision. It performs no I/O, reads no clock and touches no keychain: it is given what the
//! host already knows (fakeable in tests) and answers with an ordered list of [`Action`]s the host may take. The frame
//! seam it speaks through is `crate::agentclient` (`secret_status` / `telegram_session_restore`, presence-only).
//!
//! ## The rules (each one has a test and a mutation)
//!
//! (a) **The keychain is deleted only when the engine proved it holds OUR session — presence AND ownership.** Two
//!     facts, never one. `secret_status{scope:"telegram",name:"session"}` answering `present:true` is only half of it:
//!     the engine writes that file only when its store is EMPTY or already holds exactly the session being restored
//!     (Jesscore, 1-dic), so `present:true` proves «the engine holds a session» and not «the engine holds ours» — it
//!     may be another Telegram account's. The other half is the ownership journal ([`Context::restore_acknowledged`]):
//!     a restore of THIS triple was sent into an empty store and answered by the engine, and the host wrote that down
//!     ([`Action::RecordRestoreAcknowledged`]). With the journal, a presence proof deletes; without it the island does
//!     NOT delete and does NOT restore: it surfaces [`Code::SessionConflict`] and leaves everything for the person
//!     (deleting our copy there would leave our session authorised on Telegram with no way to log it out).
//! (b) **A rotated session is not lost.** Telegram re-authorises the session on restore and the engine answers with a
//!     NEW one (`telegram_session`), already written to its own SecretStore. Koda keeps its keychain copy: the rotated
//!     session REPLACES `telegram-session` before any deletion decision is taken
//!     ([`Action::StoreRotatedSession`]), and if that write fails nothing at all is deleted. Rejected alternative: drop
//!     the island copy the moment the engine returns a rotated session — then a failed engine-side write would leave the
//!     account with no durable session anywhere.
//! (c) **A partial triple is never a restore.** A restore is only ever built from a [`Triple`], which cannot exist
//!     unless all three values are present and on-contract. With the engine reachable a partial set still asks presence
//!     once: `present:true` PLUS the journal makes the leftovers redundant copies (rule a) and deletes them, `present`
//!     without the journal is a [`Code::SessionConflict`], and `absent` does neither. (A partial keychain therefore IS a
//!     deletion case since 7212ba4; the first version of this comment said it never was.)
//! (d) **Ownership is journalled, presence is not ownership.** (d') The engine already holds a session and there is no
//!     journal: no restore is sent over it and nothing is deleted — [`Code::SessionConflict`], the keychain untouched and
//!     no marker, so the person can decide. (d'') The engine holds a session and the journal says a restore of ours was
//!     acknowledged: ownership is established, so the deletions (and the marker) proceed — a crash between the restore
//!     and the delete converges through the JOURNAL, never through presence alone.
//! (e) **Idempotent: every halfway state converges.** A «migrated» marker answers [`Action::Nothing`]. A crash between
//!     the deletions and the marker converges on the next run (the keychain reads empty, the journal is there, the
//!     engine answers `present:true`, the idempotent deletions are re-issued and the marker is written). A halfway
//!     DELETE converges too: the next run reads a partial keychain, asks presence, finds it and deletes the leftovers.
//! (f) **Every failure keeps the keychain triple and surfaces ONLY a closed code** ([`Code`]), never a value.
//! (g) No credential appears in any `Debug`/`Display`/error of these types: [`SecretValue`] and [`Triple`] redact
//!     themselves, exactly like `secrets.rs`'s `TelegramCredentials`.
//! (h) Deletion is attempted per entry independently (as `secrets::forget_telegram` does) and the marker is written only
//!     after all three report ok.
//! (i) **Bounded retries.** The engine allows 30 secret frames per minute per connection, and a run asks
//!     `secret_status` at most twice in the normal path (before the restore and after it). A transient failure answers
//!     [`Action::RetryLater`] at most [`RETRY_BUDGET`] times per run; after that the run surfaces
//!     [`Code::Unavailable`] and stops, so a stuck peer cannot burn the connection's budget.
//! (j) **The restore is answered by ONE frame, and only that frame counts.** The reply to a
//!     `telegram_session_restore` is `telegram_session` (rotated) or `telegram_status` (not rotated), and a BROADCAST
//!     `telegram_status{connected}` caused by another client can arrive earlier. The host therefore feeds
//!     [`Event::RestoreAnswered`] only for the frame that answered its own request; any other status arrives as
//!     [`Event::TelegramState`], which updates the read-only state and NEVER advances a phase or deletes anything.
//!
//! ## The peer that has no secret lane
//!
//! There is no `ready.features.secrets` and no version in `welcome` yet, so a peer without the SecretStore is detected
//! by its ANSWER: `bad_request` to a secret frame. The host turns that into [`StatusAnswer::NotNegotiated`] (through
//! `agentclient::secret_status_answer`), and at plan time it fills [`EngineState::NotNegotiated`] itself — the machine
//! never guesses a peer's identity. A future `features.secrets` flag only changes how the HOST fills [`EngineState`]
//! and which [`StatusAnswer`] it feeds back; not one transition here changes.
//!
//! ## Failure matrix
//!
//! The full matrix (engine down, restore rejected, engine holding a different session, crash between the restore and the
//! delete, unsolicited status, rotated session, halfway delete, crash between the deletion and the marker) lives in
//! `apps/desktop-tauri/README.md`, «K3-09 M3 (S1/S2a) — the Telegram session moves to the engine's SecretStore», next
//! to the frames. Each row is a test here.

use crate::agentclient::SecretValue;
use std::fmt;

#[cfg(test)]
#[path = "telegrammigration_tests.rs"]
mod tests;

/// The three keychain entries this migration retires, named exactly as `secrets.rs` names them. Every deletion is
/// attempted on its own (exactly as `secrets::forget_telegram` does) and the marker waits for all three.
pub const KEYCHAIN_ENTRIES: [&str; 3] =
    [crate::secrets::TELEGRAM_API_ID, crate::secrets::TELEGRAM_API_HASH, crate::secrets::TELEGRAM_SESSION];

/// How many times ONE run may answer [`Action::RetryLater`] before it gives up with [`Code::Unavailable`] (rule i). The
/// engine's budget is 30 secret frames per minute per connection and a normal run spends two of them.
pub const RETRY_BUDGET: u8 = 3;

/// The keychain triple, and the only shape a restore may be built from: it does not exist unless all three values are
/// present and on-contract (the api hash is 32 lowercase hex, the session is printable ASCII that fits one keychain
/// entry). Nothing here is ever printed: [`SecretValue`] redacts itself.
#[derive(Clone, PartialEq, Eq)]
pub struct Triple {
    api_id: u64,
    api_hash: SecretValue,
    session: SecretValue,
}

impl Triple {
    /// `None` for a partial or off-contract triple: the daemon would answer `bad_request` and the island would look
    /// configured while nothing usable is stored (`secrets::telegram_credentials` refuses the same shapes).
    pub fn new(api_id: u64, api_hash: &str, session: &str) -> Option<Triple> {
        if !(1..=crate::secrets::TELEGRAM_API_ID_MAX).contains(&api_id)
            || !crate::secrets::telegram_api_hash_ok(api_hash)
            || !crate::secrets::telegram_session_ok(session)
        {
            return None;
        }
        Some(Triple { api_id, api_hash: SecretValue::new(api_hash)?, session: SecretValue::new(session)? })
    }
    pub fn api_id(&self) -> u64 {
        self.api_id
    }
    pub fn api_hash(&self) -> &SecretValue {
        &self.api_hash
    }
    pub fn session(&self) -> &SecretValue {
        &self.session
    }
}

impl fmt::Debug for Triple {
    /// Never a secret in a log line, a panic message or a `{:?}`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Triple").field("api_id", &self.api_id).field("api_hash", &"<redacted>").field("session", &"<redacted>").finish()
    }
}

/// What the island's OS keychain holds: all three, some of them, or none.
#[derive(Clone, PartialEq, Eq)]
pub enum KeychainState {
    /// Not one of the three entries: nothing to migrate, nothing to delete.
    Absent,
    /// Some but not all: never a restore, and its leftovers are deleted only under an established ownership (rule c).
    Partial,
    /// All three, on-contract.
    Complete(Triple),
}

impl fmt::Debug for KeychainState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeychainState::Absent => f.write_str("Absent"),
            KeychainState::Partial => f.write_str("Partial"),
            KeychainState::Complete(t) => f.debug_tuple("Complete").field(t).finish(),
        }
    }
}

impl KeychainState {
    pub fn triple(&self) -> Option<&Triple> {
        match self {
            KeychainState::Complete(t) => Some(t),
            _ => None,
        }
    }
}

/// Whether the peer Koda talked to can serve the secret lane at all. HOST-JUDGED (rule «The peer that has no secret
/// lane»): today the host learns it from a `bad_request` answer or from a peer it knows is not an engine, later from a
/// `ready.features.secrets` flag — and this machine never changes either way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineState {
    /// No connection: nothing may be sent, nothing may be proved.
    Unreachable,
    /// A peer that does not speak the secret frames (for example Koda's own daemon, which has no SecretStore).
    NotNegotiated,
    /// An engine that answered on the secret lane.
    Reachable,
}

/// The answer to the ONE open `secret_status{scope:"telegram",name:"session"}` question of a run, mapped totally by
/// `agentclient::secret_status_answer`. A lost or unusable answer is [`StatusAnswer::Unknown`] and NEVER `Absent`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusAnswer {
    /// `present:true` for that exact id: the engine holds A session (rule a: not necessarily ours).
    Present,
    /// `present:false` for that exact id.
    Absent,
    /// No usable answer: a timeout, any closed error but `bad_request`, an answer about another secret, a malformed
    /// frame. Never a proof, never an `Absent`.
    Unknown,
    /// `bad_request`: the peer does not speak the secret lane at all (`EngineState::NotNegotiated`, host-judged).
    NotNegotiated,
}

/// The engine's public `telegram_status.state` (read only, never a credential).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TelegramState {
    #[default]
    Disconnected,
    AwaitingCode,
    AwaitingPassword,
    Connected,
}

/// The closed refusal vocabulary of PROTOCOL.md: the secret-frame error set plus the Telegram codes a restore can be
/// refused with. A refusal is all the island ever sees — never a value, never free text. [`Code::SessionConflict`] is
/// the island's OWN code (the engine never sends it) and carries no sentence in this slice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    BadRequest,
    StoreNotPrivate,
    Unavailable,
    Failed,
    RateLimited,
    Paused,
    TelegramSessionInvalid,
    TelegramCredentialsInvalid,
    TelegramAlreadyConnected,
    TelegramFloodWait,
    TelegramUnavailable,
    TelegramFailed,
    /// `present:true` with no ownership journal: the engine holds a session we did not put there (rule d').
    SessionConflict,
}

impl Code {
    /// The wire code, exactly as PROTOCOL.md spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            Code::BadRequest => "bad_request",
            Code::StoreNotPrivate => "store_not_private",
            Code::Unavailable => "unavailable",
            Code::Failed => "failed",
            Code::RateLimited => "rate_limited",
            Code::Paused => "paused",
            Code::TelegramSessionInvalid => "telegram_session_invalid",
            Code::TelegramCredentialsInvalid => "telegram_credentials_invalid",
            Code::TelegramAlreadyConnected => "telegram_already_connected",
            Code::TelegramFloodWait => "telegram_flood_wait",
            Code::TelegramUnavailable => "telegram_unavailable",
            Code::TelegramFailed => "telegram_failed",
            Code::SessionConflict => "session_conflict",
        }
    }

    /// The closed set and nothing else: an unknown code is `None` (never invented into `failed` here — the caller
    /// decides, and the page's own fold already maps an unknown code to `failed`).
    pub fn from_wire(code: &str) -> Option<Code> {
        [
            Code::BadRequest,
            Code::StoreNotPrivate,
            Code::Unavailable,
            Code::Failed,
            Code::RateLimited,
            Code::Paused,
            Code::TelegramSessionInvalid,
            Code::TelegramCredentialsInvalid,
            Code::TelegramAlreadyConnected,
            Code::TelegramFloodWait,
            Code::TelegramUnavailable,
            Code::TelegramFailed,
            Code::SessionConflict,
        ]
        .into_iter()
        .find(|c| c.as_str() == code)
    }

    /// Whether a later run of the same migration can succeed without the person doing anything: a paused engine, a
    /// rate limit, Telegram asking to wait, or a lane that was momentarily unavailable. A dead session
    /// (`telegram_session_invalid`) is NOT retryable: the stored credential is gone and only a new login helps.
    pub fn retryable(self) -> bool {
        matches!(
            self,
            Code::Paused | Code::RateLimited | Code::TelegramFloodWait | Code::TelegramUnavailable | Code::Unavailable
        )
    }
}

/// What `telegram_session_restore` came back as.
#[derive(Clone, PartialEq, Eq)]
pub enum RestoreOutcome {
    /// `telegram_status{state:"connected"}` and an unchanged session (never echoed back).
    Ok,
    /// The engine answered with a NEW session (Telegram rotated it): the island's copy must be replaced before
    /// anything is deleted (rule b).
    Rotated(SecretValue),
    /// A closed code from the error set.
    Refused(Code),
}

impl fmt::Debug for RestoreOutcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RestoreOutcome::Ok => f.write_str("Ok"),
            RestoreOutcome::Rotated(_) => f.write_str("Rotated(<redacted>)"),
            RestoreOutcome::Refused(c) => f.debug_tuple("Refused").field(c).finish(),
        }
    }
}

/// Per-entry result of [`Action::DeleteKeychainEntries`]: each entry is attempted on its own, and the marker waits for
/// all three (rule h). The host feeds this report and it is all the machine ever sees of a deletion: an entry that was
/// ALREADY gone reports ok, which is what lets a re-run after a halfway delete reach the marker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeleteReport {
    pub api_id: bool,
    pub api_hash: bool,
    pub session: bool,
}

impl DeleteReport {
    pub fn all(ok: bool) -> DeleteReport {
        DeleteReport { api_id: ok, api_hash: ok, session: ok }
    }
    pub fn all_ok(&self) -> bool {
        self.api_id && self.api_hash && self.session
    }
    /// The entries whose deletion failed, by their keychain name: what a caller may report (never a value).
    pub fn failed_entries(&self) -> Vec<&'static str> {
        let results = [(self.api_id, KEYCHAIN_ENTRIES[0]), (self.api_hash, KEYCHAIN_ENTRIES[1]), (self.session, KEYCHAIN_ENTRIES[2])];
        results.iter().filter(|(ok, _)| !ok).map(|(_, name)| *name).collect()
    }
}

/// The ordered steps the host may take. Each one is executed by the host, and its observable result comes back as an
/// [`Event`]: the machine never assumes that an action worked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Nothing to do, now or ever (marker present, or nothing to migrate and nothing to prove).
    Nothing,
    /// `secret_status{scope:"telegram",name:"session"}` — the presence question, and only half of the proof (rule a).
    AskSecretStatus,
    /// `telegram_session_restore` with the keychain triple (only ever built from a complete [`Triple`]).
    SendRestore(Triple),
    /// Write the rotated session back into the keychain entry `telegram-session` (rule b).
    StoreRotatedSession(SecretValue),
    /// Write the OWNERSHIP JOURNAL — «a restore of this triple was sent into an empty store and acknowledged» — 0600 in
    /// the island directory, and only then go on (rule a/d''). The host writes it BEFORE it asks the last presence.
    RecordRestoreAcknowledged,
    /// Delete the three keychain entries, each attempted independently.
    DeleteKeychainEntries,
    /// Write the «migrated» marker: only after every deletion reported ok.
    WriteMarker,
    /// Persist a refusal that a later run cannot fix, so the host does not re-send the same restore on every start
    /// (S2 obligation 10). Never a value, never free text.
    RecordRefused(Code),
    /// Try again later (engine unreachable, a transient refusal, an unknown presence). Everything is kept, and the
    /// number of these per run is bounded (rule i).
    RetryLater,
    /// Report ONE closed code. Never a value, never free text.
    Surface(Code),
}

/// Everything the host observed before anything is sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    pub keychain: KeychainState,
    pub engine: EngineState,
    pub telegram: TelegramState,
    /// Whether a previous run already wrote the «migrated» marker.
    pub marker: bool,
    /// The OWNERSHIP JOURNAL: a restore of THIS triple was sent into an empty store, the engine answered it, and the
    /// host wrote that down BEFORE asking the final presence. Without it a `present:true` is not ours to delete.
    pub restore_acknowledged: bool,
    /// How many [`Action::RetryLater`] this run may still answer. The host passes [`RETRY_BUDGET`]; the machine clamps
    /// anything larger, so a run can never exceed it.
    pub retry_budget: u8,
}

/// An observable result of an action, fed back into the machine.
#[derive(Clone, PartialEq, Eq)]
pub enum Event {
    /// The answer to THIS run's one open `secret_status` question (or [`StatusAnswer::Unknown`] when none arrived).
    SecretStatus(StatusAnswer),
    /// What this run's OWN `telegram_session_restore` answered (rule j). Nothing else may be fed here.
    RestoreAnswered(RestoreOutcome),
    /// Whether the rotated session could be written into the keychain.
    RotatedSessionStored(bool),
    /// The per-entry result of the deletions.
    KeychainDeleted(DeleteReport),
    /// Whether the marker could be written.
    MarkerWritten(bool),
    /// An unsolicited `telegram_status` observation (a broadcast caused by another client, or this client's own later
    /// state). Read-only: it can only make the machine more careful, never prove anything (rule j).
    TelegramState(TelegramState),
}

impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Event::SecretStatus(a) => f.debug_tuple("SecretStatus").field(a).finish(),
            Event::RestoreAnswered(o) => f.debug_tuple("RestoreAnswered").field(o).finish(),
            Event::RotatedSessionStored(ok) => f.debug_tuple("RotatedSessionStored").field(ok).finish(),
            Event::KeychainDeleted(r) => f.debug_tuple("KeychainDeleted").field(r).finish(),
            Event::MarkerWritten(ok) => f.debug_tuple("MarkerWritten").field(ok).finish(),
            Event::TelegramState(s) => f.debug_tuple("TelegramState").field(s).finish(),
        }
    }
}

/// Where the decision stands. The host keeps one for the run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Phase {
    #[default]
    Start,
    /// Waiting for the answer to the one open presence question.
    AwaitingPresence,
    AwaitingRestore,
    AwaitingRotated,
    AwaitingDelete,
    AwaitingMarker,
    Done,
}

/// The state machine. One per run: `plan` with what the host observed, then `observe` each result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Migration {
    phase: Phase,
    /// The keychain triple this run may hand over, captured once in `plan` (it is the only shape `SendRestore` accepts).
    triple: Option<Triple>,
    /// The engine's `telegram_status.state` as `plan` saw it, refined by later observations (rule j: read only).
    telegram: TelegramState,
    /// The ownership journal: `plan` reads it, a restore answered by the engine sets it (rule a).
    restore_acknowledged: bool,
    /// How many [`Action::RetryLater`] this run may still answer (rule i).
    retries_left: u8,
}

impl Default for Migration {
    fn default() -> Migration {
        Migration {
            phase: Phase::Start,
            triple: None,
            telegram: TelegramState::Disconnected,
            restore_acknowledged: false,
            retries_left: RETRY_BUDGET,
        }
    }
}

impl Migration {
    pub fn new() -> Migration {
        Migration::default()
    }

    pub fn phase_name(&self) -> &'static str {
        match self.phase {
            Phase::Start => "start",
            Phase::AwaitingPresence => "awaiting_presence",
            Phase::AwaitingRestore => "awaiting_restore",
            Phase::AwaitingRotated => "awaiting_rotated",
            Phase::AwaitingDelete => "awaiting_delete",
            Phase::AwaitingMarker => "awaiting_marker",
            Phase::Done => "done",
        }
    }

    /// Whether the ownership of the engine's session is established for this run (the journal is there).
    pub fn ownership_established(&self) -> bool {
        self.restore_acknowledged
    }

    /// The first decision of a run: everything the host observed before anything is sent.
    pub fn plan(&mut self, ctx: &Context) -> Vec<Action> {
        self.triple = ctx.keychain.triple().cloned();
        self.telegram = ctx.telegram;
        self.restore_acknowledged = ctx.restore_acknowledged;
        self.retries_left = ctx.retry_budget.min(RETRY_BUDGET);
        // (e) the one-time move already happened.
        if ctx.marker {
            self.phase = Phase::Done;
            return vec![Action::Nothing];
        }
        match ctx.engine {
            // Nothing may be sent and nothing may be proved: the triple stays exactly where it is.
            EngineState::Unreachable => self.later(),
            // A peer with no SecretStore (our own daemon, an engine that never heard of the secret lane): honest, and
            // nothing is sent. The keychain keeps the session, so Koda still works against that peer.
            EngineState::NotNegotiated => {
                self.phase = Phase::Done;
                vec![Action::Surface(Code::Unavailable)]
            }
            // Whatever the keychain holds, the presence question is the first thing asked: it is what decides between
            // restoring (rule c), deleting under the journal (rule d'') and refusing to touch an ownerless session (d').
            EngineState::Reachable => {
                self.phase = Phase::AwaitingPresence;
                vec![Action::AskSecretStatus]
            }
        }
    }

    /// One observed result of an action. An event the machine did not ask for changes nothing.
    pub fn observe(&mut self, event: Event) -> Vec<Action> {
        // The phase is taken so every arm must decide what comes next; the fallback is `Done`.
        let phase = std::mem::replace(&mut self.phase, Phase::Done);
        match (phase, event) {
            // (j) an observation is not an answer: another client's broadcast can arrive before our own reply, so it
            // may refine the read-only state and may NEVER advance the restore or prove anything.
            (_, Event::TelegramState(state)) => {
                self.phase = phase;
                self.telegram = state;
                Vec::new()
            }
            (p @ Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::Unknown)) => {
                // (a) `unknown` is not a proof: nothing is deleted, and the question keeps its place in the run (i).
                self.phase = p;
                self.later()
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::NotNegotiated)) => {
                // `bad_request`: the peer has no secret lane after all. Same reading as `EngineState::NotNegotiated`.
                vec![Action::Surface(Code::Unavailable)]
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::Present)) => {
                // (a) presence is only half the proof, and the other half is the journal.
                if !self.restore_acknowledged {
                    // (d') a session we did not put there: no restore, no deletion, no marker. The person decides.
                    return vec![Action::Surface(Code::SessionConflict)];
                }
                // (d'') ownership established: the engine holds OUR session, so the keychain copy is redundant.
                self.phase = Phase::AwaitingDelete;
                vec![Action::DeleteKeychainEntries]
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::Absent)) => {
                if self.restore_acknowledged {
                    // The journal says the engine acknowledged OUR restore and its store is empty now: the two facts
                    // disagree. Nothing is re-sent (a restore is never sent over a journalled ownership) and the
                    // keychain stays the durable copy.
                    return vec![Action::Surface(Code::Failed)];
                }
                match self.triple.clone() {
                    // The engine is connected with a session it did not persist: a restore would be refused
                    // (`telegram_already_connected`) and the keychain is the only durable copy, so it stays.
                    Some(_) if self.telegram == TelegramState::Connected => {
                        vec![Action::Surface(Code::TelegramAlreadyConnected)]
                    }
                    // (c) the restore is built from a validated triple or not at all.
                    Some(triple) => {
                        self.phase = Phase::AwaitingRestore;
                        vec![Action::SendRestore(triple)]
                    }
                    // No keychain entry and the engine has nothing: there was never anything to migrate.
                    None => vec![Action::Nothing],
                }
            }
            (Phase::AwaitingRestore, Event::RestoreAnswered(RestoreOutcome::Ok)) => {
                // (a)/(j) the engine answered our restore: ownership is established and MUST be durable before the
                // presence question that can lead to a deletion.
                self.restore_acknowledged = true;
                self.phase = Phase::AwaitingPresence;
                vec![Action::RecordRestoreAcknowledged, Action::AskSecretStatus]
            }
            (Phase::AwaitingRestore, Event::RestoreAnswered(RestoreOutcome::Rotated(session))) => {
                // (b) the rotated session replaces the island's copy BEFORE any deletion decision.
                self.phase = Phase::AwaitingRotated;
                vec![Action::StoreRotatedSession(session)]
            }
            (Phase::AwaitingRestore, Event::RestoreAnswered(RestoreOutcome::Refused(Code::BadRequest))) => {
                // A peer that does not know the frame at all: the same reading as `StatusAnswer::NotNegotiated`. The
                // credential is not the problem, so nothing is journalled against it.
                vec![Action::Surface(Code::Unavailable)]
            }
            (Phase::AwaitingRestore, Event::RestoreAnswered(RestoreOutcome::Refused(code))) => {
                // (f) the triple stays and only a closed code travels.
                let mut actions = vec![Action::Surface(code)];
                if code.retryable() {
                    // (i) the budget, not the loop, decides how often a transient refusal asks to come back.
                    actions.extend(self.later());
                } else {
                    // (f)/(S2 obligation 10) a refusal a later run cannot fix is journalled, so the same restore is
                    // not re-sent on every start.
                    actions.push(Action::RecordRefused(code));
                }
                actions
            }
            (Phase::AwaitingRotated, Event::RotatedSessionStored(true)) => {
                // (b)/(a) stored first, journalled second, and only then the presence question.
                self.restore_acknowledged = true;
                self.phase = Phase::AwaitingPresence;
                vec![Action::RecordRestoreAcknowledged, Action::AskSecretStatus]
            }
            (Phase::AwaitingRotated, Event::RotatedSessionStored(false)) => {
                // (f) nothing is deleted and nothing is journalled: the engine's own copy is the only one and the
                // island says so.
                vec![Action::Surface(Code::Failed)]
            }
            (Phase::AwaitingDelete, Event::KeychainDeleted(report)) => {
                if report.all_ok() {
                    self.phase = Phase::AwaitingMarker;
                    vec![Action::WriteMarker]
                } else {
                    // (h) no marker: a later run re-issues the idempotent deletions and converges.
                    vec![Action::Surface(Code::Failed)]
                }
            }
            (Phase::AwaitingMarker, Event::MarkerWritten(true)) => vec![Action::Nothing],
            (Phase::AwaitingMarker, Event::MarkerWritten(false)) => vec![Action::Surface(Code::Failed)],
            // An event no phase asked for answers no next step at all and leaves the run where it was.
            _ => {
                self.phase = phase;
                Vec::new()
            }
        }
    }

    /// Rule (i): one [`Action::RetryLater`] while the run's budget lasts, one closed code and `Done` when it does not.
    fn later(&mut self) -> Vec<Action> {
        if self.retries_left == 0 {
            self.phase = Phase::Done;
            return vec![Action::Surface(Code::Unavailable)];
        }
        self.retries_left -= 1;
        vec![Action::RetryLater]
    }
}
