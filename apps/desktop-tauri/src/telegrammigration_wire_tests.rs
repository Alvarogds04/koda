//! K3-09 M3 (S2b-2b-U1) — the wire module against fixtures: views made of JSON, a channel, an injected send. No
//! engine, no socket, no keychain, no Telegram account.
use super::*;
use crate::agentclient::{self, SecretId, SecretValue};
use serde_json::json;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::mpsc;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// The two requests the executor ever sends, with the REAL builders.
fn presence() -> String {
    SecretId::telegram_session().status_line()
}

fn restore() -> String {
    agentclient::restore_line(20405128, "8f3c1d9ae2b74c05d61fa8b3c0e7d294", &SecretValue::new("AQAAAAAabcdef0123456789+/base64sessionstring==").unwrap()).expect("a carriable triple")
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
        (json!({ "telegram": { "state": "connected" } }), Some(TelegramState::Connected)),
        // C2 item 9: an interactive login owns the connection — `None`, so nothing runs and nothing is claimed.
        (json!({ "telegram": { "state": "awaiting_code" } }), None),
        (json!({ "telegram": { "state": "awaiting_password" } }), None),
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

/// C2 item 9: a login in flight owns the Telegram connection, so a run must not start (its restore would cancel it).
#[test]
fn a_login_in_flight_is_never_a_state_a_run_starts_from() {
    for state in ["awaiting_code", "awaiting_password"] {
        let view = json!({ "connection": "connected", "telegram": { "state": state } });
        assert_eq!(telegram_state(&view), None, "{state}: a restore here would cancel the person's own login");
    }
    // and the two states nobody is driving still read as themselves
    assert_eq!(telegram_state(&json!({ "telegram": { "state": "disconnected" } })), Some(TelegramState::Disconnected));
    assert_eq!(telegram_state(&json!({ "telegram": { "state": "connected" } })), Some(TelegramState::Connected));
}

// ---- the notice -----------------------------------------------------------------------------------------------------

#[test]
fn the_notice_is_closed_and_carries_only_a_state_and_a_closed_code() {
    let cases = [
        (Outcome::Nothing, json!({ "state": "none", "code": null })),
        (Outcome::AlreadyRan, json!({ "state": "none", "code": null })),
        (Outcome::CopyOnly, json!({ "state": "copied", "code": null })),
        (Outcome::RetryLater { retries_left: 2, code: Some(Code::RateLimited) }, json!({ "state": "retry", "code": "rate_limited" })),
        // nothing left is the host persisting the zero, never a promise: both read as `refused`, never as `retry`
        (Outcome::RetryLater { retries_left: 0, code: None }, json!({ "state": "refused", "code": null })),
        (Outcome::RetryLater { retries_left: 0, code: Some(Code::RetryBudgetSpent) }, json!({ "state": "refused", "code": "retry_budget_spent" })),
        (Outcome::Surface(Code::Failed), json!({ "state": "failed", "code": "failed" })),
        (Outcome::Surface(Code::Unavailable), json!({ "state": "failed", "code": "unavailable" })),
        (Outcome::Surface(Code::SessionConflict), json!({ "state": "refused", "code": "session_conflict" })),
        (Outcome::Surface(Code::SessionLost), json!({ "state": "refused", "code": "session_lost" })),
        (Outcome::Surface(Code::TelegramSessionInvalid), json!({ "state": "refused", "code": "telegram_session_invalid" })),
        (Outcome::Surface(Code::TelegramAlreadyConnected), json!({ "state": "refused", "code": "telegram_already_connected" })),
        (Outcome::Refused(Code::TelegramSessionInvalid), json!({ "state": "refused", "code": "telegram_session_invalid" })),
        // V2: the spent budget is the island's own reading, and it reads as a refusal a person must clear
        (Outcome::Surface(Code::RetryBudgetSpent), json!({ "state": "refused", "code": "retry_budget_spent" })),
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
    assert_eq!(engine.ask(&presence()), None, "the stale status is not its answer");
    let broadcasts = engine.broadcasts();
    assert_eq!(broadcasts.len(), 1, "it is an observation");
    assert_eq!(broadcasts[0]["state"], json!("connected"));
    assert!(engine.broadcasts().is_empty(), "read once");
    assert_eq!(lines.borrow().as_slice(), [presence()]);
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
    let burst = engine.ask(&restore()).expect("the burst arrives");
    assert_eq!(burst.len(), 2, "the whole burst, not its first frame");
    assert_eq!(burst[1]["code"], json!("rate_limited"), "and in arrival order");
}

#[test]
fn a_timeout_is_a_lost_answer_not_an_empty_one() {
    let (tx, rx) = mpsc::channel();
    let mut engine = ConnEngine::new(Box::new(|_line: &str| true), rx, ms(20));
    assert_eq!(engine.ask(&presence()), None);
    drop(tx); // and a closed channel is the same lost answer, never a panic
    assert_eq!(engine.ask(&presence()), None);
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
    assert_eq!(engine.ask(&restore()), None);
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
    assert_eq!(engine.ask(&presence()).map(|burst| burst.len()), Some(1));
    // A broadcast lands between the two asks: it is never the second answer.
    tx.send(vec![json!({ "type": "telegram_status", "state": "connected" })]).unwrap();
    assert_eq!(engine.ask(&presence()), None);
    assert_eq!(engine.broadcasts().len(), 1);
    assert_eq!(*asks.borrow(), 2, "both lines left, in order");
}

#[test]
fn only_the_frames_the_request_can_be_answered_with_answer_it() {
    let connecting = || vec![json!({ "type": "telegram_status", "state": "connecting" })];
    let connected = || vec![json!({ "type": "telegram_status", "state": "connected" })];
    for (request, bursts, expected) in [
        // A status that is not `connected` cannot answer a restore; the connected one after it does.
        (restore(), vec![connecting(), connected()], "connected"),
        (restore(), vec![vec![json!({ "type": "error", "code": "rate_limited" })]], "error"),
        (restore(), vec![vec![json!({ "type": "telegram_session", "session": "AQAAAAArotated==" })]], "telegram_session"),
        // A `secret_status` never answers a restore: it is a broadcast, and the status after it is the answer.
        (restore(), vec![status(), connected()], "connected"),
        // The drain-before-send window cannot be closed, so correlation is by shape for the presence question too.
        (presence(), vec![connecting(), status()], "secret_status"),
    ] {
        let (tx, rx) = mpsc::channel();
        let script = bursts.clone();
        let reply = tx.clone();
        let send = Box::new(move |_line: &str| script.iter().all(|burst| reply.send(burst.clone()).is_ok()));
        let mut engine = ConnEngine::new(send, rx, ms(50));
        let answer = engine.ask(&request).expect("one of the bursts is the answer");
        match answer[0]["type"].as_str().expect("a typed frame") {
            // A status answers only with its STATE; every other reply is judged by its TYPE, directly.
            "telegram_status" => assert_eq!(answer[0]["state"], json!(expected), "{bursts:?}"),
            kind => assert_eq!(kind, expected, "{bursts:?}"),
        }
        assert_eq!(engine.broadcasts().len(), bursts.len() - 1, "everything before it is a broadcast: {bursts:?}");
    }
}

/// C5: an unrelated `error` of THIS connection must not be taken as the restore's answer. Only the codes the restore can
/// be refused with answer it; the generic ones any other request can produce (`failed`, `bad_request`, `unavailable`), the
/// island's own readings and an unknown code are broadcasts, and the wait goes on for the real answer.
#[test]
fn only_a_code_this_request_can_be_refused_with_answers_the_restore() {
    let accepted = ["telegram_session_invalid", "telegram_credentials_invalid", "telegram_already_connected",
        "telegram_flood_wait", "telegram_unavailable", "telegram_failed", "rate_limited", "paused", "store_not_private"];
    for code in accepted {
        let (tx, rx) = mpsc::channel();
        let reply = tx.clone();
        let send = Box::new(move |_line: &str| reply.send(vec![json!({ "type": "error", "code": code })]).is_ok());
        let mut engine = ConnEngine::new(send, rx, ms(50));
        let answer = engine.ask(&restore()).expect("this error IS the restore's answer");
        assert_eq!(answer[0]["type"], json!("error"), "{code}");
        assert_eq!(answer[0]["code"], json!(code), "{code}");
    }
    for code in ["failed", "bad_request", "unavailable", "session_conflict", "session_lost", "telegram_made_up"] {
        let (tx, rx) = mpsc::channel();
        let reply = tx.clone();
        let send = Box::new(move |_line: &str| {
            // the unrelated error first, then the real answer: the error must have been a broadcast
            reply.send(vec![json!({ "type": "error", "code": code })]).is_ok()
                && reply.send(vec![json!({ "type": "telegram_status", "state": "connected" })]).is_ok()
        });
        let mut engine = ConnEngine::new(send, rx, ms(50));
        let answer = engine.ask(&restore()).expect("the status after the unrelated error is the answer");
        assert_eq!(answer[0]["type"], json!("telegram_status"), "{code} must not answer a restore");
        assert_eq!(engine.broadcasts().len(), 1, "and it is kept as a broadcast: {code}");
    }
}

/// C5 for the presence question: the ONLY error that answers it is the `bad_request` a peer without the secret lane
/// sends. Any other code is another request's refusal.
#[test]
fn only_bad_request_answers_the_presence_question() {
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| reply.send(vec![json!({ "type": "error", "code": "bad_request" })]).is_ok());
    let mut engine = ConnEngine::new(send, rx, ms(50));
    assert_eq!(engine.ask(&presence()).expect("this is how a peer without the lane answers")[0]["code"], json!("bad_request"));
    for code in ["unavailable", "rate_limited", "failed", "store_not_private"] {
        let (tx, rx) = mpsc::channel();
        let reply = tx.clone();
        let send = Box::new(move |_line: &str| {
            reply.send(vec![json!({ "type": "error", "code": code })]).is_ok() && reply.send(status()).is_ok()
        });
        let mut engine = ConnEngine::new(send, rx, ms(50));
        let answer = engine.ask(&presence()).expect("the real status behind it is the answer");
        assert_eq!(answer[0]["type"], json!("secret_status"), "{code} must not answer the presence ask");
        assert_eq!(engine.broadcasts().len(), 1, "and it is kept as a broadcast: {code}");
    }
}

#[test]
fn a_reply_already_queued_is_read_even_with_no_time_left() {
    // CV-001: the deadline bounds the WAIT, not the reading. A zero timeout with the reply already in the channel is
    // answered; a non-answer burst before it is drained as a broadcast and the reply still wins.
    let connecting = || vec![json!({ "type": "telegram_status", "state": "connecting" })];
    for bursts in [vec![status()], vec![connecting(), status()]] {
        let (tx, rx) = mpsc::channel();
        let script = bursts.clone();
        let reply = tx.clone();
        let send = Box::new(move |_line: &str| script.iter().all(|burst| reply.send(burst.clone()).is_ok()));
        let mut engine = ConnEngine::new(send, rx, Duration::ZERO);
        let answer = engine.ask(&presence()).expect("a queued reply is the answer, even with no time left");
        assert_eq!(answer[0]["type"], json!("secret_status"), "{bursts:?}");
        assert_eq!(engine.broadcasts().len(), bursts.len() - 1, "the status before it is a broadcast: {bursts:?}");
    }
}

#[test]
fn an_unknown_request_is_never_written() {
    let (_tx, rx) = mpsc::channel();
    let lines = Rc::new(RefCell::new(Vec::new()));
    let sink = lines.clone();
    let mut engine = ConnEngine::new(Box::new(move |line: &str| { sink.borrow_mut().push(line.to_owned()); true }), rx, ms(20));
    assert_eq!(engine.ask("telegram_login"), None, "the answer could not be recognised");
    assert!(lines.borrow().is_empty());
}

#[test]
fn a_non_answer_burst_does_not_extend_the_deadline() {
    // A feeder keeps dropping non-answer bursts: ONE deadline, so roughly `timeout` elapses (a per-recv timeout restarts).
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for _ in 0..20 {
            let _ = tx.send(vec![json!({ "type": "telegram_status", "state": "connecting" })]);
            std::thread::sleep(ms(20));
        }
    });
    let mut engine = ConnEngine::new(Box::new(|_line: &str| true), rx, ms(100));
    let started = std::time::Instant::now();
    assert_eq!(engine.ask(&presence()), None);
    let elapsed = started.elapsed();
    assert!(elapsed >= ms(100), "the deadline is honoured: {elapsed:?}");
    assert!(elapsed < ms(250), "and it is not extended by each burst: {elapsed:?}");
    // None of them is dropped: once the feeder is done the channel is empty, so the count is ONLY what the ask buffered.
    std::thread::sleep(ms(500));
    assert_eq!(engine.broadcasts().len(), 20, "every non-answer burst is kept");
}

