//! K3-09 M5e: the engine's NON-blocking agent notices (`notice` / `notice_cleared`, AC-07d) as the island shows them.
//!
//! Every test drives the PURE fold with fake frames and an injected clock (`now`), never a socket and never a thread.
//! The connection half that feeds it (the chat connection: `hello.caps` + `ready.features.notices`) is covered by
//! `tests/engine_notices_lane.rs`.
use super::*;
use serde_json::{json, Value};

/// A 64-lowercase-hex id, the only shape the engine derives (`PROTOCOL.md` «Agent notices»).
fn id(n: u32) -> String {
    format!("{n:064x}")
}

fn notice(id: &str, kind: &str, title: &str, session: &str, at: i64) -> Value {
    json!({"type": "notice", "id": id, "kind": kind, "agent": "claude-code", "title": title,
           "session": session, "at": at})
}

fn cleared(id: &str) -> Value {
    json!({"type": "notice_cleared", "id": id})
}

fn ready(notices: bool) -> Value {
    json!({"type": "ready", "features": {"history": true, "conversations": true, "notices": notices}})
}

/// A store that already negotiated the lane (the happy path; negotiation itself has its own test).
fn negotiated() -> EngineNotices {
    let mut store = EngineNotices::new();
    store.negotiate(&ready(true));
    assert!(store.negotiated());
    store
}

// ---- negotiation: the engine's own answer decides, nothing else ---------------------------

#[test]
fn the_lane_is_on_only_when_the_engine_announces_the_feature() {
    let mut store = EngineNotices::new();
    assert!(!store.negotiated(), "nothing is negotiated before the handshake answer");
    assert!(store.negotiate(&ready(true)), "ready.features.notices:true turns the lane on");
    assert!(store.negotiated());
    assert!(!store.negotiate(&ready(true)), "the same answer again changes nothing");
    assert!(store.negotiate(&ready(false)), "an engine that stops offering it turns the lane off");
    assert!(!store.negotiated());
}

#[test]
fn an_engine_without_the_feature_leaves_the_island_exactly_as_it_was() {
    // The three shapes an engine that never heard of AC-07d can answer: a `features` object without the key, no
    // `features` at all, and a non-boolean value. All of them mean «not negotiated» and none of them is an error.
    for answer in [json!({"type": "ready", "features": {"history": true}}), json!({"type": "ready"}),
                   json!({"type": "ready", "features": {"notices": "yes"}})] {
        let mut store = EngineNotices::new();
        assert!(!store.negotiate(&answer), "{answer}");
        assert!(!store.negotiated(), "{answer}");
        // even if a stray frame arrived, nothing is shown: the island behaves exactly as it did before this unit
        assert!(!store.apply(&notice(&id(1), "attention", "Revisá el plan", "session-1", 1_000), 1_000));
        assert!(store.view(1_000).is_empty());
        assert!(!store.expire(9_999_999));
    }
}

// ---- upsert by id: never the island's own duplicate filter --------------------------------

#[test]
fn a_repeated_notice_replaces_it_and_never_duplicates_it() {
    let mut store = negotiated();
    assert!(store.apply(&notice(&id(1), "attention", "Revisá el plan", "session-1", 5_000), 10_000));
    // the SAME frame again is a replacement that changes nothing the island shows, and never a second row
    assert!(!store.apply(&notice(&id(1), "attention", "Revisá el plan", "session-1", 5_000), 10_500));
    assert_eq!(store.held().len(), 1);
    // the same id with a new title replaces IN PLACE (one row, the newest text, the same position)
    assert!(store.apply(&notice(&id(1), "attention", "Mirá la terminal", "session-1", 6_000), 11_000));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].title, "Mirá la terminal");
    assert_eq!(store.held()[0].at, 6_000);
    // ... and never re-adds a row the human dismissed: the engine decides, we only follow its frames
    assert!(store.dismiss(&id(1)));
    assert!(store.apply(&notice(&id(1), "attention", "Mirá la terminal", "session-1", 6_000), 12_000));
    assert_eq!(store.held().len(), 1, "a re-sent notice is a frame, not a duplicate filter");
}

