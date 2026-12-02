//! K3-09 M3 (S2b-2b-U1) — the WIRE module: what the copy-only executor is GIVEN, the notice it leaves, and the
//! [`Engine`] adapter over a real connection.
//!
//! Pure: no globals, no keychain, no socket. Three closed gates and one adapter, and nothing here decides anything the
//! machine already decides:
//!
//! - [`engine_state`] and [`telegram_state`] read the settings view and answer `None` when the view does not say, so a
//!   caller does not run at all instead of inventing an engine that is down or a Telegram that is disconnected
//!   (R1-002: the state is GIVEN, never assumed).
//! - [`notice`] is the closed object the settings page shows: a state and a closed code, never free text and never a
//!   credential.
//! - [`ConnEngine`] is the [`Engine`] port over an injected send and a channel of bursts. The wire carries no request id,
//!   so an answer is recognised by the SHAPE its request can be answered with: a burst is the answer only when it carries
//!   a frame of that closed set, and a burst without one is entirely a broadcast (buffered, one deadline).
//!
//! **Accepted limit** (R3-001/R4-001/C5), until the engine echoes a request id (R29): the wire carries none, so at this
//! layer another client's `telegram_status{connected}` is indistinguishable from a restore reply, and a LATE reply to a
//! timed-out ask can match the next ask by shape. The `error` case is narrowed by [`answers_a_restore`] (only the codes
//! this request can be refused with answer it), but a related-looking `telegram_*` error produced by ANOTHER request is
//! still indistinguishable until R29. It is safe TODAY only because the executor is copy-only: it never
//! deletes or writes a keychain entry, never writes `migrated`, and persists only a retry budget or a refusal — so the
//! worst a misattributed answer causes is a wrongly judged ATTEMPT (a retry, `session_conflict` or `failed` shown to the
//! person), never a lost credential. The real fix is an echoed `reqId` on those replies (R29); until then the retirement
//! slice (deletion) MUST NOT be built on this adapter.
//!
//! U2 (not this unit) is what calls these: it maps the view, runs the executor once and publishes the notice.

use crate::telegrammigration::{Code, EngineState, TelegramState};
use crate::telegrammigration_host::{Engine, Outcome};
use serde_json::Value;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

#[cfg(test)]
#[path = "telegrammigration_wire_tests.rs"]
mod tests;

/// The engine state from the settings view's own closed `connection`: ONLY `"connected"` is an engine this run may talk
/// to. Any other value, an absent key or a view that carries no string is `None` — «no engine today» — and the caller
/// neither runs nor claims its guard. `EngineState::NotNegotiated` is never read from a view: it is judged by an ANSWER
/// (`bad_request` to a secret frame, README «The peer that has no secret lane»).
pub fn engine_state(view: &Value) -> Option<EngineState> {
    match view.get("connection").and_then(Value::as_str) {
        Some("connected") => Some(EngineState::Reachable),
        _ => None,
    }
}

/// The Telegram state the machine starts from, read from the view's `telegram.state`. `None` when the view carries no
/// closed state at all (no `telegram`, no `state`, an unknown or a non-string one): the caller waits for a view that
/// does, because guessing `disconnected` is exactly the R1-002 defect.
///
/// `awaiting_code`/`awaiting_password` are `None` on purpose (C2 item 9): an interactive login IN FLIGHT owns the
/// Telegram connection, and the daemon's `restore()` starts by cancelling the pending login — a migration run there would
/// kill the login the person is in the middle of. The run then waits for a later view (a login that finished, or none
/// started), and the legacy restore is gated by its own `restore_allowed` for the same reason.
pub fn telegram_state(view: &Value) -> Option<TelegramState> {
    match view.get("telegram")?.get("state").and_then(Value::as_str)? {
        // Nobody is driving Telegram: these are the states a restore may start from.
        "disconnected" => Some(TelegramState::Disconnected),
        "connected" => Some(TelegramState::Connected),
        // A login in flight: not now, and nothing is claimed (see above).
        "awaiting_code" | "awaiting_password" => None,
        _ => None,
    }
}

/// The closed notice of one run, exactly `{"state": <one of five>, "code": <closed code or null>}`: no sentence, no
/// path, no value. `state` is what the page needs for its own line («copied», «retry», …); `code` is the closed code
/// when there is one.
pub fn notice(outcome: &Outcome) -> Value {
    let (state, code) = match outcome {
        Outcome::Nothing | Outcome::AlreadyRan => ("none", None),
        Outcome::CopyOnly => ("copied", None),
        // Nothing left is persisted by a `RetryLater`, but a `retry` notice promises the next start, so it is `refused`.
        Outcome::RetryLater { retries_left, code } if *retries_left == 0 => ("refused", *code),
        Outcome::RetryLater { code, .. } => ("retry", *code),
        Outcome::Refused(code) => ("refused", Some(*code)),
        Outcome::Surface(code) if needs_a_person(*code) => ("refused", Some(*code)),
        Outcome::Surface(code) => ("failed", Some(*code)),
    };
    serde_json::json!({ "state": state, "code": code.map(Code::as_str) })
}