// ---- hardening: what may answer, what may be buffered, and how long an ask may work ----------------------------------

#[test]
fn a_presence_answer_must_be_about_the_secret_that_was_asked_for() {
    // R1-002: another secret's `secret_status` is a broadcast; the frame about OUR secret is the answer.
    let other = vec![json!({ "type": "secret_status", "scope": "telegram", "name": "api_hash", "present": true })];
    let (tx, rx) = mpsc::channel();
    let script = vec![other, status()];
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| script.iter().all(|burst| reply.send(burst.clone()).is_ok()));
    let mut engine = ConnEngine::new(send, rx, ms(50));
    let answer = engine.ask(&presence()).expect("the frame about our own secret answers");
    assert_eq!(answer[0]["name"], json!("session"));
    assert_eq!(engine.broadcasts().len(), 1, "the other secret's frame is an observation");
}

#[test]
fn a_session_that_is_not_the_answer_is_dropped_and_never_returned() {
    // R1-001: a `telegram_session` is a credential — a late or unsolicited one is dropped at buffering time, counted,
    // and never printed.
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| {
        reply.send(vec![json!({ "type": "telegram_session", "session": "AQAAAAAlate0123456789==" })]).is_ok()
            && reply.send(status()).is_ok()
    });
    let mut engine = ConnEngine::new(send, rx, ms(50));
    let answer = engine.ask(&presence()).expect("the presence reply is the answer");
    assert_eq!(answer[0]["type"], json!("secret_status"));
    assert_eq!(engine.dropped_sessions(), 1, "the late session was dropped, not buffered");
    let seen = engine.broadcasts();
    assert!(seen.iter().all(|frame| frame["type"] != json!("telegram_session")), "{seen:?}");
    assert!(!format!("{seen:?}").contains("AQAAAAAlate"), "a session never leaves as a broadcast");
}