#[test]
fn the_fifteen_second_freshness_rule_does_not_apply_to_these_frames() {
    let mut store = negotiated();
    // A replayed notice is minutes old (`PROTOCOL.md`: the replay carries the current open notices «each with its `at`»):
    // it is shown anyway, and the 15 s freshness of the legacy wire is never applied here.
    assert!(store.apply(&notice(&id(2), "settled", "Session settled", "session-2", 1_000), 600_000));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.view(600_000).len(), 1);
}

// ---- the replay: order, bound 64 -----------------------------------------------------------

#[test]
fn the_replay_is_processed_in_order_and_held_up_to_sixty_four() {
    let mut store = negotiated();
    store.connected();
    // `PROTOCOL.md`: «the CURRENT open notices, at most 64, oldest first (most recent last)». Seventy arrive in order.
    for n in 0..70u32 {
        store.apply(&notice(&id(n), "settled", "Session settled", &format!("session-{n}"), i64::from(n)), 1_000 + u64::from(n));
    }
    assert_eq!(store.held().len(), REPLAY_CAP);
    // the six oldest are the ones that went, and the order is the engine's own (oldest first)
    assert_eq!(store.held()[0].id, id(6));
    assert_eq!(store.held()[REPLAY_CAP - 1].id, id(69));
    let view = store.view(2_000);
    assert_eq!(view.len(), REPLAY_CAP);
    assert_eq!(view[0]["id"], json!(id(6)));
}

// ---- project_name: display only, omitted when it does not validate -------------------------

#[test]
fn an_invalid_project_name_is_omitted_and_the_notice_still_shows() {
    // `PROTOCOL.md` «project_name?»: printable, no leading or trailing space, no control or format character, no slash,
    // at most 64 code points; «omitted when it is not valid, never a path». An invalid one never costs the notice.
    for bad in [json!("Mi/Proyecto"), json!("Mi\\Proyecto"), json!(7), json!(null),
                json!("x".repeat(65)), json!(" Proyecto"), json!("Proyecto "), json!(""),
                json!({"name": "Proyecto"}), json!("Mal\u{200b}Nombre")] {
        let mut store = negotiated();
        let mut frame = notice(&id(3), "attention", "Revisá el plan", "session-3", 1_000);
        frame["project_name"] = bad.clone();
        assert!(store.apply(&frame, 1_000), "{bad}");
        assert_eq!(store.held().len(), 1, "{bad}");
        assert_eq!(store.held()[0].project_name, None, "{bad}");
        // and the island row carries no project label at all (the row's `projectName` is absent, not empty)
        assert!(store.view(1_000)[0].get("projectName").is_none(), "{bad}");
    }
}

#[test]
fn a_valid_project_name_is_kept_as_display_text() {
    let mut store = negotiated();
    let mut frame = notice(&id(4), "attention", "Revisá el plan", "session-4", 1_000);
    frame["project_name"] = json!("Koda 0.2");
    assert!(store.apply(&frame, 1_000));
    assert_eq!(store.held()[0].project_name.as_deref(), Some("Koda 0.2"));
    assert_eq!(store.view(1_000)[0]["projectName"], json!("Koda 0.2"));
    // the doc's grammar is «printable», not ASCII: an accented folder name is a real folder name
    let mut accented = notice(&id(5), "attention", "Revisá el plan", "session-5", 1_000);
    accented["project_name"] = json!("Ñandú");
    assert!(store.apply(&accented, 1_000));
    assert_eq!(store.held()[1].project_name.as_deref(), Some("Ñandú"));
}

// ---- notice_cleared: followed exactly, by id ----------------------------------------------