/// A `Surface` code that a retry cannot fix and a person must decide on: the engine refused the credentials or its
/// store, or the island found a session it cannot claim / has lost. Everything else — `failed`, `unavailable`, the
/// retryable Telegram codes — reads as `failed`.
fn needs_a_person(code: Code) -> bool {
    matches!(
        code,
        Code::SessionConflict
            | Code::SessionLost
            // V2: the budget is spent — a retry cannot fix it and only a person can clear the state file (DEUDA-0.3).
            | Code::RetryBudgetSpent
            | Code::TelegramSessionInvalid
            | Code::TelegramCredentialsInvalid
            | Code::StoreNotPrivate
            | Code::TelegramAlreadyConnected
    )
}

/// The closed answer set of the ONE request that was sent.
enum Expected {
    /// `secret_status` for the secret the line asked about → a `secret_status` frame **about that secret** (R1-002: a
    /// frame about another one is a broadcast) or an `error` (no secret lane ⇒ `bad_request`).
    Presence { scope: String, name: String },
    /// `telegram_session_restore` → `telegram_session`, an `error`, or `telegram_status{connected}` — the only status that
    /// can answer; every other state is a broadcast.
    Restore,
}

/// The closed code an `error` frame carries, when it is one of the machine's own (an unknown code is not a code).
fn error_code(frame: &Value) -> Option<Code> {
    Code::from_wire(frame.get("code").and_then(Value::as_str)?)
}

/// The closed codes the ENGINE can answer `telegram_session_restore` with. An `error` carrying one of these while we wait
/// for the restore is OURS; the generic ones — `failed`, `bad_request`, `unavailable` — are what ANY other request of this
/// connection (our own refresh, the reply of the command that triggered the run) can produce, so such a frame is somebody
/// else's refusal: a broadcast, and the wait goes on (C5). `store_not_private` closes the Telegram step, `rate_limited`
/// and `paused` are the engine's own flow control, and the `telegram_*` family is Telegram's report.
/// `session_conflict`/`session_lost` never arrive from an engine at all ([`Code::engine_sent`]).
fn answers_a_restore(code: Code) -> bool {
    code.engine_sent() && !matches!(code, Code::Failed | Code::BadRequest | Code::Unavailable)
}

impl Expected {
    fn accepts(&self, frame: &Value) -> bool {
        let kind = frame.get("type").and_then(Value::as_str);
        match self {
            Expected::Presence { scope, name } => match kind {
                // A peer without the secret lane answers `bad_request` (README «The peer that has no secret lane»). Any
                // OTHER error is another request's refusal: not ours, so it is buffered and the wait goes on (C5).
                Some("error") => error_code(frame) == Some(Code::BadRequest),
                Some("secret_status") => {
                    frame.get("scope").and_then(Value::as_str) == Some(scope.as_str())
                        && frame.get("name").and_then(Value::as_str) == Some(name.as_str())
                }
                _ => false,
            },
            Expected::Restore => match kind {
                Some("telegram_session") => true,
                // Only the codes this request can be refused with (C5): a generic `error` is a broadcast.
                Some("error") => error_code(frame).is_some_and(answers_a_restore),
                Some("telegram_status") => frame.get("state").and_then(Value::as_str) == Some("connected"),
                _ => false,
            },
        }
    }
}

/// The closed set of requests the executor sends — and therefore the ONLY ones this adapter writes: an unknown request
/// can never be correlated with an answer, so it is `None` and nothing leaves.
fn expected_answer(line: &str) -> Option<Expected> {
    let request = serde_json::from_str::<Value>(line).ok()?;
    match request.get("type")?.as_str()? {
        // The secret the line names IS the correlation: `agentclient` builds `<scope, name>` into it.
        "secret_status" => Some(Expected::Presence {
            scope: request.get("scope")?.as_str()?.to_owned(),
            name: request.get("name")?.as_str()?.to_owned(),
        }),
        "telegram_session_restore" => Some(Expected::Restore),
        _ => None,
    }
}

/// A frame that may be kept as an observation. A `telegram_session` carries a credential: when it is not THE answer it
/// is dropped at buffering time, never stored and never returned (R1-001).
fn is_broadcast(frame: &Value) -> bool {
    frame.get("type").and_then(Value::as_str) != Some("telegram_session")
}