#[test]
fn a_backlog_cannot_hold_an_ask_past_its_deadline() {
    // R3-001: the deadline is consulted at least every MAX_POLLS bursts. With no time left the ask reads only the head
    // of a backlog (CV-001 still reads a queued answer, this bounds how far into the queue it looks).
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| {
        // 5 000 non-answer bursts, then the answer at the BACK of the backlog.
        (0..5_000).all(|_| reply.send(vec![Value::Null]).is_ok()) && reply.send(status()).is_ok()
    });
    let mut engine = ConnEngine::new(send, rx, Duration::ZERO);
    assert_eq!(engine.ask(&presence()), None, "the deadline bounds the work, not the backlog");
}

#[test]
fn a_presence_answer_never_carries_a_session_back() {
    // R1-001: one burst can carry the reply AND a session. A presence question is answered with the reply alone.
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| {
        reply
            .send(vec![
                json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false }),
                json!({ "type": "telegram_session", "session": "AQAAAAAstray0123456789==" }),
            ])
            .is_ok()
    });
    let mut engine = ConnEngine::new(send, rx, ms(50));
    let answer = engine.ask(&presence()).expect("the presence reply answers");
    assert_eq!(answer.len(), 1, "the session inside the burst is dropped: {answer:?}");
    assert_eq!(engine.dropped_sessions(), 1, "and counted");
}

