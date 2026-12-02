//! K3-09 M3 (S2b-2b-U1) — the wire module against fixtures: views made of JSON, a channel, an injected send. No
//! engine, no socket, no keychain, no Telegram account.
use super::*;
use serde_json::json;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::mpsc;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

// ---- the view gates ------------------------------------------------------------------------------------------------

#[test]
fn only_a_connected_view_is_a_reachable_engine() {
    for (view, expected) in [
        (json!({ "connection": "connected" }), Some(EngineState::Reachable)),
        (json!({ "connection": "disconnected" }), None),
        (json!({ "connection": "connecting" }), None),
        (json!({ "connection": 7 }), None),
        (json!({ "connection": null }), None),
        (json!({}), None),
        (json!([]), None),
    ] {
        assert_eq!(engine_state(&view), expected, "{view}");
    }
}

#[test]
fn every_closed_telegram_state_is_read_and_nothing_else_is_guessed() {
    for (view, expected) in [
        (json!({ "telegram": { "state": "disconnected" } }), Some(TelegramState::Disconnected)),
        (json!({ "telegram": { "state": "awaiting_code" } }), Some(TelegramState::AwaitingCode)),
        (json!({ "telegram": { "state": "awaiting_password" } }), Some(TelegramState::AwaitingPassword)),
        (json!({ "telegram": { "state": "connected" } }), Some(TelegramState::Connected)),
        // R1-002: an absent or off-contract state is `None`, never a guessed `Disconnected`.
        (json!({}), None),
        (json!({ "telegram": {} }), None),
        (json!({ "telegram": { "state": "connecting" } }), None),
        (json!({ "telegram": { "state": 7 } }), None),
        (json!({ "telegram": "disconnected" }), None),
        (json!({ "connection": "connected" }), None),
    ] {
        assert_eq!(telegram_state(&view), expected, "{view}");
    }
}

// ---- the notice -----------------------------------------------------------------------------------------------------

#[test]
fn the_notice_is_closed_and_carries_only_a_state_and_a_closed_code() {
    let cases = [
        (Outcome::Nothing, json!({ "state": "none", "code": null })),
        (Outcome::AlreadyRan, json!({ "state": "none", "code": null })),
        (Outcome::CopyOnly, json!({ "state": "copied", "code": null })),
        (Outcome::RetryLater { retries_left: 2, code: Some(Code::RateLimited) }, json!({ "state": "retry", "code": "rate_limited" })),
        (Outcome::RetryLater { retries_left: 0, code: None }, json!({ "state": "retry", "code": null })),
        (Outcome::Surface(Code::Failed), json!({ "state": "failed", "code": "failed" })),
        (Outcome::Surface(Code::Unavailable), json!({ "state": "failed", "code": "unavailable" })),
        (Outcome::Surface(Code::SessionConflict), json!({ "state": "refused", "code": "session_conflict" })),
        (Outcome::Surface(Code::SessionLost), json!({ "state": "refused", "code": "session_lost" })),
        (Outcome::Surface(Code::TelegramSessionInvalid), json!({ "state": "refused", "code": "telegram_session_invalid" })),
        (Outcome::Surface(Code::TelegramAlreadyConnected), json!({ "state": "refused", "code": "telegram_already_connected" })),
        (Outcome::Refused(Code::TelegramSessionInvalid), json!({ "state": "refused", "code": "telegram_session_invalid" })),
    ];
    for (outcome, expected) in cases {
        let notice = notice(&outcome);
        assert_eq!(notice, expected, "{outcome:?}");
        let object = notice.as_object().expect("an object");
        assert_eq!(object.len(), 2, "exactly two keys: {notice}");
        assert!(object.contains_key("state") && object.contains_key("code"), "{notice}");
    }
}

#[test]
fn no_secret_can_ever_reach_a_notice() {
    // The notice is built from an `Outcome`, which carries no credential. The canary stands in for a future field that
    // copies one: the object is small, closed and never carries a value.
    const CANARY: &str = "AQAAAAAcanary0123456789+/base64sessionstring==";
    for outcome in [
        Outcome::Nothing,
        Outcome::CopyOnly,
        Outcome::RetryLater { retries_left: 3, code: Some(Code::TelegramFloodWait) },
        Outcome::Surface(Code::StoreNotPrivate),
        Outcome::Refused(Code::TelegramCredentialsInvalid),
        Outcome::AlreadyRan,
    ] {
        let line = serde_json::to_string(&notice(&outcome)).expect("the notice serialises");
        assert!(!line.contains(CANARY), "{line}");
        assert!(line.len() < 96, "the notice stays tiny: {line}");
        assert!(line.starts_with('{') && line.ends_with('}'), "and it is one small object: {line}");
    }
}