#[test]
fn notice_cleared_removes_exactly_that_id() {
    let mut store = negotiated();
    store.apply(&notice(&id(10), "attention", "Uno", "session-1", 1_000), 1_000);
    store.apply(&notice(&id(11), "settled", "Session settled", "session-2", 1_001), 1_001);
    assert!(store.apply(&cleared(&id(10)), 1_100));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(11));
    // an id that is not held changes nothing (never a guess and never a partial match)
    assert!(!store.apply(&cleared(&id(99)), 1_200));
    // a malformed clearing frame is ignored, the stream stays up
    assert!(!store.apply(&json!({"type": "notice_cleared"}), 1_300));
    assert!(!store.apply(&json!({"type": "notice_cleared", "id": "NOT-HEX"}), 1_400));
    assert_eq!(store.held().len(), 1);
}

#[test]
fn a_new_settled_retires_the_previous_one_through_the_cleared_frame() {
    // `PROTOCOL.md`: «A newer `settled` of the same session withdraws the previous one (`notice_cleared`, then the new
    // `notice`)». Koda follows the frames, in that order, and never invents a session-level retirement of its own.
    let mut store = negotiated();
    store.apply(&notice(&id(20), "settled", "Session settled", "session-1", 1_000), 1_000);
    store.apply(&cleared(&id(20)), 2_000);
    assert!(store.apply(&notice(&id(21), "settled", "Session settled", "session-1", 2_000), 2_000));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(21));
}

// ---- what ends a notice, and what never does ----------------------------------------------

#[test]
fn an_attention_ends_a_minute_after_it_was_first_seen() {
    let mut store = negotiated();
    store.apply(&notice(&id(30), "attention", "Revisá el plan", "session-1", 1_000), 50_000);
    assert!(!store.expire(50_000 + ATTENTION_EXPIRY_MS - 1), "the minute is not over yet");
    // an identical re-send never restarts the clock: the timer is per id, from FIRST SIGHT (the doc tracks no «seen»)
    store.apply(&notice(&id(30), "attention", "Revisá el plan", "session-1", 1_000), 90_000);
    // ... and neither does a replacement with a new title
    store.apply(&notice(&id(30), "attention", "Mirá la terminal", "session-1", 1_000), 100_000);
    assert!(store.expire(50_000 + ATTENTION_EXPIRY_MS), "one minute after first sight it ends");
    assert!(store.held().is_empty());
    assert!(store.view(50_000 + ATTENTION_EXPIRY_MS).is_empty());
}

#[test]
fn a_settled_notice_is_ended_by_the_engine_and_never_by_our_minute() {
    // `PROTOCOL.md` names the client's own minute for an ATTENTION only; a settled notice ends by `notice_cleared`
    // (a newer settled of its session, or the engine withdrawing it).
    let mut store = negotiated();
    store.apply(&notice(&id(40), "settled", "Session settled", "session-1", 1_000), 2_000);
    let much_later = 2_000 + 10 * ATTENTION_EXPIRY_MS;
    assert!(!store.expire(much_later));
    assert_eq!(store.view(much_later).len(), 1);
    assert!(store.apply(&cleared(&id(40)), much_later));
    assert!(store.held().is_empty());
}

#[test]
fn a_producer_connection_closing_retires_nothing() {
    // `PROTOCOL.md`: «a producer's connection closing withdraws NOTHING: some producers (the Codex harness) open one
    // connection per notice and close it right after writing.» The lane therefore has NO disconnect event at all: the
    // only thing that rebuilds the state is OUR OWN new connection (`connected`, below), and a repeated handshake
    // answer never clears what is held either.
    let mut store = negotiated();
    store.apply(&notice(&id(50), "settled", "Session settled", "session-1", 1_000), 1_000);
    assert!(!store.negotiate(&ready(true)));
    assert!(!store.apply(&json!({"type": "ready", "features": {"notices": true}}), 2_000));
    assert_eq!(store.held().len(), 1);
}