#[test]
fn a_prefilled_backlog_is_not_drained_before_the_send() {
    // R3-001: the pre-send drain is bounded too, so a backlog cannot keep the ask working before its line even leaves.
    let (tx, rx) = mpsc::channel();
    for _ in 0..5_000 {
        tx.send(vec![Value::Null]).unwrap();
    }
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| reply.send(status()).is_ok()); // the answer lands BEHIND the backlog
    let mut engine = ConnEngine::new(send, rx, Duration::ZERO);
    assert_eq!(engine.ask(&presence()), None, "a whole backlog is never walked before the send or after it");
}

#[test]
fn the_broadcast_buffer_keeps_only_the_newest_frames() {
    // R3-001: a broadcast is a hint, never a ledger.
    let (tx, rx) = mpsc::channel();
    for seq in 0..400 {
        tx.send(vec![json!({ "type": "telegram_status", "state": "connecting", "seq": seq })]).unwrap();
    }
    let mut engine = ConnEngine::new(Box::new(|_line: &str| false), rx, ms(10));
    let seen = engine.broadcasts();
    assert_eq!(seen.len(), 256, "the buffer is capped");
    assert_eq!(seen[255]["seq"], json!(399), "and keeps the NEWEST frames");
}

fn status() -> Vec<Value> {
    vec![json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false })]
}

