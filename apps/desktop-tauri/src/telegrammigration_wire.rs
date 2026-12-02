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
//! - [`ConnEngine`] is the [`Engine`] port over an injected send and a channel of bursts: an answer is only what
//!   arrives AFTER the line left, and anything that arrived before it is a broadcast.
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
pub fn telegram_state(view: &Value) -> Option<TelegramState> {
    match view.get("telegram")?.get("state").and_then(Value::as_str)? {
        "disconnected" => Some(TelegramState::Disconnected),
        "awaiting_code" => Some(TelegramState::AwaitingCode),
        "awaiting_password" => Some(TelegramState::AwaitingPassword),
        "connected" => Some(TelegramState::Connected),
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
            | Code::TelegramSessionInvalid
            | Code::TelegramCredentialsInvalid
            | Code::StoreNotPrivate
            | Code::TelegramAlreadyConnected
    )
}

/// The [`Engine`] port over a real connection: `send` writes one request line and answers whether it left, `rx`
/// delivers the frames of each read as ONE burst, and `timeout` is how long an answer may take (the reader batches for
/// 500 ms, so a caller passes something generously larger; tests pass milliseconds).
///
/// An answer is only what arrives AFTER our line left: every burst already in the channel is drained as a broadcast
/// first, so a `telegram_status` read before the ask can never be mistaken for its reply. A send failure or a timeout
/// is `None` — a LOST answer, never an empty one.
pub struct ConnEngine {
    send: Box<dyn FnMut(&str) -> bool>,
    rx: Receiver<Vec<Value>>,
    timeout: Duration,
    pending: Vec<Value>,
}

impl ConnEngine {
    pub fn new(send: Box<dyn FnMut(&str) -> bool>, rx: Receiver<Vec<Value>>, timeout: Duration) -> ConnEngine {
        ConnEngine { send, rx, timeout, pending: Vec::new() }
    }
    /// Everything already waiting in the channel, drained without blocking, appended to `into`.
    fn drain(&self, into: &mut Vec<Value>) {
        while let Ok(burst) = self.rx.try_recv() {
            into.extend(burst);
        }
    }
}

impl Engine for ConnEngine {
    fn ask(&mut self, line: &str) -> Option<Vec<Value>> {
        // Frames that arrived while nothing was asked are broadcasts. They are drained BEFORE the line leaves, so they
        // can never become its answer.
        let mut pending = std::mem::take(&mut self.pending);
        self.drain(&mut pending);
        self.pending = pending;
        if !(self.send)(line) {
            // A line that never left cannot be answered: nothing is waited for, and whatever comes later is a
            // broadcast on the next read.
            return None;
        }
        match self.rx.recv_timeout(self.timeout) {
            Ok(burst) => Some(burst),
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => None,
        }
    }

    fn broadcasts(&mut self) -> Vec<Value> {
        let mut pending = std::mem::take(&mut self.pending);
        self.drain(&mut pending);
        pending
    }
}