/// The [`Engine`] port over a real connection: `send` writes one request line and answers whether it left, `rx`
/// delivers the frames of each read as ONE burst, and `timeout` is how long an answer may take (the reader batches for
/// 500 ms, so a caller passes something generously larger; tests pass milliseconds).
///
/// An answer is only what arrives AFTER our line left: every burst already in the channel is drained as a broadcast
/// first, so a `telegram_status` read before the ask can never be mistaken for its reply. A send failure or a timeout
/// is `None` — a LOST answer, never an empty one.
///
/// The work of one ask is bounded ([`MAX_POLLS`] bursts between deadline checks, [`BROADCAST_CAP`] frames kept, newest
/// first). No `Debug` is derived: the buffer holds frames off the wire.
pub struct ConnEngine<'a> {
    send: Box<dyn FnMut(&str) -> bool + 'a>,
    rx: Receiver<Vec<Value>>,
    timeout: Duration,
    pending: Vec<Value>,
    dropped_sessions: usize,
}

/// The most queued bursts read in a row before the deadline bounds the ask again.
const MAX_POLLS: usize = 64;
/// The most broadcast frames kept between reads; beyond it the OLDEST are dropped, the newest kept.
const BROADCAST_CAP: usize = 256;

impl<'a> ConnEngine<'a> {
    pub fn new(send: Box<dyn FnMut(&str) -> bool + 'a>, rx: Receiver<Vec<Value>>, timeout: Duration) -> ConnEngine<'a> {
        ConnEngine { send, rx, timeout, pending: Vec::new(), dropped_sessions: 0 }
    }
    /// How many credential-bearing frames were dropped instead of buffered — a count, never the content.
    pub fn dropped_sessions(&self) -> usize {
        self.dropped_sessions
    }
    /// Drops at most `limit` waiting bursts into the buffer, each one capped as it arrives: a backlog can neither keep a
    /// caller working nor grow the buffer past [`BROADCAST_CAP`].
    fn drain_into_pending(&mut self, limit: usize) {
        for _ in 0..limit {
            match self.rx.try_recv() {
                Ok(burst) => self.keep(burst),
                Err(_) => return,
            }
        }
    }
    /// The answer burst as the caller may see it: a presence question never carries a credential back (R1-001), a
    /// restore question returns its `telegram_session` untouched — there it IS the answer.
    fn answer(&mut self, expected: &Expected, burst: Vec<Value>) -> Vec<Value> {
        if !matches!(expected, Expected::Presence { .. }) {
            return burst;
        }
        let before = burst.len();
        let kept: Vec<Value> = burst.into_iter().filter(is_broadcast).collect();
        self.dropped_sessions += before - kept.len();
        kept
    }
    /// Buffers observed frames: a credential-bearing `telegram_session` is dropped here (R1-001), and only the newest
    /// [`BROADCAST_CAP`] frames are kept (R3-001).
    fn keep(&mut self, burst: Vec<Value>) {
        let before = burst.len();
        let kept: Vec<Value> = burst.into_iter().filter(is_broadcast).collect();
        self.dropped_sessions += before - kept.len();
        self.pending.extend(kept);
        if self.pending.len() > BROADCAST_CAP {
            let excess = self.pending.len() - BROADCAST_CAP;
            self.pending.drain(..excess);
        }
    }
}

impl Engine for ConnEngine<'_> {
    fn ask(&mut self, line: &str) -> Option<Vec<Value>> {
        let expected = expected_answer(line)?; // fail closed: no recognisable answer, no write
        // Frames that arrived while nothing was asked are broadcasts. They are drained BEFORE the line leaves, so they
        // can never become its answer.
        self.drain_into_pending(MAX_POLLS);
        if !(self.send)(line) {
            // A line that never left cannot be answered: nothing is waited for, and whatever comes later is a
            // broadcast on the next read.
            return None;
        }
        let deadline = std::time::Instant::now() + self.timeout;
        let mut polls = 0;
        loop {
            // POLL first, so a reply queued under a zero timeout is not lost to the clock (CV-001) — but at most
            // MAX_POLLS in a row: the deadline is consulted at least that often, so a backlogged channel cannot hold
            // the ask working past the wait it promised (R3-001).
            if polls < MAX_POLLS {
                polls += 1;
                if let Ok(burst) = self.rx.try_recv() {
                    if burst.iter().any(|frame| expected.accepts(frame)) {
                        return Some(self.answer(&expected, burst));
                    }
                    self.keep(burst); // no expected frame: entirely a broadcast
                    continue;
                }
            }
            let remaining = deadline.checked_duration_since(std::time::Instant::now())?;
            polls = 0;
            match self.rx.recv_timeout(remaining) {
                Ok(burst) if burst.iter().any(|frame| expected.accepts(frame)) => return Some(self.answer(&expected, burst)),
                Ok(burst) => self.keep(burst), // no expected frame: entirely a broadcast
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return None,
            }
        }
    }

    fn broadcasts(&mut self) -> Vec<Value> {
        self.drain_into_pending(usize::MAX);
        std::mem::take(&mut self.pending)
    }
}