#[test]
fn a_reconnect_rebuilds_from_the_replay_and_keeps_no_ghosts() {
    let mut store = negotiated();
    store.connected();
    store.apply(&notice(&id(60), "attention", "Uno", "session-1", 1_000), 1_000);
    store.apply(&notice(&id(61), "settled", "Session settled", "session-2", 1_100), 1_100);
    // the connection drops and comes back: the state IS the replay, so what the old connection delivered goes first
    assert!(store.connected(), "the drop is reported so the island repaints");
    assert!(store.held().is_empty());
    // the engine replays what is still open (here: one of the two); the other one never comes back
    store.apply(&notice(&id(60), "attention", "Uno", "session-1", 1_000), 5_000);
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(60));
    // a replay with nothing open leaves nothing behind
    assert!(store.connected());
    assert!(!store.connected(), "a second resync with nothing held changes nothing");
}

// ---- the island itself: dismiss and the projection the page reads --------------------------

#[test]
fn dismissing_a_notice_removes_only_that_one() {
    let mut store = negotiated();
    store.apply(&notice(&id(70), "settled", "Session settled", "session-1", 1_000), 1_000);
    store.apply(&notice(&id(71), "attention", "Dos", "session-2", 1_001), 1_001);
    assert!(store.dismiss(&id(70)));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(71));
    assert!(!store.dismiss(&id(70)), "an id that is already gone is never a second mutation");
    // a stream with nothing held answers no dismissals
    let mut empty = negotiated();
    assert!(!empty.dismiss(&id(70)));
}

#[test]
fn the_view_carries_exactly_what_the_island_views_read() {
    let mut store = negotiated();
    store.apply(&notice(&id(80), "settled", "Session settled", "session-1", 1_000), 3_000);
    store.apply(&notice(&id(81), "attention", "Codex te pregunta", "session-2", 1_500), 3_000);
    let view = store.view(3_000);
    assert_eq!(view.len(), 2);
    let settled = &view[0];
    // a settled notice shows KODA's own sentence for that agent: the engine's title (a fixed placeholder) is ignored
    assert_eq!(settled["id"], json!(id(80)));
    assert_eq!(settled["kind"], json!("settled"));
    assert_eq!(settled["title"], json!("Claude Code terminó"));
    assert_eq!(settled["detail"], json!(crate::protocol::NOTICE_DETAIL));
    assert_eq!(settled["emotion"], json!(crate::protocol::NOTICE_EMOTION));
    assert_eq!(settled["severity"], json!(crate::protocol::SEVERITY_INFO));
    assert_eq!(settled["sessionId"], json!("session-1"));
    assert_eq!(settled["agent"], json!("claude-code"));
    assert_eq!(settled["at"], json!(1_000));
    assert_eq!(settled["expiresAt"], json!(1_000 + ATTENTION_EXPIRY_MS));
    let attention = &view[1];
    // an attention notice shows the PRODUCER's validated line, never invented detail text
    assert_eq!(attention["title"], json!("Codex te pregunta"));
    assert_eq!(attention["kind"], json!("attention"));
    assert_eq!(attention["emotion"], json!(crate::protocol::ATTENTION_EMOTION));
    assert_eq!(attention["severity"], json!(crate::protocol::SEVERITY_WARNING));
    assert!(attention.get("detail").is_none(), "the engine sends no detail for an attention: none is invented");
    assert_eq!(attention["expiresAt"], json!(3_000 + ATTENTION_EXPIRY_MS), "our minute runs from first sight");
    // the settled label follows the producing agent, exactly like the legacy lane's own sentence
    let mut codex = negotiated();
    let mut frame = notice(&id(82), "settled", "Session settled", "session-3", 1_000);
    frame["agent"] = json!("codex");
    codex.apply(&frame, 1_000);
    assert_eq!(codex.view(1_000)[0]["title"], json!("Codex terminó"));
    // an agent Koda has no sentence for keeps the generic one (never the engine's placeholder text)
    let mut other = negotiated();
    let mut frame = notice(&id(83), "settled", "Session settled", "session-4", 1_000);
    frame["agent"] = json!("copilot-cli");
    other.apply(&frame, 1_000);
    assert_eq!(other.view(1_000)[0]["title"], json!(crate::protocol::NOTICE_TITLE));
}

