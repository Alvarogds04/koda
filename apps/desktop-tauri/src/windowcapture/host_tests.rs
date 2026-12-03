use super::*;
use super::super::mcp::*;

static STARTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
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

fn tmp_root(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("koda-m6a3-host-{}-{name}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir
}

#[cfg(unix)]
fn wanted(port: u16) -> super::Endpoint {
    super::Endpoint { url: format!("http://127.0.0.1:{port}/mcp"), token: "0123456789abcdef0123456789abcdef".to_owned() }
}

#[cfg(unix)]
#[test]
fn capture_off_writes_no_file_for_the_engine() {
    let root = tmp_root("off");
    assert_eq!(publish(Some(&root), false, &wanted(41001)), Published::Disabled);
    assert!(!super::endpoint_file::path(&root).exists(), "the off switch means the engine gets nothing");
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn capture_on_publishes_once_and_leaves_identical_bytes_alone() {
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
    assert_eq!(publish(None, true, &wanted(41004)), Published::Refused(super::endpoint_file::Code::NoRoot));
}

// R1-002 and R1-003: the token lives with the port it was published for, and a refusal is never success.
#[cfg(unix)]
#[test]
fn the_token_survives_only_the_port_it_published_and_a_refusal_is_never_success() {
    // The same address keeps the token the engine already read; any other port retires it.
    let ours = wanted(41005);
    assert_eq!(token_for(Some(&ours), 41005), ours.token);
    assert_ne!(token_for(Some(&ours), 41006), ours.token, "a stale address cannot spend a retired bearer");
    // Capture on with no island root, and with a planted symlink: the caller reads the closed code, not success.
    let run = endpoint_now(None, Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("the listener binds anyway");
    assert_eq!(run.2, Published::Refused(super::endpoint_file::Code::NoRoot));
    let planted = tmp_root("planted");
    let nowhere = planted.join("nowhere.json");
    let _ = std::os::unix::fs::symlink(&nowhere, super::endpoint_file::path(&planted));
    let run = endpoint_now(Some(&planted), Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("it binds anyway");
    assert_eq!(run.2, Published::Refused(super::endpoint_file::Code::Symlink));
    assert!(!nowhere.exists(), "a symlinked destination is never replaced");
    // End to end: the port the file holds is taken, so the run moves, rewrites the file and rotates the token.
    let squatter = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let old = wanted(squatter.local_addr().unwrap().port());
    let taken = tmp_root("taken");
    assert_eq!(publish(Some(&taken), true, &old), Published::Written);
    let run = endpoint_now(Some(&taken), Arc::new(D), Arc::new(Q), Arc::new(|| true)).expect("a free port instead");
    assert_ne!((&run.0, &run.1), (&old.url, &old.token), "a new port AND a new token");
    assert_eq!(run.2, Published::Written, "the file now carries this run's endpoint");
    let bound = super::Endpoint { url: run.0.clone(), token: run.1.clone() };
    assert_eq!(std::fs::read_to_string(super::endpoint_file::path(&taken)).unwrap(), super::endpoint_file::text(&bound));
    // The credential follows the port: the retired bearer is refused by the new listener, the new one is served.
    use std::io::{Read, Write};
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let address = run.0.trim_start_matches("http://").trim_end_matches("/mcp");
    for (token, want) in [(&old.token, "HTTP/1.1 401"), (&run.1, "HTTP/1.1 200")] {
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
