//! K3-09 M5e — the engine's NON-blocking agent notices (`notice` / `notice_cleared`, AC-07d) in the island.
//!
//! Koda reads them over the connection it ALREADY has to the engine (the island chat connection, `agentconn::ChatConn`),
//! never over a new socket and never from the legacy `endpoint.json`/QP-1 handoff, which keeps working exactly as it did.
//!
//! The contract is Abito-core's (`engine/docs/PROTOCOL.md`, «Agent notices», AC-07d) and this module is only the CLIENT
//! half of it:
//! - **negotiated**: the lane exists only when the client asked (`hello.caps: ["notices"]`) AND the engine answered
//!   `ready.features.notices: true`. Without both, not one field of the island changes — an engine that never heard of
//!   the frames behaves byte for byte like the one we had before this unit.
//! - **upsert by id**: `id` is the engine's own sha256 and it is the key. The same id again is a REPLACEMENT, in place;
//!   the island's legacy 60 s duplicate filter (`protocol::NoticeStore`) is NOT applied to these frames.
//! - **no freshness rule**: these frames are not checked against the 15 s window of the legacy wire. A replayed notice
//!   carries its original `at` and is shown anyway.
//! - **`project_name` is optional display text**: when it does not satisfy the contract's grammar it is OMITTED and the
//!   notice is kept — never a reason to lose the notice.
//! - **the replay is the state**: right after `ready` the engine replays the open notices, oldest first, at most 64. On a
//!   new connection everything the previous connection delivered is dropped first, so nothing survives a reconnect as a
//!   ghost. The contract defines NO overflow frame («the notice stream has its own bounded queue per client (latest frame
//!   per id, at most 64, the oldest dropped) … a `notice_cleared` the stream had to drop is covered by that expiry»), so
//!   the resync is `connected()` on every reconnect and an overflow is covered by the attention minute, exactly as the
//!   doc says — nothing here waits for a signal the engine never sends.
//! - **what ends a notice**: `notice_cleared` (by id, exactly), a replacement (same id), and — for an `attention` only —
//!   OUR OWN minute, counted from the first sight of that id and never restarted by a re-send. A `settled` ends by the
//!   engine alone. A PRODUCER's connection closing retires nothing (`PROTOCOL.md`: some producers open one connection per
//!   notice and close it right after writing), which is why this module has no disconnect event at all.
//! - **the connection's epoch guards the lane**: every [`Event`] carries the generation of the connection that produced
//!   it — the SAME monotone number the chat fold already guards stale readers with (`agentconn`'s `reader_may_finalize`),
//!   never a second counter — and [`fold`] IGNORES anything older than the newest `Ready`/`Connected` it has seen. Without
//!   that guard a reader of a PREVIOUS connection that had already read its chunk when `connect()` reset the lane for the
//!   new connection could fold its `notice` frames AFTER that reset, resurrecting a notice the new replay did not bring
//!   back (and a ghost `settled` has no local expiry, so it stayed). Events of the CURRENT connection behave exactly as
//!   they always did.
//!
//! ## Accepted trade-offs (documented, no behaviour change)
//! - **a dismissed notice comes back on a reconnect**: the × drops the row in the island only, and the engine tracks no
//!   «seen» state (human review of AC-07d, L28), so the next replay re-adds every notice that is still open — the one
//!   the human just dismissed included. Same for the band's argument-free dismissal.
//! - **a `settled` never expires on our clock**: our own minute belongs to an `attention` only, so a `settled` ends by
//!   `notice_cleared`, by a replacement of its id, by the human's dismissal, or by our next reconnect (where the replay
//!   is the state). A `notice_cleared` the engine dropped therefore leaves that row standing until one of those happens.
//!   The contract names no client expiry for a `settled` and none is invented here.
//!
//! Pure: no socket, no thread, no clock of its own — `now` is always injected, so every rule above is tested with a fixed
//! clock in `enginenotices_tests.rs`. The connection half (caps in the hello, `ready`, the resync, the frames) is
//! `agentconn::ChatConn` and it is covered socket-to-socket in `tests/engine_notices_lane.rs`.
use serde_json::{json, Value};
use std::sync::Arc;