// ---- R29: the echoed request id (README «R29 reqId contract») -------------------------------------------------------

/// The two asks WITH the label the executor sends while the engine echoes ids.
fn presence_with(id: &str) -> String {
    SecretId::telegram_session().status_line_with(Some(id))
}

fn restore_with(id: &str) -> String {
    agentclient::restore_line_with(
        20405128,
        "8f3c1d9ae2b74c05d61fa8b3c0e7d294",
        &SecretValue::new("AQAAAAAabcdef0123456789+/base64sessionstring==").unwrap(),
        Some(id),
    )
    .expect("a carriable triple")
}

/// The probe's reply: OUR `secret_status`, labelled with the id its ask carried.
fn probe_echo(id: &str) -> Vec<Value> {
    vec![json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false, "reqId": id })]
}

/// A scripted send: the Nth line sent is answered with the Nth burst (a line past the script gets nothing), and every
/// line is recorded so a test can read what left.
#[allow(clippy::type_complexity)]
fn scripted(script: Vec<Vec<Value>>) -> (Box<dyn FnMut(&str) -> bool>, mpsc::Receiver<Vec<Value>>, Rc<RefCell<Vec<String>>>) {
    let (tx, rx) = mpsc::channel();
    let lines: Rc<RefCell<Vec<String>>> = Rc::new(RefCell::new(Vec::new()));
    let sink = lines.clone();
    let mut sent = 0usize;
    let send = Box::new(move |line: &str| {
        sink.borrow_mut().push(line.to_owned());
        let burst = script.get(sent).cloned();
        sent += 1;
        burst.is_none_or(|burst| tx.send(burst).is_ok())
    });
    (send, rx, lines)
}

/// The R3-001/R4-001 case the whole unit exists for: the probe proved the engine echoes ids, so another client's
/// `telegram_status{connected}` is a BROADCAST and can never be read as the answer to our restore.
#[test]
fn once_the_probe_confirms_a_foreign_broadcast_never_answers_the_restore() {
    let (send, rx, lines) = scripted(vec![probe_echo("k-1"), vec![json!({ "type": "telegram_status", "state": "connected" })]]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1), "the probe's echo answers");
    assert_eq!(engine.ask(&restore_with("k-2")), None, "a broadcast of another client is never OUR restore's answer");
    assert_eq!(engine.broadcasts().len(), 1, "it is an observation");
    assert!(lines.borrow()[1].contains("\"reqId\":\"k-2\""), "our id rode the restore: {:?}", lines.borrow());
}

/// A LATE reply of an earlier ask (an old id) carries a credential: it is dropped, counted, never returned — and the
/// burst that also carries OUR answer still returns ours only.
#[test]
fn a_late_labelled_session_of_another_id_is_dropped_and_never_returned() {
    let (send, rx, _) = scripted(vec![
        probe_echo("k-1"),
        vec![
            json!({ "type": "telegram_session", "session": "AQAAAAAlate0123456789==", "reqId": "k-0" }),
            json!({ "type": "telegram_session", "session": "AQAAAAAours0123456789==", "reqId": "k-2" }),
        ],
    ]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1));
    let burst = engine.ask(&restore_with("k-2")).expect("our own labelled session answers");
    assert_eq!(burst.len(), 1, "the foreign session is never returned: {burst:?}");
    assert_eq!(burst[0]["reqId"], json!("k-2"));
    assert_eq!(engine.dropped_sessions(), 1, "and it is counted, never printed");
    assert!(!format!("{burst:?}").contains("AQAAAAAlate"), "a foreign credential never leaves as an answer");
}