#[test]
fn a_malformed_notice_is_never_forwarded() {
    let mut store = negotiated();
    for bad in [
        // no id / not the engine's 64 lowercase hex / uppercase
        json!({"type": "notice", "kind": "attention", "agent": "pi", "title": "Uno", "session": "s", "at": 1}),
        json!({"type": "notice", "id": "xyz", "kind": "attention", "agent": "pi", "title": "Uno", "session": "s", "at": 1}),
        json!({"type": "notice", "id": id(90).to_uppercase(), "kind": "attention", "agent": "pi", "title": "Uno", "session": "s", "at": 1}),
        // a kind the island does not admit, a blank title, a title over the bound, a control character, a bidi rewrite
        json!({"type": "notice", "id": id(90), "kind": "chat", "agent": "pi", "title": "Uno", "session": "s", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "   ", "session": "s", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "x".repeat(65), "session": "s", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno\ndos", "session": "s", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno\u{202e}dos", "session": "s", "at": 1}),
        // no session, an empty session, no `at`, a negative `at`, a non-integer `at`
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno", "session": "", "at": 1}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno", "session": "s"}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno", "session": "s", "at": -5}),
        json!({"type": "notice", "id": id(90), "kind": "attention", "agent": "pi", "title": "Uno", "session": "s", "at": "1"}),
        // not a notice at all
        json!({"type": "state", "busy": false}),
        json!({"id": id(90)}),
    ] {
        assert!(!store.apply(&bad, 1_000), "{bad}");
    }
    assert!(store.held().is_empty());
}

#[test]
fn an_unknown_agent_keeps_the_frames_own_fallback() {
    // `PROTOCOL.md`: `agent` is the producer kind, `[a-z0-9-]` up to 32, and the engine already writes `agent` when it
    // is unknown. An off-grammar value here is never a reason to lose the notice.
    for agent in [json!("PI"), json!(""), json!("x".repeat(33)), json!(7)] {
        let mut frame = notice(&id(91), "attention", "Uno", "session-1", 1_000);
        frame["agent"] = agent.clone();
        let mut store = negotiated();
        assert!(store.apply(&frame, 1_000), "{agent}");
        assert_eq!(store.held()[0].agent, UNKNOWN_AGENT, "{agent}");
    }
}

// ---- the epoch guard: a superseded connection can never feed the lane ---------------------

#[test]
fn events_of_a_superseded_connection_are_ignored() {
    // M5e2 (verifier FAIL of M5e): a reader of the PREVIOUS chat connection had already read its chunk when
    // `connect()` reset the lane for the new connection, and folded its `notice` frames AFTER that reset — a ghost the
    // new replay never brought back, and a ghost `settled` has no local expiry, so it stayed. The lane belongs to the
    // newest connection only: everything older is dropped at the door.
    let mut store = EngineNotices::new();
    let on = ready(true);
    assert!(fold(&mut store, Event::Ready(&on, 7), 1_000));
    assert!(!fold(&mut store, Event::Connected(7), 1_000), "a first connection has nothing to drop");
    // the new connection (epoch 8): its handshake answer and its resync rebuild the lane from scratch
    assert!(!fold(&mut store, Event::Ready(&on, 8), 2_000), "the same answer again changes nothing");
    assert!(!fold(&mut store, Event::Connected(8), 2_000), "nothing was held, so nothing to drop");
    assert!(fold(&mut store, Event::Frame(&notice(&id(200), "attention", "Uno", "session-1", 1_000), 8), 2_000));
    assert_eq!(store.held().len(), 1);
    // the superseded reader now hands over what it had already read: a `settled` ghost and an `attention` ghost
    assert!(
        !fold(&mut store, Event::Frame(&notice(&id(201), "settled", "Session settled", "session-2", 1_000), 7), 2_100),
        "a settled notice of the previous connection is never folded after the new reset"
    );
    assert!(
        !fold(&mut store, Event::Frame(&notice(&id(202), "attention", "Dos", "session-3", 1_000), 7), 2_200),
        "nor an attention"
    );
    // ... and its own `connected` cannot wipe the state of the connection we are on now either
    assert!(!fold(&mut store, Event::Connected(7), 2_300), "a superseded resync drops nothing");
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(200), "the island still shows the CURRENT connection's replay only");
    // the CURRENT connection keeps behaving exactly as it did (its frames apply, its ids are the key)
    assert!(fold(&mut store, Event::Frame(&notice(&id(203), "settled", "Session settled", "session-4", 2_400), 8), 2_400));
    assert!(fold(&mut store, Event::Frame(&cleared(&id(203)), 8), 2_500));
    assert_eq!(store.epoch(), 8, "the lane never moves back to an older connection");
}

