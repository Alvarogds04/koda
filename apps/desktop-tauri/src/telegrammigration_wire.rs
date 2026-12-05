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
//! - [`ConnEngine`] is the [`Engine`] port over an injected send and a channel of bursts. R29 gives it a REQUEST ID: an
//!   ask whose line carries a `reqId` is answered only by a frame echoing that exact id, so another client's
//!   `telegram_status{connected}` and a late reply of an earlier ask are broadcasts, never answers. An engine older than
//!   0.2.3 does not echo ids, and this adapter discovers that with the first presence ask (the PROBE) instead of guessing:
//!   it then keeps the shape correlation below, byte for byte, for the rest of the connection.
//!
//! ## R29 `reqId` contract (verbatim from the engine team, engine >= 0.2.3, abito-core `07fef13`)
//!
//! FIELD: optional top-level `reqId`, string of 1-64 UTF-16 code units, each 0x20-0x7E (checked by a char-code loop, no
//! regex; LF/CR/NUL/TAB rejected, never trimmed; SPACES ALLOWED).
//! ACCEPTED ON these request verbs only: secret_put, secret_status, secret_delete, telegram_status, telegram_login_start,
//! telegram_login_code, telegram_login_password, telegram_logout, telegram_session_restore. Any OTHER verb (status,
//! send/steer with `requestId`, upload, agents_*, hooks_*, connectors_*, minikoda_*, settings_*…) treats it as an unknown
//! field: dropped, normal reply WITHOUT label, no error.
//! ECHO: the success reply of secret_status, telegram_status and telegram_session, and EVERY error of that request
//! (unavailable, rate_limited of the 30/min secrets limit, paused in login_*, failed, store_not_private, bad_request for
//! ANOTHER invalid field when the reqId is valid, and all closed telegram codes: telegram_not_awaiting_code,
//! telegram_code_invalid, telegram_flood_wait, telegram_login_other_connection…). LATE replies (login/restore finishing
//! after the request) carry the reqId captured at request time. Only to the asker.
//! NEVER LABELLED: every broadcast (telegram_status on a state change, agents, hooks incl. hooks.result [R32, engine
//! 0.2.4], notices), other clients, phones. NOTE: the later result of telegram_login_start (code request) arrives as an
//! UNLABELLED broadcast; its direct reply is telegram_status{state:awaiting_code}.
//! rate_limited of the 240 frames/min per-client limit: UNLABELLED, the frame is NOT dispatched, nothing is stored, and
//! THE CONNECTION IS CLOSED afterwards (not in PROTOCOL.md): treat it as «not served: reconnect and retry later». Exact
//! keys: code, seq, type.
//! MISSING reqId: byte-identical to before R29. MALFORMED (empty, 65+, non-ASCII, control, number, null, object): the
//! WHOLE frame is rejected with bad_request WITHOUT echo, nothing executed, no label.
//! EXAMPLES: -> {"type":"secret_status","scope":"telegram","name":"session","reqId":"s-1"}  <-
//! {"type":"secret_status","scope":"telegram","name":"session","present":true,"reqId":"s-1","seq":7}  <-
//! {"type":"error","code":"unavailable","reqId":"s-1","seq":8} | invalid reqId <- {"type":"error","code":"bad_request","seq":9}
//! | <- {"type":"telegram_status","state":"connected","stored":{"fp":"d…"},"reqId":"restore-1","seq":10}.
//! VERSION: NO capability flag, protocol island-agent/1 unchanged, `ready` does not change. Needs engine >= 0.2.3, or
//! PROBE: send a reqId on a read-only secret_status/telegram_status: an old engine drops it and answers unlabelled, never an
//! error.
//!
//! ## What R29 changed here
//!
//! - [`ConnEngine::req_id`] mints the id (`koda-<per-process hex8>-<counter>`, ≤64 chars of `0x20`-`0x7E`, never a value of
//!   any kind), the host hands it to the builder, and `agentclient` puts the field on the TWO asks this executor sends and
//!   on no other verb ([`crate::agentclient::REQ_ID_VERBS`]); a line with no id is byte-identical to before R29.
//! - The connection keeps an [`Echo`] state. The FIRST presence ask is the probe: its reply echoing our id means
//!   `Confirmed` (from there an answer is an exact id and nothing else); the same reply UNLABELLED means an engine older
//!   than 0.2.3 (`Absent`: shape correlation, today's behaviour, byte for byte). While `Unknown`, an ask that carries an id
//!   is matched STRICTLY — a restore is never accepted by the heuristics while the probe is in flight.
//! - Only a POSITIVE presence reply resolves the probe as `Absent` ([`ConnEngine::old_engine_probe_reply`]): a
//!   `secret_status` of the asked scope and name, with a `present` field, unlabelled. An unlabelled `error` of ANY code is
//!   an observation — it neither answers the presence ask nor resolves the probe (R29 follow-up: a foreign `bad_request`
//!   used to resolve it `Absent` on an engine that echoes ids, re-opening the shape heuristic for the whole process). So a
//!   peer whose presence ask is refused with an unlabelled error is «not served»: the ask times out into the retryable
//!   `unavailable`, the connection stays `Unknown` (strict) and the next START repeats the probe on a new connection.
//! - A probe reply labelled with SOMEBODY ELSE'S id is never an answer, and it makes the connection `Confirmed` (strict):
//!   an engine that labels its frames has the contract, so falling back to shape there would reintroduce R3-001 exactly
//!   where ids are known to exist. That is the fail-safe reading of «Absent-with-suspicion».
//! - In `Confirmed` mode the answer burst is partitioned by our id: OUR frames are the answer and every other frame of that
//!   read becomes an observation, so a mixed burst can never hand the host another client's `connected` or another
//!   request's `telegram_session` (a credential: dropped and counted, never returned).
//! - An UNLABELLED `error{code:rate_limited}` (the 240 frames/min limit, whose frame is not even dispatched and whose
//!   connection closes afterwards) is never an answer in `Confirmed` mode: the ask is «not served» (a lost answer, the
//!   retryable `unavailable`), never a lost session and never a refused restore. A LABELLED `rate_limited` (the 30/min
//!   secrets limit) IS that ask's refusal, retryable, recorded nowhere.
//!
//! **Remaining limits, honestly.** The shape correlation still governs `Absent` connections (nothing else is possible
//! there) and every ask outside this adapter: the legacy start-up restore in `settingshost`
//! (`telegram_restore_if_needed`), the settings lane's own frames and the hooks lane (labelled only from R32/engine 0.2.4)
//! are unchanged and add no id. Nothing here was verified against a real engine: the fixtures are JSON. And the probe makes
//! the FIRST presence ask of each connection also the version detector — a connection that never asks presence never
//! learns the answer, and then every ask it sends is matched strictly, which fails safe (a lost answer, never a wrong one).
//! RESIDUAL KNOWN LIMIT (documented, not fixed): an unlabelled POSITIVE `secret_status` for `telegram`/`session` built by
//! ANOTHER request and arriving before our labelled reply is indistinguishable from an old engine's answer, and it does
//! resolve the probe `Absent`; nothing in production builds one today (`status_line` is only called by the migration).
//!
//! U2 (not this unit) is what calls these: it maps the view, runs the executor once and publishes the notice.