/// `PROTOCOL.md`: «the CURRENT open notices, at most 64, oldest first (most recent last)».
pub const REPLAY_CAP: usize = 64;
/// The client's own minute for an `attention` (`PROTOCOL.md`: «the client's own expiry (Koda: one minute)»).
pub const ATTENTION_EXPIRY_MS: u64 = 60_000;
/// The capability Koda asks for in the handshake (`hello.caps`).
pub const CAP: &str = "notices";
/// `PROTOCOL.md`: `agent` is the producer kind and the engine writes `agent` when it is unknown.
pub const UNKNOWN_AGENT: &str = "agent";

/// `PROTOCOL.md` notice bounds: `title` 1..64 code points, `agent` up to 32, `project_name` up to 64, `session` a token.
const MAX_TITLE: usize = 64;
const MAX_AGENT: usize = 32;
const MAX_PROJECT: usize = 64;
const MAX_SESSION: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Settled,
    Attention,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Settled => crate::protocol::KIND_SETTLED,
            Kind::Attention => crate::protocol::KIND_ATTENTION,
        }
    }
}

/// One open engine notice, held exactly as the island needs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    /// The engine's own id (64 lowercase hex): the KEY, never regenerated here.
    pub id: String,
    pub kind: Kind,
    /// The producer kind (`claude-code`, `codex`, …), already normalised by the engine.
    pub agent: String,
    /// The producer's validated line (an `attention`) or the engine's placeholder (a `settled`, ignored on display).
    pub title: String,
    /// The producer's session token: display only, and the key the engine uses for its own `settled` retirement.
    pub session: String,
    /// Display-only folder name, `None` when the frame's value does not satisfy the contract.
    pub project_name: Option<String>,
    /// The engine's own timestamp (ms), carried through untouched — these frames are never checked for freshness.
    pub at: i64,
    /// When THIS island first saw the id (our clock, ms): the `attention` minute starts here and never restarts.
    pub first_seen: u64,
}

/// Everything the connection half tells the lane.
///
/// There is deliberately NO «disconnected» event (see the module docs): a producer's connection closing retires nothing,
/// and our own lost connection leaves what we hold alone — only a NEW connection (`Connected`) rebuilds it from the
/// replay.
#[derive(Debug, Clone, Copy)]
pub enum Event<'a> {
    /// The handshake `ready` frame of connection `epoch`: `features.notices` is the ONLY thing that turns the lane on.
    Ready(&'a Value, u64),
    /// A new connection of ours (`epoch`): the engine replays from here, so the state becomes that replay.
    Connected(u64),
    /// One `notice` / `notice_cleared` frame of connection `epoch`.
    Frame(&'a Value, u64),
}

impl Event<'_> {
    /// The generation of the connection that produced this event: the `ChatConn`'s own monotone epoch (the number the
    /// chat fold already refuses a superseded reader with), never a second counter.
    pub fn epoch(&self) -> u64 {
        match self {
            Event::Ready(_, epoch) | Event::Connected(epoch) | Event::Frame(_, epoch) => *epoch,
        }
    }
}