#[test]
fn a_stale_ready_can_never_turn_the_lane_back_on() {
    // The handshake answer of the connection we are NOT on any more is not an answer: an engine that dropped the
    // feature must not be described as offering it again by a late `ready` of the connection it replaced.
    let mut store = EngineNotices::new();
    assert!(fold(&mut store, Event::Ready(&ready(true), 1), 1_000));
    assert!(store.negotiated());
    assert!(fold(&mut store, Event::Ready(&ready(false), 2), 1_000), "the newer connection answers without the feature");
    assert!(!store.negotiated());
    assert!(!fold(&mut store, Event::Ready(&ready(true), 1), 1_100));
    assert!(!store.negotiated(), "a stale `ready` with the feature never turns the lane on again");
    assert_eq!(store.epoch(), 2, "and it never becomes the lane's connection");
    // a stale frame cannot ride that stale answer either
    assert!(!fold(&mut store, Event::Frame(&notice(&id(210), "attention", "Uno", "session-1", 1_000), 1), 1_200));
    assert!(store.held().is_empty());
}

// ---- the hook the connection half drives ---------------------------------------------------

#[test]
fn the_hook_sequence_is_what_the_connection_half_produces() {
    // The chat connection reports, in this order: the handshake `ready` (negotiation), the new connection (resync), and
    // then every notice frame of the replay and of the live stream — each event carrying that connection's epoch.
    let mut store = EngineNotices::new();
    let ready_frame = ready(true);
    assert!(fold(&mut store, Event::Ready(&ready_frame, 1), 1_000));
    assert!(!fold(&mut store, Event::Connected(1), 1_000), "a first connection has nothing to drop");
    let first = notice(&id(100), "settled", "Session settled", "session-1", 1_000);
    assert!(fold(&mut store, Event::Frame(&first, 1), 1_000));
    assert_eq!(store.held().len(), 1);
    // an engine without the feature: its frames never reach the island
    let mut off = EngineNotices::new();
    let plain = json!({"type": "ready"});
    assert!(!fold(&mut off, Event::Ready(&plain, 1), 1_000));
    assert!(!fold(&mut off, Event::Frame(&first, 1), 1_000));
    assert!(off.held().is_empty());
}