use crate::agentclient::req_id_ok;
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
/// can never be correlated with an answer, so it is `None` and nothing leaves. The `reqId` the line CARRIES is returned
/// with it (R29): it is the one thing an answer is matched against. A line carrying an off-contract id is never sent at
/// all — the engine would reject the whole frame — so `None` here is the same fail-closed refusal as an unknown verb.
fn expected_answer(line: &str) -> Option<(Expected, Option<String>)> {
    let request = serde_json::from_str::<Value>(line).ok()?;
    let req_id = match request.get("reqId") {
        None => None,
        Some(value) => {
            let id = value.as_str()?;
            if !req_id_ok(id) {
                return None;
            }
            Some(id.to_owned())
        }
    };
    let expected = match request.get("type")?.as_str()? {
        // The secret the line names IS the correlation: `agentclient` builds `<scope, name>` into it.
        "secret_status" => Expected::Presence {
            scope: request.get("scope")?.as_str()?.to_owned(),
            name: request.get("name")?.as_str()?.to_owned(),
        },
        "telegram_session_restore" => Expected::Restore,
        _ => return None,
    };
    Some((expected, req_id))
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
    /// R29: how this connection's engine answered the probe. Per connection and fail-safe; see [`Echo`].
    echo: Echo,
}

/// R29: whether the engine of THIS connection echoes a `reqId` — the engine has no capability flag and `ready` does not
/// change, so it has to be discovered. Three states, and only one of them relaxes anything:
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Echo {
    /// Nothing has said yet: the next presence ask is the PROBE (it carries an id, and only an exact echo — or, for an
    /// engine older than 0.2.3, the same unlabelled reply it always sent — answers it). Every other ask in this state is
    /// matched STRICTLY: unknown never falls back to the shape heuristics.
    #[default]
    Unknown,
    /// The probe's reply echoed OUR id: the engine has R29, and from here an ask is answered by an exact id and by
    /// nothing else.
    Confirmed,
    /// The probe's reply came UNLABELLED, so the engine is older than 0.2.3: from here the asks are byte-identical to
    /// before R29 and the replies are correlated by shape, exactly as they always were.
    Absent,
}