/// What the connection half calls on every [`Event`]. A no-op by default, so a connection created without the lane
/// behaves exactly as before.
pub type Hook = Arc<dyn Fn(Event<'_>) + Send + Sync>;

/// The lane: whether it was negotiated, and what the island shows.
#[derive(Debug, Default)]
pub struct EngineNotices {
    negotiated: bool,
    /// The newest connection this lane belongs to: the epoch of the last `Ready`/`Connected` it accepted (`0` before
    /// the first one; the connection half numbers its connections from `1`). Only [`fold`] moves it.
    epoch: u64,
    /// Oldest first — the engine's own replay order.
    held: Vec<Held>,
}

impl EngineNotices {
    pub fn new() -> Self {
        EngineNotices::default()
    }

    pub fn negotiated(&self) -> bool {
        self.negotiated
    }

    /// The connection generation the lane belongs to now (`0` until the first `Ready`/`Connected`).
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    /// Admits an event only when its connection is not OLDER than the one the lane belongs to: a superseded reader can
    /// still hand over a chunk it had already read, and nothing of its connection may be folded after a newer
    /// `Ready`/`Connected` reset the lane. The epoch never moves back. Answers `false` for everything that is refused.
    fn admit(&mut self, epoch: u64) -> bool {
        if epoch < self.epoch {
            return false;
        }
        self.epoch = epoch;
        true
    }

    /// `ready.features.notices`: `true` ONLY when the engine says so. An engine that omits the key, or sends a
    /// non-boolean, is an engine without the feature — the island then shows nothing of this lane, and its frames are
    /// ignored ([`EngineNotices::apply`]).
    pub fn negotiate(&mut self, ready: &Value) -> bool {
        let on = ready.get("type").and_then(Value::as_str) == Some("ready")
            && ready.get("features").and_then(|f| f.get("notices")).and_then(Value::as_bool) == Some(true);
        if on == self.negotiated {
            return false;
        }
        self.negotiated = on;
        if !on {
            // The feature went away: nothing this engine sent can be replayed by it any more, so the island never
            // keeps a notice whose source is gone.
            self.held.clear();
        }
        true
    }

    /// A new connection of ours. `PROTOCOL.md`: the engine replays the current open notices right after `ready`, so the
    /// state IS that replay — dropping here is what keeps a reconnect from leaving ghosts behind. Answers whether
    /// anything was dropped (the island repaints).
    pub fn connected(&mut self) -> bool {
        let had = !self.held.is_empty();
        self.held.clear();
        had
    }

    /// One frame. Returns whether what the island shows changed. A frame is honoured only when the lane was negotiated.
    pub fn apply(&mut self, frame: &Value, now: u64) -> bool {
        if !self.negotiated {
            return false;
        }
        match frame.get("type").and_then(Value::as_str) {
            Some("notice") => self.upsert(frame, now),
            // Followed exactly, by id: an id that is not held changes nothing (never a guess, never a partial match).
            Some("notice_cleared") => match frame.get("id").and_then(Value::as_str).filter(|id| hex64(id)) {
                Some(id) => {
                    let before = self.held.len();
                    self.held.retain(|held| held.id != id);
                    self.held.len() != before
                }
                None => false,
            },
            _ => false,
        }
    }

    /// The upsert. `id` is the key: the same id REPLACES in place (position and first sight kept), so a repeated
    /// `notice` can never become a second row and the island's own duplicate filter is not involved.
    fn upsert(&mut self, frame: &Value, now: u64) -> bool {
        let Some(id) = frame.get("id").and_then(Value::as_str).filter(|id| hex64(id)) else {
            return false;
        };
        let kind = match frame.get("kind").and_then(Value::as_str) {
            Some(crate::protocol::KIND_SETTLED) => Kind::Settled,
            Some(crate::protocol::KIND_ATTENTION) => Kind::Attention,
            _ => return false, // a malformed notice is never forwarded
        };
        let Some(title) = frame.get("title").and_then(Value::as_str).filter(|t| crate::protocol::notice_text_ok(t, MAX_TITLE)) else {
            return false;
        };
        let Some(session) = frame.get("session").and_then(Value::as_str).filter(|s| session_ok(s)) else {
            return false;
        };
        let Some(at) = frame.get("at").and_then(Value::as_i64).filter(|at| *at >= 0) else {
            return false;
        };
        let agent = frame
            .get("agent")
            .and_then(Value::as_str)
            .filter(|agent| agent_ok(agent))
            .unwrap_or(UNKNOWN_AGENT);
        // Optional display text: an invalid value is OMITTED, never a reason to reject the whole notice.
        let project_name = frame
            .get("project_name")
            .and_then(Value::as_str)
            .filter(|name| project_name_ok(name))
            .map(str::to_owned);
        let fresh = Held {
            id: id.to_owned(),
            kind,
            agent: agent.to_owned(),
            title: title.to_owned(),
            session: session.to_owned(),
            project_name,
            at,
            first_seen: now,
        };
        match self.held.iter_mut().find(|held| held.id == id) {
            Some(slot) => {
                // A replacement keeps the position AND the minute it was first seen: the expiry is per id, not per frame.
                let next = Held { first_seen: slot.first_seen, ..fresh };
                if *slot == next {
                    return false;
                }
                *slot = next;
                true
            }
            None => {
                self.held.push(fresh);
                // `PROTOCOL.md`: when more than 64 are open the oldest is withdrawn, so the newest 64 are the ones kept.
                while self.held.len() > REPLAY_CAP {
                    self.held.remove(0);
                }
                true
            }
        }
    }

    /// The client's own minute, for an `attention` ONLY (`PROTOCOL.md` names no client expiry for a `settled`: it ends
    /// when the engine withdraws it). Counted from the id's first sight; a re-send never restarts it.
    pub fn expire(&mut self, now: u64) -> bool {
        let before = self.held.len();
        self.held.retain(|held| {
            held.kind != Kind::Attention || held.first_seen.saturating_add(ATTENTION_EXPIRY_MS) > now
        });
        self.held.len() != before
    }

    /// The island's own notice rows (`desktop::Snapshot.notices`), oldest first: the same shape the legacy lane feeds,
    /// so no page changes — the island's views already admit `settled` and `attention` and read these keys.
    pub fn view(&mut self, now: u64) -> Vec<Value> {
        self.expire(now);
        self.held.iter().map(Held::view).collect()
    }

    pub fn held(&self) -> &[Held] {
        &self.held
    }

    /// The notice list's × (display only, exactly like the legacy lane's own dismissal): removes ONE id.
    pub fn dismiss(&mut self, id: &str) -> bool {
        let before = self.held.len();
        self.held.retain(|held| held.id != id);
        self.held.len() != before
    }

    /// The band's × with no id: drops the row the island shows FIRST (the engine's oldest, after the minute has been
    /// applied), exactly like the legacy lane's argument-free dismissal drops its own queue head.
    pub fn dismiss_head(&mut self, now: u64) -> bool {
        self.expire(now);
        if self.held.is_empty() {
            return false;
        }
        self.held.remove(0);
        true
    }
}

impl Held {
    fn view(&self) -> Value {
        let title = match self.kind {
            // `PROTOCOL.md`: a settled `title` is the fixed text `Session settled`, and «Koda shows its own generic text
            // and ignores it» — the island's wording follows the producing agent instead, like its legacy lane.
            Kind::Settled => crate::protocol::settled_title(Some(&self.agent)),
            Kind::Attention => self.title.as_str(),
        };
        let (emotion, severity) = match self.kind {
            Kind::Settled => (crate::protocol::NOTICE_EMOTION, crate::protocol::SEVERITY_INFO),
            // An attention points at the terminal: it is never an error and never an answer surface.
            Kind::Attention => (crate::protocol::ATTENTION_EMOTION, crate::protocol::SEVERITY_WARNING),
        };
        let expires_at = match self.kind {
            // Our own minute, from first sight: the row goes away when it runs out.
            Kind::Attention => self.first_seen.saturating_add(ATTENTION_EXPIRY_MS),
            // Legacy parity for the ring/bar the page draws (`at` + one minute). It is a VISUAL window, not a deadline:
            // a settled notice ends only when the engine withdraws it, and it is never pruned by this number.
            Kind::Settled => (self.at.max(0) as u64).saturating_add(ATTENTION_EXPIRY_MS),
        };
        let mut row = json!({
            "id": self.id,
            "sessionId": self.session,
            "at": self.at,
            "expiresAt": expires_at,
            "title": title,
            "emotion": emotion,
            "severity": severity,
            "kind": self.kind.as_str(),
            "agent": self.agent,
        });
        if self.kind == Kind::Settled {
            row["detail"] = json!(crate::protocol::NOTICE_DETAIL);
        }
        if let Some(name) = &self.project_name {
            row["projectName"] = json!(name);
        }
        row
    }
}

/// The engine's id grammar: `id` (64 lowercase hex, derived by the engine from project + session + the producer's
/// notice id). Koda never builds one of its own and never accepts anything else as a key.
fn hex64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// `PROTOCOL.md`: `agent` is the producer kind, `[a-z0-9-]` up to 32.
fn agent_ok(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_AGENT
        && value.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// The producer's session token: a label, never a path, and never a control character.
fn session_ok(value: &str) -> bool {
    !value.is_empty() && value.chars().count() <= MAX_SESSION && !value.chars().any(char::is_control)
}

/// `PROTOCOL.md` «`project_name?`»: display only, printable, no leading or trailing space, no control or format
/// character, no slash (never a path), at most 64 code points. The doc says «printable», not ASCII: an accented folder
/// name is a real folder name, and it is only ever written with `textContent`.
fn project_name_ok(value: &str) -> bool {
    let count = value.chars().count();
    if count == 0 || count > MAX_PROJECT || value.starts_with(' ') || value.ends_with(' ') {
        return false;
    }
    value.chars().all(|c| !c.is_control() && !crate::protocol::format_char(c) && c != '/' && c != '\\')
}

/// The host's one-shot fold: the SAME sequence the chat connection produces, applied to a store with the injected clock.
/// Answers whether what the island shows changed.
pub fn fold(store: &mut EngineNotices, event: Event<'_>, now: u64) -> bool {
    // The lane belongs to ONE connection at a time: an event of a superseded one is dropped here, before it can turn
    // the feature on, clear the state or resurrect a notice the newer replay did not bring back.
    if !store.admit(event.epoch()) {
        return false;
    }
    match event {
        Event::Ready(frame, _) => store.negotiate(frame),
        Event::Connected(_) => store.connected(),
        Event::Frame(frame, _) => store.apply(frame, now),
    }
}

/// The island's ONE notice list (`desktop::Snapshot.notices`): the legacy lane's rows EXACTLY as they are — its own
/// order, its own dedupe, its own expiry — and then the engine's own notices, oldest first.
///
/// The two lanes coexist on purpose (this unit never removes the `endpoint.json`/QP-1 lane) and they share NO id space:
/// the engine derives its `id` from project + session + producer id, the legacy lane carries the producer's own, so the
/// island cannot recognise «the same event» by id across them. The ONE field both rows carry unchanged from the producer
/// is its session token — `protocol::Notice.session_id` (serialized `sessionId`) on the legacy side and `Held.session`
/// (`sessionId` once projected) on the engine's, and in both cases it is the producer's own `sessionId`, normalised by
/// the same `sessionToken` rule the hooks apply (`PROTOCOL.md` «`session` (the producer's session token)»).
///
/// M5f (L49-1): so an agent event that reaches BOTH lanes is published ONCE. While the engine holds an OPEN notice of a
/// session, the legacy rows of that same session are left out of the published list. Nothing else changes:
/// - it is a projection over the list, never a mutation: the legacy store keeps its row, so the moment the engine stops
///   holding that session (withdrawn, replaced, dismissed, or our connection rebuilt from the replay) the legacy row is
///   back without anything having to be restored;
/// - a row with no comparable session is KEPT (nothing is guessed), and a legacy `transport` notice is the island's own
///   failure state, not an agent event: it is never suppressed;
/// - ordering is untouched (surviving legacy rows first, in their own order, then the engine's rows oldest first).
pub fn merge(legacy: Vec<Value>, engine: Vec<Value>) -> Vec<Value> {
    let open_sessions: Vec<&str> = engine
        .iter()
        .filter_map(|row| row.get("sessionId").and_then(Value::as_str))
        .filter(|session| !session.is_empty())
        .collect();
    let mut all: Vec<Value> = legacy
        .into_iter()
        .filter(|row| {
            if row.get("kind").and_then(Value::as_str) == Some(crate::protocol::KIND_TRANSPORT) {
                return true;
            }
            match row.get("sessionId").and_then(Value::as_str) {
                Some(session) => !open_sessions.contains(&session),
                None => true,
            }
        })
        .collect();
    all.extend(engine);
    all
}

#[cfg(test)]
#[path = "enginenotices_tests.rs"]
mod tests;