#[test]
fn the_head_dismissal_drops_the_notice_the_island_shows_first() {
    // The band's × carries no id: exactly like the legacy lane's argument-free dismissal drops its own queue head, this
    // drops the engine row shown first — and it expires first, so a minute-old attention is never the victim.
    let mut store = negotiated();
    store.apply(&notice(&id(101), "settled", "Session settled", "session-1", 1_000), 1_000);
    store.apply(&notice(&id(102), "attention", "Dos", "session-2", 1_000), 1_000);
    assert!(store.dismiss_head(1_000));
    assert_eq!(store.held().len(), 1);
    assert_eq!(store.held()[0].id, id(102));
    // an attention whose minute is over is not shown any more, so it is not what the human just looked at: the click
    // drops nothing, and the row is already gone by its own expiry (never a dismissal counted as one)
    assert!(!store.dismiss_head(1_000 + ATTENTION_EXPIRY_MS));
    assert!(store.held().is_empty());
    // nothing held: nothing to dismiss, never an error
    assert!(!store.dismiss_head(1_000 + ATTENTION_EXPIRY_MS));
}

#[test]
fn the_island_list_is_the_legacy_lane_then_the_engines_own_rows() {
    // Rule 11 of the unit: the legacy lane keeps working exactly as it did, and the engine's rows are appended in the
    // engine's own order (oldest first). Two lanes, no shared id space — the merge never reorders, rewrites or drops a
    // legacy row on an id basis; the only rule that ever leaves one out is M5f's session rule (below).
    let mut store = negotiated();
    store.apply(&notice(&id(111), "attention", "Uno", "session-1", 1_000), 1_000);
    store.apply(&notice(&id(112), "settled", "Session settled", "session-2", 1_001), 1_001);
    let legacy = vec![json!({"id": "event-1", "kind": "settled", "title": "Pi terminó su turno", "sessionId": "s"})];
    let merged = merge(legacy.clone(), store.view(2_000));
    assert_eq!(merged.len(), 3);
    assert_eq!(merged[0], legacy[0], "the legacy row is untouched and still leads");
    assert_eq!(merged[1]["id"], json!(id(111)));
    assert_eq!(merged[2]["id"], json!(id(112)));
    // a lane with nothing new changes nothing at all
    assert_eq!(merge(legacy.clone(), vec![]), legacy);
}

// ---- M5f: ONE agent event is shown once, never in both lanes ------------------------------

/// A legacy-lane row exactly as `protocol::Notice` serializes it (`camelCase`, `sessionId` always present): the shape
/// `desktop::Snapshot.notices` carries and the page reads.
fn legacy_row(id: &str, session: &str, kind: &str) -> Value {
    json!({"id": id, "sessionId": session, "at": 1_000, "expiresAt": 61_000, "title": "Pi terminó su turno",
           "detail": crate::protocol::NOTICE_DETAIL, "emotion": crate::protocol::NOTICE_EMOTION,
           "severity": crate::protocol::SEVERITY_INFO, "kind": kind})
}

#[test]
fn a_legacy_row_of_a_session_the_engine_already_shows_is_published_once() {
    // L49-1: the same agent event can reach both lanes (the agent's own hooks notify the legacy island and the engine's
    // own hooks notify the engine). The only field the two rows share is the producer's session token (`protocol::Notice`
    // `sessionId` / the engine's `Held.session`, both the producer's `sessionId` unchanged), so that token is the rule:
    // while the engine holds an OPEN notice of that session, the legacy row of the SAME session is not published again.
    let mut store = negotiated();
    store.apply(&notice(&id(120), "settled", "Session settled", "session-1", 1_000), 1_000);
    let legacy = vec![legacy_row("event-1", "session-1", "settled")];
    let merged = merge(legacy.clone(), store.view(2_000));
    assert_eq!(merged.len(), 1, "one agent event, one row: {merged:?}");
    assert_eq!(merged[0]["id"], json!(id(120)), "the ENGINE row is the one kept (it is the lane that survives)");
    // a DIFFERENT session is a different agent event: both lanes keep their rows
    let other = vec![legacy_row("event-2", "session-2", "settled")];
    let merged = merge(other, store.view(2_000));
    assert_eq!(merged.len(), 2, "different sessions are different events: {merged:?}");
    assert_eq!(merged[0]["id"], json!("event-2"));
    assert_eq!(merged[1]["id"], json!(id(120)));
}

