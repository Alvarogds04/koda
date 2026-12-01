//! K3-09 M3 (S1) — the ONE-TIME move of the island's keychain Telegram triple to the engine's SecretStore.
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
//! (a) **The keychain is deleted only after the engine PROVED persistence.** `secret_status{scope:"telegram",
//!     name:"session"}` answering `present:true` is the proof. It is required in both cases: after a successful
//!     `telegram_session_restore`, and when the engine already held the session. Never on a failed restore, never while
//!     the answer is `unknown`, never while the engine is unreachable.
//! (b) **A rotated session is not lost.** Telegram re-authorises the session on restore and the engine answers with a
//!     NEW one (`telegram_session`), already written to its own SecretStore. Koda keeps its keychain copy: the rotated
//!     session REPLACES `telegram-session` before any deletion decision is taken
//!     ([`Action::StoreRotatedSession`]), and if that write fails nothing at all is deleted. Rejected alternative: drop
//!     the island copy the moment the engine returns a rotated session — then a failed engine-side write would leave the
//!     account with no durable session anywhere.
//! (c) **A partial triple is never a restore.** A restore is only ever built from a [`Triple`], which cannot exist
//!     unless all three values are present and on-contract. With the engine reachable a partial set still asks presence
//!     once: `present:true` makes the leftovers redundant copies (rule d) and deletes them; `absent` does neither.
//! (d) **Both copies exist → the engine wins.** `present:true` with a keychain triple still there means the migration
//!     already happened (a previous run deleted nothing, or the engine was logged in from Ajustes): no restore is sent
//!     over it, and the keychain is deleted only once that presence was observed.
//! (e) **Idempotent: every halfway state converges.** A «migrated» marker answers [`Action::Nothing`]. A crash between
//!     the deletions and the marker converges on the next run (the keychain reads empty, the engine answers
//!     `present:true`, the idempotent deletions are re-issued and the marker is written). A halfway DELETE converges too:
//!     the next run reads a partial keychain, asks presence, finds it, deletes the leftovers and writes the marker.
//! (f) **Every failure keeps the keychain triple and surfaces ONLY a closed code** ([`Code`]), never a value.
//! (g) No credential appears in any `Debug`/`Display`/error of these types: [`SecretValue`] and [`Triple`] redact
//!     themselves, exactly like `secrets.rs`'s `TelegramCredentials`.
//! (h) Deletion is attempted per entry independently (as `secrets::forget_telegram` does) and the marker is written only
//!     after all three report ok.
//!
//! ## Failure matrix
//!
//! The full matrix (engine down, restore rejected, no keychain item, both copies, halfway delete, crash between the
//! deletion and the marker) lives in `apps/desktop-tauri/README.md`, «K3-09 M3 (S1) — the Telegram session moves to the
//! engine's SecretStore», next to the frames. Each row is a test here.

use crate::agentclient::SecretValue;
use std::fmt;

#[cfg(test)]
#[path = "telegrammigration_tests.rs"]
mod tests;

/// The three keychain entries this migration retires, named exactly as `secrets.rs` names them. Every deletion is
/// attempted on its own (exactly as `secrets::forget_telegram` does) and the marker waits for all three.
pub const KEYCHAIN_ENTRIES: [&str; 3] =
    [crate::secrets::TELEGRAM_API_ID, crate::secrets::TELEGRAM_API_HASH, crate::secrets::TELEGRAM_SESSION];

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
    /// Some but not all: never a restore, never a deletion (invariant c).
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

/// Whether the peer Koda talked to can serve the secret lane at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineState {
    /// No connection: nothing may be sent, nothing may be proved.
    Unreachable,
    /// A peer that does not speak the secret frames (for example Koda's own daemon, which has no SecretStore).
    NotNegotiated,
    /// An engine that answered on the secret lane.
    Reachable,
}

/// The `secret_status{scope:"telegram",name:"session"}` answer, as the migration reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    /// No answer (yet, or at all): never a proof, never a deletion.
    Unknown,
    Absent,
    Present,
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
/// refused with. A refusal is all the island ever sees — never a value, never free text.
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
    /// anything is deleted (invariant b).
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
/// all three (invariant h). The host feeds this report and it is all the machine ever sees of a deletion: an entry that
/// was ALREADY gone reports ok, which is what lets a re-run after a halfway delete reach the marker.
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
    /// `secret_status{scope:"telegram",name:"session"}` — the presence question, and the only proof there is.
    AskSecretStatus,
    /// `telegram_session_restore` with the keychain triple (only ever built from a complete [`Triple`]).
    SendRestore(Triple),
    /// Write the rotated session back into the keychain entry `telegram-session` (invariant b).
    StoreRotatedSession(SecretValue),
    /// Delete the three keychain entries, each attempted independently.
    DeleteKeychainEntries,
    /// Write the «migrated» marker: only after every deletion reported ok.
    WriteMarker,
    /// Try again later (engine unreachable, a transient refusal, an unknown presence). Everything is kept.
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
}

/// An observable result of an action, fed back into the machine.
#[derive(Clone, PartialEq, Eq)]
pub enum Event {
    /// The `secret_status` reply (or `Unknown` when none arrived).
    SecretStatus(Presence),
    /// What `telegram_session_restore` answered.
    Restore(RestoreOutcome),
    /// Whether the rotated session could be written into the keychain.
    RotatedSessionStored(bool),
    /// The per-entry result of the deletions.
    KeychainDeleted(DeleteReport),
    /// Whether the marker could be written.
    MarkerWritten(bool),
}

impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Event::SecretStatus(p) => f.debug_tuple("SecretStatus").field(p).finish(),
            Event::Restore(o) => f.debug_tuple("Restore").field(o).finish(),
            Event::RotatedSessionStored(ok) => f.debug_tuple("RotatedSessionStored").field(ok).finish(),
            Event::KeychainDeleted(r) => f.debug_tuple("KeychainDeleted").field(r).finish(),
            Event::MarkerWritten(ok) => f.debug_tuple("MarkerWritten").field(ok).finish(),
        }
    }
}

/// Where the decision stands. The host keeps one for the run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Phase {
    #[default]
    Start,
    /// Waiting for the presence answer. `after_restore` separates «the engine may already have it» (absent → restore)
    /// from «the restore just succeeded» (absent → the engine did not persist: nothing is deleted).
    AwaitingPresence { after_restore: bool },
    AwaitingRestore,
    AwaitingRotated,
    AwaitingDelete,
    AwaitingMarker,
    Done,
}

/// The state machine. One per run: `plan` with what the host observed, then `observe` each result.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Migration {
    phase: Phase,
    /// The keychain triple this run may hand over, captured once in `plan` (it is the only shape `SendRestore` accepts).
    triple: Option<Triple>,
    /// The engine's `telegram_status.state` as `plan` saw it (read only).
    telegram: TelegramState,
}

impl Migration {
    pub fn new() -> Migration {
        Migration { phase: Phase::Start, triple: None, telegram: TelegramState::Disconnected }
    }

    pub fn phase_name(&self) -> &'static str {
        match self.phase {
            Phase::Start => "start",
            Phase::AwaitingPresence { .. } => "awaiting_presence",
            Phase::AwaitingRestore => "awaiting_restore",
            Phase::AwaitingRotated => "awaiting_rotated",
            Phase::AwaitingDelete => "awaiting_delete",
            Phase::AwaitingMarker => "awaiting_marker",
            Phase::Done => "done",
        }
    }

    /// The first decision of a run: everything the host observed before anything is sent.
    pub fn plan(&mut self, ctx: &Context) -> Vec<Action> {
        self.triple = ctx.keychain.triple().cloned();
        self.telegram = ctx.telegram;
        // (e) the one-time move already happened.
        if ctx.marker {
            self.phase = Phase::Done;
            return vec![Action::Nothing];
        }
        match ctx.engine {
            // Nothing may be sent and nothing may be proved: the triple stays exactly where it is.
            EngineState::Unreachable => {
                self.phase = Phase::Start;
                vec![Action::RetryLater]
            }
            // A peer with no SecretStore (our own daemon, an engine that never heard of the secret lane): honest, and
            // nothing is sent. The keychain keeps the session, so Koda still works against that peer.
            EngineState::NotNegotiated => {
                self.phase = Phase::Done;
                vec![Action::Surface(Code::Unavailable)]
            }
            EngineState::Reachable => match &ctx.keychain {
                // (c) a partial triple is never a restore — and never a dead end: presence decides. `present` makes the
                // leftovers redundant copies (d); `absent` sends nothing (no triple, so no restore can be built below).
                KeychainState::Absent | KeychainState::Partial | KeychainState::Complete(_) => {
                    self.phase = Phase::AwaitingPresence { after_restore: false };
                    vec![Action::AskSecretStatus]
                }
            },
        }
    }

    /// One observed result of an action. An event the machine did not ask for changes nothing.
    pub fn observe(&mut self, event: Event) -> Vec<Action> {
        // The phase is taken so every arm must decide what comes next; the fallback is `Done`.
        let phase = std::mem::replace(&mut self.phase, Phase::Done);
        match (phase, event) {
            (p @ Phase::AwaitingPresence { .. }, Event::SecretStatus(Presence::Unknown)) => {
                // (a) `unknown` is not a proof: nothing is deleted, and the question keeps its place in the run.
                self.phase = p;
                vec![Action::RetryLater]
            }
            (Phase::AwaitingPresence { .. }, Event::SecretStatus(Presence::Present)) => {
                // (a) and (d): the engine PROVED it holds the session (either it already did, or the restore just
                // succeeded). Only now may the keychain be retired — and no restore is ever sent over it.
                self.phase = Phase::AwaitingDelete;
                vec![Action::DeleteKeychainEntries]
            }
            (Phase::AwaitingPresence { after_restore: true, .. }, Event::SecretStatus(Presence::Absent)) => {
                // The restore was accepted and the engine still does not hold it: never delete, never claim it worked.
                vec![Action::Surface(Code::Failed)]
            }
            (Phase::AwaitingPresence { after_restore: false }, Event::SecretStatus(Presence::Absent)) => {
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
            (Phase::AwaitingRestore, Event::Restore(RestoreOutcome::Ok)) => {
                self.phase = Phase::AwaitingPresence { after_restore: true };
                vec![Action::AskSecretStatus]
            }
            (Phase::AwaitingRestore, Event::Restore(RestoreOutcome::Rotated(session))) => {
                // (b) the rotated session replaces the island's copy BEFORE any deletion decision.
                self.phase = Phase::AwaitingRotated;
                vec![Action::StoreRotatedSession(session)]
            }
            (Phase::AwaitingRestore, Event::Restore(RestoreOutcome::Refused(code))) => {
                // (f) the triple stays and only a closed code travels. A transient refusal also asks to try later.
                let mut actions = vec![Action::Surface(code)];
                if code.retryable() {
                    actions.push(Action::RetryLater);
                }
                actions
            }
            (Phase::AwaitingRotated, Event::RotatedSessionStored(true)) => {
                self.phase = Phase::AwaitingPresence { after_restore: true };
                vec![Action::AskSecretStatus]
            }
            (Phase::AwaitingRotated, Event::RotatedSessionStored(false)) => {
                // (f) nothing is deleted: the engine's own copy is the only one and the island says so.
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
}
