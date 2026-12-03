use super::*;
use super::super::mcp::*;

static STARTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// R4-001: the endpoint is a process-global and the writer's sync gate is a test seam, so every case that publishes (or
/// sets the gate) takes this ONE lock instead of interleaving with its siblings.
static PUBLISH: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn publish_gate() -> std::sync::MutexGuard<'static, ()> {
    PUBLISH.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
struct D;
impl Desktop for D {
    fn start(&self) { STARTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
    fn pick_target(&self) -> Result<Target, CaptureError> { Err(CaptureError::NoWindow) }
    fn capture(&self, _: &Target) -> Result<Shot, CaptureError> { Err(CaptureError::NoWindow) }
}
struct Q;
impl Dialogs for Q { fn ask_grant(&self) -> bool { false } }

#[test]
fn before_start_the_daemon_gets_nothing_and_after_it_gets_a_loopback_url_and_a_token() {
    let _g = publish_gate();
    assert!(daemon_env().is_empty());
    // Capture off: the listener binds, and the engine's file is deliberately not written.
    assert_eq!(start(Arc::new(D), Arc::new(Q), Arc::new(|| false)), Some(Published::Disabled));
    // The backend registers its long-lived connections when the endpoint starts, not on the first pick.
    assert_eq!(STARTS.load(std::sync::atomic::Ordering::SeqCst), 1);
    let env = daemon_env();
    assert_eq!(env.len(), 2);
    assert_eq!(env[0].0, ENV_URL);
    assert!(env[0].1.starts_with("http://127.0.0.1:") && env[0].1.ends_with("/mcp"));
    assert_eq!(env[1].0, ENV_TOKEN);
    // The daemon's MCP_BEARER rule: 8-512 chars of [A-Za-z0-9._~+/=-].
    assert!(env[1].1.len() >= 8 && env[1].1.chars().all(|c| c.is_ascii_alphanumeric()));
    // A second start keeps the same endpoint (one per launch).
    assert_eq!(start(Arc::new(D), Arc::new(Q), Arc::new(|| false)), Some(Published::Disabled));
    assert_eq!(daemon_env(), env);
    assert_eq!(STARTS.load(std::sync::atomic::Ordering::SeqCst), 1, "and the backend is started once per launch");
    // R1-001: the file is otherwise written at start only, so turning capture ON at runtime publishes the SAME endpoint.
    #[cfg(unix)]
    {
        let root = tmp_root("runtime-on");
        let bound = super::Endpoint { url: env[0].1.clone(), token: env[1].1.clone() };
        assert_eq!(publish_now(Some(&root)), Some(Published::Written), "the switch publishes what this run bound");
        assert_eq!(publish_now(Some(&root)), Some(Published::Unchanged), "once per transition: bytes left alone");
        assert_eq!(std::fs::read_to_string(super::endpoint_file::path(&root)).unwrap(), super::endpoint_file::text(&bound));
        let _ = std::fs::remove_dir_all(&root);
    }
}

// ---- K3-09 M6a-3: the file the engine reads --------------------------------------------------------------

/// R1-001 (blocker): the same contract as the endpoint fixture root — an unpredictable name under the OS temp dir, CREATED
/// PRIVATE AT CREATION (never `create_dir` then `chmod`, whose born 0777 under a permissive umask is open to another local
/// user in between) and never adopted, with every setup error PROPAGATED so it fails the test instead of writing through a
/// planted path. Deliberately duplicated rather than shared with `endpoint_file::tests`: the two fixtures stay independent.
/// Mirrors `endpoint_file::tests::fresh_private`, which owns the umask-at-creation case.
fn tmp_root(name: &str) -> std::path::PathBuf {
    use ring::rand::SecureRandom;
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut bytes = [0u8; 8];
    ring::rand::SystemRandom::new().fill(&mut bytes).expect("the OS random source is unavailable");
    let dir = std::env::temp_dir().join(format!("koda-m6a3-host-{}-{}-{n}-{name}", std::process::id(), u64::from_le_bytes(bytes)));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        // Non-recursive by default: an existing path FAILS, never taken over. No umask can widen 0700.
        std::fs::DirBuilder::new().mode(0o700).create(&dir).expect("a fresh, private fixture root");
    }
    #[cfg(not(unix))]
    std::fs::create_dir(&dir).expect("a fresh, private fixture root");
    dir
}

