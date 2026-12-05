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
//!     ([`Action::RecordRestoreAcknowledged`]). With the journal AND the engine's own proof of ownership travelling IN
//!     the presence answer ([`StatusAnswer::Present]'s `proved`, rule m), a presence proof deletes; with either fact
//!     missing the island does NOT delete: without the journal it does not
//!     restore either, it surfaces [`Code::SessionConflict`] and leaves everything for the person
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
//!     acknowledged: ownership is established, so the deletions (and the marker) proceed — but only with the engine's
//!     own ownership proof (rule m); a crash between the restore and the delete converges through the JOURNAL, never
//!     through presence alone.
//! (e) **Idempotent: every halfway state converges.** A «migrated» marker answers [`Action::Nothing`]. A crash between
//!     the deletions and the marker converges on the next run (the keychain reads empty, the journal is there, the
//!     engine answers `present:true`, the idempotent deletions are re-issued and the marker is written). A halfway
//!     DELETE converges too: the next run reads a partial keychain, asks presence, finds it and deletes the leftovers.
//! (f) **Every failure keeps the keychain triple and surfaces ONLY a closed code** ([`Code`]), never a value.
//! (g) No credential appears in any `Debug`/`Display`/error of these types: [`SecretValue`] and [`Triple`] redact
//!     themselves, exactly like `secrets.rs`'s `TelegramCredentials`.
//! (h) Deletion is attempted per entry independently (as `secrets::forget_telegram` does) and the marker is written only
//!     after all three report ok.
//! (i) **Bounded retries, and the budget is the HOST's.** The engine allows 30 secret frames per minute per connection,
//!     and a run asks `secret_status` at most twice in the normal path (before the restore and after it). A transient
//!     outcome — an unreachable engine when the run is planned, an `unknown` presence, a retryable restore refusal —
//!     answers [`Action::RetryLater`] while the budget lasts and ONE closed code when it does not. The retry is the
//!     host's: it asks again after a backoff, keeping the open presence question in its place (a late answer still
//!     counts) and starting a NEW run when a restore was refused. The counter lives in [`Context::retry_budget`] (the
//!     REMAINING attempts, which the host persists between runs: `plan` only caps it at [`RETRY_BUDGET`] and never raises
//!     it), and [`Migration::retries_left`] is the number the host stores afterwards. Which code the last slot reports
//!     depends on the path, and each one reports exactly one: an unreachable engine and an `unknown` presence end in
//!     [`Code::Unavailable`], while a retryable REFUSAL of the restore ends with ITS OWN code (`rate_limited`, `paused`,
//!     `telegram_flood_wait`, `telegram_unavailable`, `unavailable`) — the person and the host must see why the restore
//!     did not happen, not a generic reading of it. One decision never reports two codes, and no path retries for ever.
//! (j) **The restore is answered by ONE frame, and only that frame counts.** The reply to a
//!     `telegram_session_restore` is `telegram_session` (rotated) or `telegram_status{state:"connected"}` (not
//!     rotated), and a BROADCAST `telegram_status` — `connected` caused by another client, or the engine's own
//!     `disconnected`/`awaiting_*` — can arrive earlier. The host therefore feeds [`Event::RestoreAnswered`] only for the
//!     frame that answered its own request; any other status arrives as [`Event::TelegramState`], which updates the
//!     read-only state and NEVER advances a phase or deletes anything. `agentclient::RestoreAnswerGate` is the pure half
//!     of that match (one restore in flight), and it accepts a status as the answer only when its state is `connected`, so
//!     a non-`connected` observation can never be read as a refused restore and recorded.
//! (k) **The journal is machine-checked.** A successful restore (answered `Ok`, or a rotated session stored) does NOT
//!     make ownership a fact: the machine emits ONLY [`Action::RecordRestoreAcknowledged`] and waits (`awaiting_journal`).
//!     [`Event::JournalWritten(true)`] is the ack that sets the flag and opens the presence question; `false` (a failed
//!     write, or a write nobody confirmed — a timeout is fed as `false`) ends the run with [`Code::Failed`], leaves the
//!     in-memory flag FALSE, deletes nothing and writes no marker. An ack in any other phase answers nothing, so the
//!     only way to a [`Action::DeleteKeychainEntries`] is a fresh `present:true` AND a journal that is on disk (or the
//!     one a previous run left in [`Context::restore_acknowledged`]).
//! (l) **A journalled ownership with an empty store is a LOST session.** The journal says the engine acknowledged our
//!     restore and its store is empty now, which means the engine lost the session (its keystore was reset, or the
//!     person logged out there). Nothing is re-sent — a restore could resurrect a session the person ended on purpose,
//!     and the journal says we already did it once — and nothing is deleted, so the run surfaces [`Code::SessionLost`]
//!     and stops. It is not a permanent refusal ([`Action::RecordRefused`] is for the codes the engine sends) and the
//!     keychain keeps the only durable copy. Clearing the journal so the person may choose to restore again is a
//!     person-initiated action that does not exist yet.
//! (m) **Deletion also needs the ENGINE's proof of ownership, and the proof rides the presence ANSWER.** The journal
//!     says a restore of ours was acknowledged, not that the session the engine holds NOW is the one we restored
//!     (R1-001: a broadcast `connected` of another client can be taken as our answer, so a fresh `present:true` may be
//!     THAT client's session). The missing fact is a fingerprint of the session the engine stores: Jesscore R28 puts it
//!     in the reply of the asking connection, and a host that claims the proof compares it with the fingerprint it
//!     JOURNALLED when it acknowledged the restore. The proof therefore arrives WITH the answer
//!     ([`StatusAnswer::Present { proved }`]) and never at `plan` time: a `proved:false` answer with a durable journal
//!     asks [`Action::Nothing`] and the run ends — no deletion, no marker, keychain kept. The copy-only host never
//!     claims a proof (it always feeds `proved:false`), so no production run reaches the deletion; that changes only in
//!     a later slice, with R28 and a serialization story for keychain writers.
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
//! delete, unsolicited status, rotated session, halfway delete, crash between the deletion and the marker, a journal
//! that could not be written, a session the engine lost, an error code nobody knows) lives in
//! `apps/desktop-tauri/README.md`, «K3-09 M3 (S1/S2a) — the Telegram session moves to the engine's SecretStore», next to
//! the frames. Each row is a test here.