/// R1-002 with the label: an unlabelled reply about ANOTHER secret is a broadcast, so it never closes the presence wait
/// of the secret we asked about — not even while the probe is unresolved.
#[test]
fn an_unlabelled_reply_about_another_secret_never_closes_the_labelled_presence_wait() {
    let (send, rx, _) = scripted(vec![vec![
        json!({ "type": "secret_status", "scope": "telegram", "name": "api_hash", "present": true }),
        json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": true, "reqId": "k-1" }),
    ]]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    let answer = engine.ask(&presence_with("k-1")).expect("only the frame about OUR secret answers");
    assert_eq!(answer[0]["name"], json!("session"));
    assert_eq!(answer[0]["reqId"], json!("k-1"));
    assert_eq!(engine.broadcasts().len(), 1, "the other secret's frame is an observation");
}

/// A generic refusal of OUR OWN connection (another request's `failed`) is not OUR restore's answer, even unlabelled.
#[test]
fn a_foreign_unlabelled_error_never_answers_a_labelled_restore() {
    let (send, rx, _) = scripted(vec![probe_echo("k-1"), vec![json!({ "type": "error", "code": "failed" })]]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1));
    assert_eq!(engine.ask(&restore_with("k-2")), None, "an unrelated error is never taken as a refusal of our restore");
    assert_eq!(engine.broadcasts().len(), 1, "and it stays an observation");
}

/// A mixed burst returns OUR answer only: the foreign frames of the same read are observations, so the host's gate can
/// never pick somebody else's `connected` (or somebody else's credential) out of it.
#[test]
fn a_mixed_burst_returns_only_our_labelled_answer() {
    let (send, rx, _) = scripted(vec![probe_echo("k-1"), vec![
        json!({ "type": "telegram_status", "state": "connected" }),
        json!({ "type": "telegram_status", "state": "connected", "reqId": "k-2" }),
    ]]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1));
    let burst = engine.ask(&restore_with("k-2")).expect("our labelled status answers");
    assert_eq!(burst.len(), 1, "only our own frame: {burst:?}");
    assert_eq!(burst[0]["reqId"], json!("k-2"));
    assert_eq!(engine.broadcasts().len(), 1, "the foreign broadcast of the same read is an observation");
}

/// The 240 frames/min limit answers UNLABELLED, is not dispatched, and the engine CLOSES the connection afterwards: the
/// ask is NOT served (retryable), never an answer and never a session lost.
#[test]
fn an_unlabelled_rate_limited_is_never_an_answer_and_a_closed_connection_is_not_served() {
    let (tx, rx) = mpsc::channel();
    let mut lines = 0;
    let mut sender = Some(tx);
    let send = Box::new(move |_line: &str| {
        lines += 1;
        if lines == 1 {
            return sender.as_ref().is_some_and(|tx| tx.send(probe_echo("k-1")).is_ok());
        }
        // the 240 frames/min limit: UNLABELLED, not dispatched — and the engine closes the connection right after it
        let sent = sender.as_ref().is_some_and(|tx| tx.send(vec![json!({ "type": "error", "code": "rate_limited" })]).is_ok());
        sender = None;
        sent
    });
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1), "the probe echoes: Confirmed");
    assert_eq!(engine.ask(&restore_with("k-2")), None, "not dispatched: the ask is not served, and retryable");
    assert_eq!(engine.broadcasts().len(), 1, "the frame is kept as an observation, never as our answer");
}

/// The 30/min secrets limit DOES answer the ask that earned it (labelled), and the refusal is that ask's.
#[test]
fn a_labelled_rate_limited_is_the_answer_of_the_ask_that_earned_it() {
    let (send, rx, _) = scripted(vec![probe_echo("k-1"), vec![json!({ "type": "error", "code": "rate_limited", "reqId": "k-2" })]]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1));
    let burst = engine.ask(&restore_with("k-2")).expect("a labelled refusal answers THIS ask");
    assert_eq!(burst[0]["code"], json!("rate_limited"));
}

/// A probe reply labelled with ANOTHER id is never our answer, and the connection never falls back to the shape
/// heuristics afterwards: an engine that labels frames HAS the contract, so suspicious means STRICT.
#[test]
fn a_probe_reply_labelled_with_another_id_is_never_an_answer_and_the_connection_stays_strict() {
    let (send, rx, _) = scripted(vec![
        vec![json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false, "reqId": "not-ours" })],
        vec![json!({ "type": "telegram_status", "state": "connected" })],
    ]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")), None, "a reply labelled with ANOTHER id is never our answer");
    assert_eq!(engine.ask(&restore_with("k-2")), None, "and the heuristics are never reached on this connection");
}