#[cfg(unix)]
fn wanted(port: u16) -> super::Endpoint {
    super::Endpoint { url: format!("http://127.0.0.1:{port}/mcp"), token: "0123456789abcdef0123456789abcdef".to_owned() }
}

#[cfg(unix)]
#[test]
fn capture_off_writes_no_file_for_the_engine() {
    let _g = publish_gate();
    let root = tmp_root("off");
    assert_eq!(publish(Some(&root), false, &wanted(41001)), Published::Disabled);
    assert!(!super::endpoint_file::path(&root).exists(), "the off switch means the engine gets nothing");
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn capture_on_publishes_once_and_leaves_identical_bytes_alone() {
    let _g = publish_gate();
    let root = tmp_root("on");
    assert_eq!(publish(Some(&root), true, &wanted(41002)), Published::Written);
    assert_eq!(publish(Some(&root), true, &wanted(41002)), Published::Unchanged, "a second launch with the same endpoint writes nothing");
    // the port moved (it was taken): the file is rewritten and the engine must be restarted to read it
    assert_eq!(publish(Some(&root), true, &wanted(41003)), Published::Written);
    match super::endpoint_file::load(&root) {
        super::Load::Ours(ours) => assert_eq!(ours, wanted(41003)),
        other => panic!("{other:?}"),
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn without_an_island_root_nothing_is_written_and_the_refusal_is_a_closed_code() {
    let _g = publish_gate();
    assert_eq!(publish(None, true, &wanted(41004)), Published::Refused(super::endpoint_file::Code::NoRoot));
}

// R1-001 (decision A): a NEW bearer at EVERY Koda start — the persisted port is a convenience for the URL only, never the credential.
#[cfg(unix)]
#[test]
fn every_koda_start_mints_a_new_token_and_a_refusal_is_never_success() {
    let _g = publish_gate();
    // Capture on with no island root, and with a planted symlink: the caller reads the closed code, not success.
    let run = endpoint_now(None, Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("the listener binds anyway");
    assert_eq!(run.2, Published::Refused(super::endpoint_file::Code::NoRoot));
    let planted = tmp_root("planted");
    let nowhere = planted.join("nowhere.json");
    let _ = std::os::unix::fs::symlink(&nowhere, super::endpoint_file::path(&planted));
    let run = endpoint_now(Some(&planted), Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("it binds anyway");
    assert_eq!(run.2, Published::Refused(super::endpoint_file::Code::Symlink));
    assert!(!nowhere.exists(), "a symlinked destination is never replaced");
    // End to end: the port the file holds is FREE, so the URL is kept — and the bearer is not.
    let squatter = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let old = wanted(squatter.local_addr().unwrap().port());
    drop(squatter);
    let taken = tmp_root("per-start");
    assert_eq!(publish(Some(&taken), true, &old), Published::Written);
    let run = endpoint_now(Some(&taken), Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("the port is free again");
    assert_eq!(run.0, old.url, "the port is only a convenience: the same URL while it is free");
    assert_ne!(run.1, old.token, "the published bearer is NEVER handed to another listener start");
    assert_eq!(run.2, Published::Written, "and the file is rewritten at every start");
    let file = super::endpoint_file::path(&taken);
    let bound = super::Endpoint { url: run.0.clone(), token: run.1.clone() };
    assert_eq!(std::fs::read_to_string(&file).unwrap(), super::endpoint_file::text(&bound));
    assert_eq!({ use std::os::unix::fs::MetadataExt; std::fs::metadata(&file).unwrap().mode() & 0o777 }, 0o600, "0600 exactly, still");
    // A SECOND Koda start while the first listener is alive: another port, and above all another bearer.
    let first = run;
    let run = endpoint_now(Some(&taken), Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("a free port instead");
    assert_ne!(run.1, first.1, "a new token at every Koda start");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), super::endpoint_file::text(&super::Endpoint { url: run.0.clone(), token: run.1.clone() }), "rewritten for the new start");
    // The bearer the PREVIOUS start published is dead: the listener serving now refuses it and serves only its own.
    use std::io::{Read, Write};
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let address = run.0.trim_start_matches("http://").trim_end_matches("/mcp");
    for (token, want) in [(&first.1, "HTTP/1.1 401"), (&run.1, "HTTP/1.1 200")] {
        let mut probe = std::net::TcpStream::connect(address).unwrap();
        let head = format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        probe.write_all(head.as_bytes()).unwrap();
        let mut reply = String::new();
        probe.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with(want), "{reply}");
    }
    let _ = std::fs::remove_dir_all(&taken);
    let _ = std::fs::remove_dir_all(&planted);
}

#[cfg(unix)]
#[test]
fn the_publish_label_is_the_result_the_writer_returned() {
    // TV-002: `publish` keeps NO copy of the writer's comparison — it repeats the writer's own answer. A pre-read of its own
    // raced with the write it was describing, so the label could say `written` for a file the writer left alone.
    let _g = publish_gate();
    let root = tmp_root("label");
    assert_eq!(publish(Some(&root), true, &wanted(41007)), Published::Written, "the writer wrote the file, so `written`");
    assert_eq!(super::endpoint_file::save(&root, &wanted(41007)), Ok(super::endpoint_file::Saved::Unchanged), "asked directly, the writer
        leaves those exact bytes alone");
    assert_eq!(publish(Some(&root), true, &wanted(41007)), Published::Unchanged, "so the label is `unchanged`, the writer's own answer");
    assert_eq!(publish(Some(&root), true, &wanted(41008)), Published::Written, "another port over our file: the writer rewrites it");
    let _ = std::fs::remove_dir_all(&root);
}

/// R1-001/R4-001 (blocker): an identical endpoint is NOT the host's to call `unchanged`. It goes THROUGH the writer, which
/// retries the directory sync for matching bytes, so a rename that landed but could not be synced is `refused:write` even on
/// the second publish of the very same bytes — and only `unchanged` once the directory is durable.
#[cfg(unix)]
#[test]
fn an_identical_endpoint_goes_through_the_writer_so_a_failed_directory_sync_is_never_unchanged() {
    let _g = publish_gate();
    let root = tmp_root("sync-gate");
    let was = super::endpoint_file::fail_dir_sync(true);
    let first = publish(Some(&root), true, &wanted(41005));
    let second = publish(Some(&root), true, &wanted(41005));
    super::endpoint_file::fail_dir_sync(was);
    assert_eq!(first, Published::Refused(super::endpoint_file::Code::Write), "the rename landed, the directory sync did not");
    assert_eq!(second, Published::Refused(super::endpoint_file::Code::Write), "identical bytes are never `unchanged` while the sync keeps failing");
    match super::endpoint_file::load(&root) {
        super::Load::Ours(ours) => assert_eq!(ours, wanted(41005)),
        other => panic!("the refusal is the sync's alone: {other:?}"),
    }
    // The gate open: the same bytes ARE durable now, so the writer says `unchanged` and the host repeats it, not `written`.
    assert_eq!(publish(Some(&root), true, &wanted(41005)), Published::Unchanged);
    let opened = tmp_root("sync-open");
    assert_eq!(publish(Some(&opened), true, &wanted(41006)), Published::Written, "and a first publication is still `written`");
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&opened);
}

// R1-002 (the UI decision): «saved» (the option) and «published» (the engine's file) differ, and the status is closed/token-free.
#[test]
fn the_publication_status_is_closed_and_neither_carries_the_url_nor_the_token() {
    assert_eq!(Published::Written.status(), "published");
    assert_eq!(Published::Unchanged.status(), "unchanged");
    assert_eq!(Published::Disabled.status(), "disabled");
    assert_eq!(Published::Refused(super::endpoint_file::Code::NoRoot).status(), "refused:no_root");
    assert_eq!(Published::Refused(super::endpoint_file::Code::Unsupported).status(), "refused:unsupported");
}