#[test]
fn the_suppression_is_published_only_and_never_mutates_the_legacy_lane() {
    // The legacy store itself is untouched: this is a projection over the published list, so once the engine no longer
    // holds that session's notice the legacy row is back on screen without anything having to be restored.
    let mut store = negotiated();
    store.apply(&notice(&id(121), "attention", "Revisá el plan", "session-1", 1_000), 1_000);
    let legacy = vec![legacy_row("event-1", "session-1", "settled")];
    assert_eq!(merge(legacy.clone(), store.view(1_500)).len(), 1, "suppressed while the engine row is open");
    assert_eq!(legacy.len(), 1, "the legacy list this island holds is never mutated by a merge");
    // the engine withdraws the notice: the very next snapshot shows the legacy row again, unchanged
    assert!(store.apply(&cleared(&id(121)), 1_600));
    assert_eq!(merge(legacy.clone(), store.view(1_600)), legacy);
    // ... and the same happens when the lane is empty because our connection was just rebuilt
    store.apply(&notice(&id(122), "settled", "Session settled", "session-1", 1_700), 1_700);
    assert_eq!(merge(legacy.clone(), store.view(1_800)).len(), 1);
    assert!(store.connected());
    assert_eq!(merge(legacy.clone(), store.view(1_800)), legacy);
}

#[test]
fn a_row_without_a_comparable_session_is_always_kept() {
    // Nothing is guessed: a row that carries no session, or one that is not a string, cannot be proven to be the same
    // agent event, so it is published exactly as before (the legacy transport notice has its own synthetic label and a
    // real failure is never hidden).
    let mut store = negotiated();
    store.apply(&notice(&id(130), "settled", "Session settled", "session-1", 1_000), 1_000);
    let anonymous_id = json!({"id": "event-1", "kind": "settled", "title": "Pi terminó su turno"});
    let numeric = json!({"id": "event-2", "sessionId": 7, "kind": "settled", "title": "Pi terminó su turno"});
    let merged = merge(vec![anonymous_id.clone(), numeric.clone()], store.view(2_000));
    assert_eq!(merged.len(), 3, "kept, plus the engine row: {merged:?}");
    assert_eq!(merged[0], anonymous_id);
    assert_eq!(merged[1], numeric);
    assert_eq!(merged[2]["id"], json!(id(130)));
    // a transport failure carries the lane's own synthetic session: an agent session that happens to share it is never a
    // reason to hide a real error
    let mut transport = legacy_row("transport-1", "session-1", crate::protocol::KIND_TRANSPORT);
    transport["severity"] = json!(crate::protocol::SEVERITY_ERROR);
    let merged = merge(vec![transport.clone()], store.view(2_000));
    assert_eq!(merged.len(), 2, "a transport notice is never suppressed: {merged:?}");
    assert_eq!(merged[0]["id"], json!("transport-1"));
}

#[test]
fn the_suppression_keeps_the_order_of_both_lanes() {
    // Ordering of M5e is untouched: the legacy rows that survive lead in their own order, then the engine's rows in the
    // engine's own order (oldest first). Only the matching legacy rows leave.
    let mut store = negotiated();
    store.apply(&notice(&id(140), "attention", "Uno", "session-2", 1_000), 1_000);
    store.apply(&notice(&id(141), "settled", "Session settled", "session-1", 1_001), 1_001);
    let legacy = vec![legacy_row("event-1", "session-1", "settled"), legacy_row("event-2", "session-9", "settled"),
                      legacy_row("event-3", "session-2", "attention")];
    let merged = merge(legacy, store.view(2_000));
    assert_eq!(merged.len(), 3, "{merged:?}");
    assert_eq!(merged[0]["id"], json!("event-2"), "only the non-matching legacy row survives, in its own order");
    assert_eq!(merged[1]["id"], json!(id(140)), "the engine's rows keep the engine's order");
    assert_eq!(merged[2]["id"], json!(id(141)));
}