/// An engine older than 0.2.3 drops the field and answers UNLABELLED: that reply is the answer, the connection is
/// `Absent`, and from then on the asks carry no id and the shape heuristics decide, exactly as before R29.
#[test]
fn an_unlabelled_probe_reply_proves_an_old_engine_and_the_next_ask_carries_no_id() {
    let (send, rx, lines) = scripted(vec![
        vec![json!({ "type": "secret_status", "scope": "telegram", "name": "session", "present": false })],
        vec![json!({ "type": "telegram_status", "state": "connected" })],
    ]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")).map(|burst| burst.len()), Some(1), "the unlabelled probe reply answers");
    assert_eq!(engine.req_id(), None, "the probe proved the engine does not echo: no id is handed out again");
    assert_eq!(engine.ask(&restore()).map(|burst| burst.len()), Some(1), "and the heuristics answer, as before R29");
    assert!(!lines.borrow()[1].contains("reqId"), "the second ask is byte-identical to before R29: {:?}", lines.borrow());
}

/// Every id the adapter generates fits the engine's rule (or the engine would refuse the WHOLE frame), is never reused
/// and carries nothing of a credential, a phone or a session.
#[test]
fn every_generated_request_id_fits_the_engines_own_rule_and_carries_no_secret() {
    let (_tx, rx) = mpsc::channel();
    let mut engine = ConnEngine::new(Box::new(|_line: &str| true), rx, ms(1));
    let mut seen = std::collections::BTreeSet::new();
    for _ in 0..300 {
        let id = engine.req_id().expect("a fresh connection hands out ids");
        assert!(agentclient::req_id_ok(&id), "an id the engine would refuse takes the whole frame with it: {id}");
        assert!(id.starts_with("koda-") && id.len() <= 64, "{id}");
        assert!(seen.insert(id.clone()), "an id is never reused: {id}");
        let tail = &id["koda-".len()..];
        assert!(tail.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'), "nothing but the counter travels: {id}");
    }
    assert!(!format!("{seen:?}").contains("AQAAAAA"), "no session material can be in an id");
}

/// R29 follow-up: while the probe is unresolved an UNLABELLED `error` is an observation, whatever its code — it is not
/// the probe's answer and it must not resolve the probe as «old engine». Only the POSITIVE presence reply of the asked
/// secret does (the next test), so an engine that DOES echo ids and has a foreign `bad_request` in flight first is still
/// discovered: the labelled reply answers and the connection ends `Confirmed`.
#[test]
fn an_unlabelled_error_never_resolves_the_probe_on_an_engine_that_echoes() {
    let (send, rx, _) = scripted(vec![
        // another request's refusal (or a peer without the secret lane), in a read of its own, BEFORE our labelled reply
        vec![json!({ "type": "error", "code": "bad_request" })],
        probe_echo("k-2"),
        vec![json!({ "type": "telegram_status", "state": "connected" })],
    ]);
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")), None, "an unlabelled error is never the probe's answer");
    assert!(engine.req_id().is_some(), "the probe resolved nothing: the connection is still UNKNOWN, not Absent");
    assert_eq!(engine.ask(&presence_with("k-2")).map(|burst| burst.len()), Some(1), "the labelled reply answers");
    assert!(engine.req_id().is_some(), "and it ends CONFIRMED: the connection still mints ids");
    assert_eq!(engine.ask(&restore_with("k-3")), None, "so a foreign broadcast never answers the restore");
}

/// Only unlabelled errors and then the deadline: the ask is NOT served (the retryable timeout path of before R29), the
/// probe resolves NOTHING (Unknown, so the next ask carries an id and is matched strictly) and every error is kept as an
/// observation. That is what an old engine answering `bad_request` to the presence ask sees — bounded and retryable, and
/// the probe is simply repeated on the next connection.
#[test]
fn only_unlabelled_errors_then_a_timeout_leave_the_probe_unresolved_and_the_ask_not_served() {
    let (tx, rx) = mpsc::channel();
    let reply = tx.clone();
    let send = Box::new(move |_line: &str| {
        reply.send(vec![json!({ "type": "error", "code": "bad_request" })]).is_ok()
            && reply.send(vec![json!({ "type": "error", "code": "unavailable" })]).is_ok()
    });
    let mut engine = ConnEngine::new(send, rx, ms(20));
    assert_eq!(engine.ask(&presence_with("k-1")), None, "not served, retryable — never a proof and never Absent");
    assert!(engine.req_id().is_some(), "the connection stays Unknown: the next ask is strict and carries an id");
    assert_eq!(engine.broadcasts().len(), 2, "both refusals are observations");
}