use crate::agentclient::SecretValue;
use std::fmt;

#[cfg(test)]
#[path = "telegrammigration_tests.rs"]
mod tests;

/// The three keychain entries this migration retires, named exactly as `secrets.rs` names them. Every deletion is
/// attempted on its own (exactly as `secrets::forget_telegram` does) and the marker waits for all three.
pub const KEYCHAIN_ENTRIES: [&str; 3] =
    [crate::secrets::TELEGRAM_API_ID, crate::secrets::TELEGRAM_API_HASH, crate::secrets::TELEGRAM_SESSION];

/// How many times ONE run may answer [`Action::RetryLater`] before it gives up (rule i). The engine's budget is 30 secret
/// frames per minute per connection and a normal run spends two of them. The code the last slot reports is the path's:
/// [`Code::Unavailable`] when the run only retried (engine unreachable, `unknown` presence), the refusal's own code when a
/// retryable restore was refused.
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
    /// `present:true` for that exact id: the engine holds A session (rule a: not necessarily ours). `proved` is the
    /// engine's OWN ownership proof travelling with this answer (rule m): the fingerprint of the session it stores (R28
    /// `stored.fp`) matched the fingerprint the host JOURNALLED with the acknowledgement. Only the
    /// CALLER computes it, only from the reply to the presence question it just asked — never from a cached read, never
    /// from the restore answer — and a missing or malformed fingerprint is `false`. Without it a `present:true` only
    /// copies, and the copy-only executor never computes one (it always feeds `false`).
    Present { proved: bool },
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
    /// The journal says the engine acknowledged OUR restore and its store is EMPTY: the engine lost the session (its
    /// keystore was reset, or the person logged out there). Nothing is re-sent, nothing is deleted (rule l).
    SessionLost,
    /// V2: the persisted retry budget is spent and no refusal was recorded, so a start sends NOTHING at all — not even
    /// the presence ask (a foreign generic refusal costs retries, and it can never become a permanent record). The island's
    /// own reading, never on the wire: it says «Koda stopped trying until a person clears the state» (DEUDA-0.3).
    RetryBudgetSpent,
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
            Code::SessionLost => "session_lost",
            Code::RetryBudgetSpent => "retry_budget_spent",
        }
    }

    /// Whether the ENGINE can send this code. `session_conflict` and `session_lost` are the island's own readings of a
    /// fact the engine never reports as an error, and `retry_budget_spent` is a conclusion of this host, never a frame —
    /// so an `error` carrying one of them is not a documented refusal: the machine reads it as `unavailable` (retryable,
    /// never journalled) instead of disabling the migration forever.
    pub fn engine_sent(self) -> bool {
        !matches!(self, Code::SessionConflict | Code::SessionLost | Code::RetryBudgetSpent)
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
            Code::SessionLost,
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
    /// the island directory, and only then go on (rule a/d''/k). The ONLY action after a successful restore: the host
    /// answers [`Event::JournalWritten`], and the presence question is not asked until that ack arrives.
    RecordRestoreAcknowledged,
    /// Delete the three keychain entries, each attempted independently.
    DeleteKeychainEntries,
    /// Write the «migrated» marker: only after every deletion reported ok.
    WriteMarker,
    /// Persist a refusal that a later run cannot fix, so the host does not re-send the same restore on every start
    /// (README «The invariants» 6, the `RecordRefused(code)` row of the seam). Only a code the ENGINE can send and
    /// that no later run can fix is ever recorded here. Never a value, never free text.
    RecordRefused(Code),
    /// Try again later (engine unreachable, a transient refusal, an unknown presence, a request that never opened).
    /// Everything is kept, the count is bounded by the budget the host carries (rule i), and the retry is a NEW attempt.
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
    /// How many [`Action::RetryLater`] this run may still answer (rule i). The host passes the REMAINING attempts it
    /// persisted, not the full budget: `plan` caps anything larger at [`RETRY_BUDGET`] and never raises it, and
    /// [`Migration::retries_left`] is the number the host persists after the run.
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
    /// Whether the 0600 ownership journal could be written ([`Action::RecordRestoreAcknowledged`]). A failed write must
    /// be fed as `false`, and a write nobody confirmed is a timeout: the host feeds `false` (rule k).
    JournalWritten(bool),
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
            Event::JournalWritten(ok) => f.debug_tuple("JournalWritten").field(ok).finish(),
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
    /// Waiting for the host to confirm the 0600 ownership journal write (rule k).
    AwaitingJournal,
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
            Phase::AwaitingJournal => "awaiting_journal",
            Phase::AwaitingDelete => "awaiting_delete",
            Phase::AwaitingMarker => "awaiting_marker",
            Phase::Done => "done",
        }
    }

    /// Whether the ownership of the engine's session is established for this run (the journal is there).
    pub fn ownership_established(&self) -> bool {
        self.restore_acknowledged
    }

    /// How many [`Action::RetryLater`] this run may still answer. The host owns the counter ACROSS attempts: it persists
    /// this number (and `ctx.retry_budget` on the next `plan`) instead of handing the full budget back every time.
    pub fn retries_left(&self) -> u8 {
        self.retries_left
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
        // V2 (R4-001): the budget is spent and nothing was recorded as a refusal. NOTHING is sent from here on — the
        // presence ask included — because asking again can only replay the same timed-out restore on every start for
        // ever. This is not `Nothing`: the island says so with its OWN code, so the person is told Koda stopped trying
        // and that nothing on this computer changed, and no retry is promised (the budget is the promise that was spent).
        if self.retries_left == 0 {
            self.phase = Phase::Done;
            return vec![Action::Surface(Code::RetryBudgetSpent)];
        }
        match ctx.engine {
            // Nothing may be sent and nothing may be proved: the triple stays exactly where it is.
            EngineState::Unreachable => self.retry_or_give_up(),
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
                self.retry_or_give_up()
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::NotNegotiated)) => {
                // `bad_request`: the peer has no secret lane after all. Same reading as `EngineState::NotNegotiated`.
                vec![Action::Surface(Code::Unavailable)]
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::Present { proved })) => {
                // (a) presence is only half the proof, and the other half is the journal.
                if !self.restore_acknowledged {
                    // (d') a session we did not put there: no restore, no deletion, no marker. The person decides.
                    return vec![Action::Surface(Code::SessionConflict)];
                }
                // (m) the journal says we restored into an empty store, but a fresh `present:true` proves «a session
                // exists», never «it is ours» (R1-001: another client's `connected` can be taken as our answer).
                // Copy-only unless THIS answer carries the engine's proof that the stored session is ours: nothing is
                // deleted, no marker is written, and a later run converges once an answer proves ownership.
                // (d'') ownership established and proved: the keychain copy is redundant.
                if !proved {
                    return vec![Action::Nothing];
                }
                self.phase = Phase::AwaitingDelete;
                vec![Action::DeleteKeychainEntries]
            }
            (Phase::AwaitingPresence, Event::SecretStatus(StatusAnswer::Absent)) => {
                if self.restore_acknowledged {
                    // (l) the journal says the engine acknowledged OUR restore and its store is empty now: the engine LOST
                    // our session (its keystore was reset, or the person logged out there). Nothing is re-sent — that
                    // could resurrect a session the person ended on purpose, and the journal says we already restored
                    // once — nothing is deleted and no marker is written. The host explains `session_lost`; clearing the
                    // journal is a person-initiated action that does not exist yet (DEUDA-0.3).
                    return vec![Action::Surface(Code::SessionLost)];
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
                // (a)/(k) the engine answered our restore. Ownership is NOTHING until the 0600 journal is durable on
                // disk, so the ONLY action from here is that write: the presence question that can lead to a deletion
                // waits for `Event::JournalWritten(true)`.
                self.phase = Phase::AwaitingJournal;
                vec![Action::RecordRestoreAcknowledged]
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
            (Phase::AwaitingRestore, Event::RestoreAnswered(RestoreOutcome::Refused(code))) => self.refused_restore(code),
            (Phase::AwaitingJournal, Event::JournalWritten(true)) => {
                // (k) the write is durable: NOW ownership is a fact this run may act on, and only now is the presence
                // question (the one that can retire the keychain) asked.
                self.restore_acknowledged = true;
                self.phase = Phase::AwaitingPresence;
                vec![Action::AskSecretStatus]
            }
            (Phase::AwaitingJournal, Event::JournalWritten(false)) => {
                // (k) the write failed, or nobody confirmed it (a timeout is fed as `false`). Nothing is deleted, no
                // marker is written and the in-memory flag is NOT trusted in place of the ack: the run ends here.
                vec![Action::Surface(Code::Failed)]
            }
            (Phase::AwaitingRotated, Event::RotatedSessionStored(true)) => {
                // (b)/(a)/(k) stored first, journalled second, and nothing asked until the journal is confirmed.
                self.phase = Phase::AwaitingJournal;
                vec![Action::RecordRestoreAcknowledged]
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

    /// Rule (i): one [`Action::RetryLater`] while the budget lasts; when it does not, one closed code and the run ENDS
    /// (`Done`). Callers keep the phase when the retry means «ask the same question again» (the retry is then repeated by
    /// the host inside the same attempt); a path that ends its attempt sets `Done` itself.
    ///
    /// The unit spent here may be the LAST one: then no next attempt exists, so the answer surfaces
    /// [`Code::RetryBudgetSpent`], and the [`Action::RetryLater`] is only how the host persists the zero (`refused`).
    fn retry_or_give_up(&mut self) -> Vec<Action> {
        if self.spend_retry() {
            if self.retries_left == 0 {
                return vec![Action::Surface(Code::RetryBudgetSpent), Action::RetryLater];
            }
            return vec![Action::RetryLater];
        }
        self.phase = Phase::Done;
        vec![Action::Surface(Code::Unavailable)]
    }

    /// One retry out of the budget: `false` when the run has nothing left. Pure bookkeeping, so the two callers can
    /// shape their answer (the retry-only path and the refusal that answers with its own code).
    fn spend_retry(&mut self) -> bool {
        if self.retries_left == 0 {
            return false;
        }
        self.retries_left -= 1;
        true
    }

    /// (f)/(i)/(R4-004) A refused restore keeps the triple and surfaces ONE code. A retryable refusal asks to come back
    /// while the budget lasts and, on the slot that has nothing left, answers with its OWN code and ends the run (never
    /// `Surface(code)` + `Surface(unavailable)` for one decision). A non-retryable one is recorded so the same restore is
    /// not re-sent on every start — but only when the ENGINE can send it: an island-only or unknown code is read as
    /// `unavailable`, because a record disables the migration for ever (R4-002).
    fn refused_restore(&mut self, code: Code) -> Vec<Action> {
        let code = if code.engine_sent() { code } else { Code::Unavailable };
        if code.retryable() {
            // The last unit spent persists 0, so the next start sends NOTHING (V2): the transient code must not travel
            // with a retry promise nobody keeps, and the exhaustion is said NOW.
            let spent = self.spend_retry();
            let surfaced = if spent && self.retries_left == 0 { Code::RetryBudgetSpent } else { code };
            let mut actions = vec![Action::Surface(surfaced)];
            if spent {
                actions.push(Action::RetryLater);
            }
            actions
        } else {
            vec![Action::Surface(code), Action::RecordRefused(code)]
        }
    }
}
