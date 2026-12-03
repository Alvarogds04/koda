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
    assert!(start(Arc::new(D), Arc::new(Q), Arc::new(|| false)));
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
    assert!(start(Arc::new(D), Arc::new(Q), Arc::new(|| false)));
    assert_eq!(daemon_env(), env);
    assert_eq!(STARTS.load(std::sync::atomic::Ordering::SeqCst), 1, "and the backend is started once per launch");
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

#[cfg(unix)]
#[test]
fn a_koda_restart_hands_the_server_the_persisted_token_and_port() {
    let root = tmp_root("reuse");
    assert_eq!(publish(Some(&root), true, &wanted(41005)), Published::Written);
    // what TWO launches decide: the first (no file) mints, the second reuses exactly what the engine already read
    let fresh = choose(None);
    assert!(super::endpoint_file::valid_token(&fresh.0) && fresh.1.is_none(), "no file: a new token on a free port");
    let (token, port) = choose(Some(&root));
    assert_eq!(token, wanted(41005).token, "the SAME token the engine was told about");
    assert_eq!(port, Some(41005), "and the port it already knows, re-bound when free");
    assert_eq!(choose(Some(&root)), (token, port), "stable across launches");
    let _ = std::fs::remove_dir_all(&root);
}