// ---- the Engine adapter ----------------------------------------------------------------------------------------------

#[test]
fn a_burst_that_arrived_before_the_ask_is_a_broadcast_never_an_answer() {
    let (tx, rx) = mpsc::channel();
    tx.send(vec![json!({ "type": "telegram_status", "state": "connected" })]).unwrap();
    let lines = Rc::new(RefCell::new(Vec::new()));
    let sink = lines.clone();
    let send = Box::new(move |line: &str| {
        sink.borrow_mut().push(line.to_owned());
        true
    });
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask("secret_status"), None, "the stale status is not its answer");
    let broadcasts = engine.broadcasts();
    assert_eq!(broadcasts.len(), 1, "it is an observation");
    assert_eq!(broadcasts[0]["state"], json!("connected"));
    assert!(engine.broadcasts().is_empty(), "read once");
    assert_eq!(lines.borrow().as_slice(), ["secret_status"]);
}

#[test]
fn a_multi_frame_burst_is_returned_whole_and_in_order() {
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| {
        reply
            .send(vec![
                json!({ "type": "telegram_status", "state": "connected" }),
                json!({ "type": "error", "code": "rate_limited" }),
            ])
            .is_ok()
    });
    let mut engine = ConnEngine::new(send, rx, ms(50));
    let burst = engine.ask("telegram_session_restore").expect("the burst arrives");
    assert_eq!(burst.len(), 2, "the whole burst, not its first frame");
    assert_eq!(burst[1]["code"], json!("rate_limited"), "and in arrival order");
}

#[test]
fn a_timeout_is_a_lost_answer_not_an_empty_one() {
    let (tx, rx) = mpsc::channel();
    let mut engine = ConnEngine::new(Box::new(|_line: &str| true), rx, ms(20));
    assert_eq!(engine.ask("secret_status"), None);
    drop(tx); // and a closed channel is the same lost answer, never a panic
    assert_eq!(engine.ask("secret_status"), None);
}

#[test]
fn a_failed_send_waits_for_nothing_and_buffers_nothing_as_an_answer() {
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    // The line never leaves, yet a burst shows up anyway: it can never be the answer to a line nobody wrote.
    let send = Box::new(move |_line: &str| {
        let _ = reply.send(vec![json!({ "type": "telegram_status", "state": "connected" })]);
        false
    });
    let mut engine = ConnEngine::new(send, rx, ms(50));
    assert_eq!(engine.ask("telegram_session_restore"), None);
    assert_eq!(engine.broadcasts().len(), 1, "it is a broadcast on the next read");
}

#[test]
fn broadcasts_are_cleared_after_they_are_read() {
    let (tx, rx) = mpsc::channel();
    tx.send(vec![json!({ "type": "telegram_status", "state": "awaiting_code" })]).unwrap();
    tx.send(vec![json!({ "type": "telegram_status", "state": "connected" }), json!({ "type": "telegram_status", "state": "disconnected" })])
        .unwrap();
    let mut engine = ConnEngine::new(Box::new(|_line: &str| false), rx, ms(10));
    assert_eq!(engine.broadcasts().len(), 3, "every frame of every burst");
    assert!(engine.broadcasts().is_empty(), "and the buffer is empty afterwards");
}

#[test]
fn two_asks_keep_their_order_and_a_stale_burst_between_them_is_a_broadcast() {
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let asks = Rc::new(RefCell::new(0));
    let counter = asks.clone();
    let send = Box::new(move |_line: &str| {
        *counter.borrow_mut() += 1;
        if *counter.borrow() == 1 {
            let _ = reply.send(vec![json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false })]);
        }
        true
    });
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask("first").map(|burst| burst.len()), Some(1));
    // A broadcast lands between the two asks: it is never the second answer.
    tx.send(vec![json!({ "type": "telegram_status", "state": "connected" })]).unwrap();
    assert_eq!(engine.ask("second"), None);
    assert_eq!(engine.broadcasts().len(), 1);
    assert_eq!(*asks.borrow(), 2, "both lines left, in order");
}