/// The most queued bursts read in a row before the deadline bounds the ask again.
const MAX_POLLS: usize = 64;
/// The most broadcast frames kept between reads; beyond it the OLDEST are dropped, the newest kept.
const BROADCAST_CAP: usize = 256;

/// The per-process half of every `reqId`: `koda-<hex8>` from the pid and the wall clock, so two processes never mint the
/// same one. It is fixed for the life of the process and READ-ONLY after that: nothing dynamic (a secret, a phone, a
/// session) is ever in it, and [`agentclient::req_id_ok`](crate::agentclient::req_id_ok) holds by construction.
fn req_prefix() -> &'static str {
    static PREFIX: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PREFIX.get_or_init(|| {
        use sha2::{Digest, Sha256};
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or(0);
        let digest = Sha256::digest(format!("koda.reqid/v1\0{}\0{nanos}", std::process::id()).as_bytes());
        format!("koda-{}", digest[..4].iter().map(|byte| format!("{byte:02x}")).collect::<String>())
    })
}

/// The process-wide counter of [`ConnEngine::req_id`]. One counter for every connection of this process, so an id is
/// unique process-wide: a late reply of ANOTHER connection can never match an open ask either.
fn next_req_number() -> u64 {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}

impl<'a> ConnEngine<'a> {
    pub fn new(send: Box<dyn FnMut(&str) -> bool + 'a>, rx: Receiver<Vec<Value>>, timeout: Duration) -> ConnEngine<'a> {
        ConnEngine { send, rx, timeout, pending: Vec::new(), dropped_sessions: 0, echo: Echo::Unknown }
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
    /// The answer burst as the caller may see it. In ABSENT mode (no line of this connection carried an id, or the probe
    /// proved the engine does not echo one) it is what it has always been: a presence question never carries a credential
    /// back (R1-001) and a restore question returns its `telegram_session` — there it IS the answer. In R29 mode the burst
    /// is partitioned by the ids it resolves: OURS is the answer and every other frame becomes an observation, so a mixed
    /// read can never hand the host somebody else's `connected` — nor somebody else's credential, which
    /// [`ConnEngine::keep`] drops.
    fn answer(&mut self, expected: &Expected, req_id: Option<&str>, burst: Vec<Value>) -> Vec<Value> {
        let strict = self.echo == Echo::Confirmed && req_id.is_some();
        let Some(req_id) = req_id.filter(|_| strict) else {
            if !matches!(expected, Expected::Presence { .. }) {
                return burst;
            }
            let before = burst.len();
            let kept: Vec<Value> = burst.into_iter().filter(is_broadcast).collect();
            self.dropped_sessions += before - kept.len();
            return kept;
        };
        let (ours, rest): (Vec<Value>, Vec<Value>) = burst
            .into_iter()
            .partition(|frame| frame.get("reqId").and_then(Value::as_str) == Some(req_id));
        self.keep(rest); // observations: a credential of another request never leaves as one
        if !matches!(expected, Expected::Presence { .. }) {
            return ours;
        }
        let before = ours.len();
        let kept: Vec<Value> = ours.into_iter().filter(is_broadcast).collect();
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

impl<'a> ConnEngine<'a> {
    /// Whether `frame` answers the ask whose line carried `req_id`.
    ///
    /// - `None` (the line carried no id): today's shape correlation, byte for byte — an engine that does not echo ids has
    ///   no other way, and every test of that mode must keep passing unchanged.
    /// - `Some(id)`: ONLY a frame echoing that exact id answers. An unlabelled frame is a broadcast (another client's
    ///   `telegram_status{connected}`, a late `telegram_session`, another secret's `secret_status`) and never answers; a
    ///   frame labelled with ANOTHER id is a late reply of an earlier ask and never answers either.
    ///
    /// The ONE relaxation is the probe: while [`Echo`] is `Unknown`, the first presence ask is also the version detector,
    /// and an engine older than 0.2.3 drops the field and answers exactly as it did before R29 — so its POSITIVE presence
    /// reply, and only that one, is accepted unlabelled (and turns the connection `Absent`). An unlabelled `error` is never
    /// accepted there (R29 follow-up: it is not a presence reply, and taking it resolved the probe `Absent` on an engine that
    /// echoes ids).
    fn answers(&self, expected: &Expected, req_id: Option<&str>, frame: &Value) -> bool {
        let Some(req_id) = req_id else {
            return expected.accepts(frame);
        };
        if frame.get("reqId").and_then(Value::as_str) == Some(req_id) {
            return true;
        }
        self.echo == Echo::Unknown && Self::old_engine_probe_reply(expected, frame)
    }

    /// The ONE frame an UNRESOLVED probe may take as the answer of an engine older than 0.2.3 (R29 follow-up): the
    /// POSITIVE presence reply of the secret that was asked — `secret_status`, that scope and name, with a `present` field
    /// — and UNLABELLED.
    ///
    /// An `error` of ANY code is never it. A foreign `bad_request` of another request (or the peer without the secret lane)
    /// would otherwise answer the probe in an earlier read than our labelled reply and resolve the connection `Absent` on an
    /// engine that DOES echo ids, re-opening the shape heuristic (a foreign `telegram_status{connected}` could then answer a
    /// restore). An unlabelled error is an observation: it neither answers the ask nor resolves the probe.
    fn old_engine_probe_reply(expected: &Expected, frame: &Value) -> bool {
        let Expected::Presence { scope, name } = expected else { return false };
        if frame.as_object().is_some_and(|object| object.contains_key("reqId")) {
            return false;
        }
        matches!(frame.get("type").and_then(Value::as_str), Some("secret_status"))
            && frame.get("scope").and_then(Value::as_str) == Some(scope.as_str())
            && frame.get("name").and_then(Value::as_str) == Some(name.as_str())
            && frame.get("present").and_then(Value::as_bool).is_some()
    }

    /// The index of the frame of this burst that answers the ask, in arrival order — resolving the probe on the way.
    fn answering(&mut self, expected: &Expected, req_id: Option<&str>, burst: &[Value]) -> Option<usize> {
        // R29's fail-safe reading of a probe reply labelled with SOMEBODY ELSE'S id: the engine labels its replies, so
        // this connection turns STRICT (it never falls back to the heuristics here) and that frame is not an answer.
        if self.echo == Echo::Unknown && burst.iter().any(|frame| frame.as_object().is_some_and(|object| object.contains_key("reqId"))) {
            self.echo = Echo::Confirmed;
        }
        let index = burst.iter().position(|frame| self.answers(expected, req_id, frame))?;
        // R29's probe: the first presence ask of a connection is also the version detector. Its POSITIVE presence reply
        // arriving UNLABELLED is an engine older than 0.2.3 (`Absent`); a reply that echoed our id already turned it
        // `Confirmed` above, and an unlabelled error never gets here (it is not accepted). No other ask and no other state
        // resolves the probe.
        if self.echo == Echo::Unknown
            && req_id.is_some()
            && Self::old_engine_probe_reply(expected, &burst[index])
        {
            self.echo = Echo::Absent;
        }
        Some(index)
    }
}

impl Engine for ConnEngine<'_> {
    fn ask(&mut self, line: &str) -> Option<Vec<Value>> {
        let (expected, req_id) = expected_answer(line)?; // fail closed: no recognisable answer, no write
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
                    if self.answering(&expected, req_id.as_deref(), &burst).is_some() {
                        return Some(self.answer(&expected, req_id.as_deref(), burst));
                    }
                    self.keep(burst); // no expected frame: entirely a broadcast
                    continue;
                }
            }
            let remaining = deadline.checked_duration_since(std::time::Instant::now())?;
            polls = 0;
            match self.rx.recv_timeout(remaining) {
                Ok(burst) if self.answering(&expected, req_id.as_deref(), &burst).is_some() => {
                    return Some(self.answer(&expected, req_id.as_deref(), burst))
                }
                Ok(burst) => self.keep(burst), // no expected frame: entirely a broadcast
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return None,
            }
        }
    }

    fn broadcasts(&mut self) -> Vec<Value> {
        self.drain_into_pending(usize::MAX);
        std::mem::take(&mut self.pending)
    }

    /// R29: a FRESH `reqId` for the next ask — generated HERE, in one place. The id is `koda-<per-process hex8>-<counter>`,
    /// at most 64 characters of `0x20`-`0x7E`, and it carries no value of any kind: no secret, no phone, no session.
    /// `None` once this connection proved the engine does not echo one (an engine older than 0.2.3): there the asks go out
    /// byte-identical to before R29 and the replies are correlated by shape, exactly as they always were.
    fn req_id(&mut self) -> Option<String> {
        if self.echo == Echo::Absent {
            return None;
        }
        Some(format!("{}-{}", req_prefix(), next_req_number()))
    }
}
