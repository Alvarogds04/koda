//! K3-09 M6a-3: the `window-mcp.json` contract, its stability across Koda starts, and its fail-closed refusals.
use super::{load, parse, path, port_of, save, text, valid_token, valid_url, Code, Endpoint, Load, Saved, MAX_BYTES};
use std::path::PathBuf;

/// R1-001 (blocker): the pid repeats and so does a test name, so a shared /tmp knew every fixture path in advance.
fn nonce() -> u64 {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 8];
    ring::rand::SystemRandom::new().fill(&mut bytes).expect("the OS random source is unavailable");
    u64::from_le_bytes(bytes)
}

fn tmp(name: &str) -> PathBuf {
    // The island root is a private directory of ours (0700); a world-readable temp dir is refused before anything is
    // written, which the `NoRoot` test below pins separately. R1-001: the name is unpredictable AND the root is created.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("koda-m6a3-{}-{}-{n}-{name}", std::process::id(), nonce()));
    fresh_private(&dir).expect("a fresh, private fixture root")
}

/// R1-001 (blocker): the fixture root is CREATED and never adopted, PRIVATE AT CREATION. Not `create_dir_all` (an existing
/// path must FAIL instead of being reused, so a pre-planted directory or symlink is refused rather than followed) and not a
/// `create_dir` followed by a `chmod`: under a permissive umask that directory is born 0777, so the window before the chmod
/// hands it to any local user. 0700 is asked for at creation and every setup error is PROPAGATED, so a root we could not
/// make private fails the test instead of writing through it.
fn fresh_private(p: &std::path::Path) -> std::io::Result<PathBuf> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        // Non-recursive by default: an existing path FAILS, never taken over. No umask can widen 0700.
        std::fs::DirBuilder::new().mode(0o700).create(p)?;
    }
    #[cfg(not(unix))]
    std::fs::create_dir(p)?;
    Ok(p.to_path_buf())
}

/// R1-001: a fixture file written before production code is born `create_new` (an existing path or a symlink planted at it
/// is refused, never written through) and given exactly 0600 at creation, so the umask never decides what the writer is
/// handed. The trailing `set_permissions` is kept as a belt-and-braces 0600, not as the guarantee.
#[cfg(unix)]
fn plant(p: &std::path::Path, bytes: &str) {
    use std::io::Write as _;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(p).expect("a fresh fixture file");
    f.write_all(bytes.as_bytes()).unwrap();
    f.set_permissions(std::fs::Permissions::from_mode(0o600)).unwrap();
}

/// R1-001 (blocker): the fixture root is never REUSED — a directory or a symlink already sitting at the path is refused
/// (setup fails, so the test fails) instead of adopted, which is what let a planted path be written through.
#[cfg(unix)]
#[test]
fn the_fixture_root_is_never_reused() {
    let root = tmp("reuse");
    let (dir, link) = (root.join("planted-dir"), root.join("planted-link"));
    std::fs::create_dir(&dir).unwrap();
    std::os::unix::fs::symlink(root.join("nowhere"), &link).unwrap();
    assert!(fresh_private(&dir).is_err(), "a directory that already exists is refused, never adopted");
    assert!(fresh_private(&link).is_err(), "a planted symlink is refused, never followed");
    assert!(!root.join("nowhere").exists(), "and nothing was created through it");
    let _ = std::fs::remove_dir_all(&root);
}
fn ep(port: u16, token: &str) -> Endpoint {
    Endpoint { url: format!("http://127.0.0.1:{port}/mcp"), token: token.to_owned() }
}
const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

#[cfg(unix)]
fn mode_of(p: &std::path::Path) -> u32 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(p).unwrap().mode() & 0o7777
}

/// POSIX only, like the writer: on Windows `save` refuses with `Unsupported` (pinned below).
#[cfg(unix)]
#[test]
fn the_written_file_is_mode_0600_exactly_and_holds_exactly_the_two_keys() {
    let dir = tmp("write");
    let wanted = ep(41234, TOKEN);
    assert_eq!(save(&dir, &wanted), Ok(Saved::Written));
    let p = path(&dir);
    assert_eq!(mode_of(&p), 0o600, "0600 exactly, set at creation");
    let body = std::fs::read_to_string(&p).unwrap();
    assert_eq!(body, text(&wanted));
    assert_eq!(parse(&body), Some(wanted.clone()));
    let value: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value.as_object().unwrap().keys().collect::<Vec<_>>(), ["token", "url"], "two keys, nothing else");
    assert!(body.len() <= MAX_BYTES);
    assert!(p.parent().unwrap().is_dir());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn the_file_round_trips_the_endpoint_it_was_written_with_and_keeps_its_port() {
    // url+token round-trip and the port stays readable (R1-001: the URL only — the bearer is minted again at every start).
    let dir = tmp("stable");
    let first = ep(41235, TOKEN);
    assert_eq!(load(&dir), Load::Missing);
    assert_eq!(save(&dir, &first), Ok(Saved::Written));
    match load(&dir) {
        Load::Ours(ours) => {
            assert_eq!(ours.token, first.token);
            assert_eq!(port_of(&ours.url), Some(41235), "the port it already knows is preferred while it is free");
        }
        other => panic!("{other:?}"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Windows and macOS: the writer refuses with its closed code, and nothing reaches the disk.
#[cfg(not(unix))]
#[test]
fn elsewhere_the_save_is_unsupported_and_nothing_is_written() {
    let dir = tmp("unsupported");
    assert_eq!(save(&dir, &ep(41247, TOKEN)), Err(Code::Unsupported), "the engine's contract is POSIX only");
    assert_eq!(load(&dir), Load::Missing, "and nothing was written");
    let _ = std::fs::remove_dir_all(&dir);
}

/// R3-002: a temp name per publication — the pid repeats inside one process, so two publications shared one temp.
#[cfg(unix)]
#[test]
fn each_publication_uses_its_own_temporary_name_and_removes_only_that_one() {
    let dir = tmp("temps");
    let (a, b) = (super::temp_path(&dir), super::temp_path(&dir));
    assert_ne!(a, b, "two publications never share a temp name");
    let (x, y) = (ep(41245, TOKEN), ep(41246, "ffffffffffffffffffffffffffffffff"));
    let workers: Vec<_> = [x.clone(), y.clone()].into_iter().map(|w| { let d = dir.clone(); std::thread::spawn(move || save(&d, &w)) }).collect();
    for w in workers { assert_eq!(w.join().unwrap(), Ok(Saved::Written), "neither publication fails on the other's temp"); }
    assert!(!std::fs::read_dir(&dir).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".tmp")), "no temp survives");
    match load(&dir) {
        Load::Ours(ours) => assert!(ours == x || ours == y, "one of the two, whole: never a mix"),
        other => panic!("{other:?}"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_validators_mirror_the_engine_contract() {
    assert!(valid_url("http://127.0.0.1:1/mcp"));
    assert!(valid_url("http://127.0.0.1:65535/mcp"));
    for bad in [
        "https://127.0.0.1:8080/mcp",
        "http://localhost:8080/mcp",
        "http://127.0.0.1:0/mcp",
        "http://127.0.0.1:8080/mcp?x=1",
        "http://user:pass@127.0.0.1:8080/mcp",
        "http://127.0.0.1:8080/",
        "http://[::1]:8080/mcp",
        "http://127.0.0.1:8080/mcp ",
        "ftp://127.0.0.1:8080/mcp",
    ] {
        assert!(!valid_url(bad), "{bad}");
    }
    assert!(valid_token("abcdefgh"));
    assert!(valid_token(&"A".repeat(512)));
    assert!(valid_token("a.b_c~d+e/f=g-h"));
    for bad in ["", "abcdefg", &"A".repeat(513), "has space", "colon:token", "emoji😀x", "new\nline"] {
        assert!(!valid_token(bad), "{bad:?}");
    }
    assert_eq!(parse(&format!("{{\"url\":\"http://127.0.0.1:1/mcp\",\"token\":\"{TOKEN}\",\"extra\":1}}")), None, "a third key is not ours");
    assert_eq!(parse(&format!("{{\"url\":\"http://127.0.0.1:1/mcp\",\"Token\":\"{TOKEN}\"}}")), None, "exact key names");
    // R1-004: a map drops the first member, so two `token` members must be refused while DECODING, not counted afterwards.
    assert_eq!(parse(&format!("{{\"url\":\"http://127.0.0.1:1/mcp\",\"token\":\"{TOKEN}\",\"token\":\"ffffffffffff\"}}")), None, "a duplicate member is foreign");
    assert_eq!(parse(&format!("{{\"url\":\"http://127.0.0.1:1/mcp\",\"token\":\"{TOKEN}\"}}\n")), Some(ep(1, TOKEN)), "a trailing newline is tolerated on READ");
    // TV-001: a derived struct also decodes from a POSITIONAL sequence, so only an OBJECT is our shape.
    assert_eq!(parse(&format!("[\"http://127.0.0.1:1/mcp\",\"{TOKEN}\"]")), None, "a positional array is foreign");
    for scalar in ["\"http://127.0.0.1:1/mcp\"", "1", "null", "true", "[]", "{}"] {
        assert_eq!(parse(scalar), None, "{scalar}");
    }
    let spaced = format!("{{ \"url\" : \"http://127.0.0.1:1/mcp\" , \"token\" : \"{TOKEN}\" }}");
    assert_eq!(parse(&spaced), Some(ep(1, TOKEN)), "an object with both keys, though not byte-for-byte ours");
}

/// TV-001 (regression): the array decoded into the struct, so `load` called a foreign file «ours» and `save` overwrote it.
#[cfg(unix)]
#[test]
fn a_positional_array_is_foreign_and_is_never_overwritten() {
    let dir = tmp("array");
    let foreign = format!("[\"http://127.0.0.1:41250/mcp\",\"{TOKEN}\"]");
    assert_eq!(parse(&foreign), None, "an array is not the closed shape");
    let p = path(&dir);
    plant(&p, &foreign);
    assert_eq!(load(&dir), Load::Refused(Code::Shape), "0600 and ours by uid, but not our shape");
    assert_eq!(save(&dir, &ep(41251, TOKEN)), Err(Code::Shape), "a foreign file is refused, never replaced");
    assert_eq!(std::fs::read_to_string(&p).unwrap(), foreign, "its bytes are exactly as they were");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_symlink_destination_is_refused_and_nothing_is_written_through_it() {
    let dir = tmp("symlink");
    let real = dir.join("elsewhere.json");
    plant(&real, "{}");
    std::os::unix::fs::symlink(&real, path(&dir)).unwrap();
    assert_eq!(save(&dir, &ep(41236, TOKEN)), Err(Code::Symlink));
    assert_eq!(std::fs::read_to_string(&real).unwrap(), "{}", "the target is never touched");
    assert!(std::fs::symlink_metadata(path(&dir)).unwrap().file_type().is_symlink());
    let _ = std::fs::remove_dir_all(&dir);
}

/// TV-002 (regression): the writer RETURNS what it did, decided by the very comparison that decides whether to rewrite, so no
/// caller has to pre-read the file and guess (the host's pre-read raced with the write it was describing). Missing ⇒ written,
/// identical bytes ⇒ unchanged, a different endpoint over a file of OURS ⇒ written.
#[cfg(unix)]
#[test]
fn the_writer_says_whether_it_wrote_the_file_or_left_the_bytes_alone() {
    let dir = tmp("saved");
    assert_eq!(save(&dir, &ep(41252, TOKEN)), Ok(Saved::Written), "missing: it wrote the file");
    assert_eq!(save(&dir, &ep(41252, TOKEN)), Ok(Saved::Unchanged), "identical bytes: nothing to write");
    assert_eq!(save(&dir, &ep(41253, TOKEN)), Ok(Saved::Written), "another port over our own file is a rewrite");
    match load(&dir) {
        Load::Ours(ours) => assert_eq!(ours, ep(41253, TOKEN)),
        other => panic!("{other:?}"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_foreign_or_looser_existing_file_is_refused_and_left_exactly_as_it_was() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmp("mode");
    let p = path(&dir);
    plant(&p, &text(&ep(41237, TOKEN)));
    for mode in [0o644, 0o640, 0o660, 0o604, 0o1600, 0o2600] {
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
        // R1-002: the special bits are part of the comparison — `mode & 0o777` called a setuid/setgid/sticky file exactly 0600
        // and overwrote it. `verified()` already compared the full 0o7777; the existing-file check does too now.
        assert_eq!(save(&dir, &ep(41238, TOKEN)), Err(Code::Mode), "{mode:o}");
        let body = std::fs::read_to_string(&p).unwrap();
        assert_eq!(body, text(&ep(41237, TOKEN)), "the looser file keeps its bytes");
        assert_eq!(mode_of(&p), mode, "and its mode: we never tighten in place");
    }
    // a file that is not the closed shape (a directory, or a fifo, or junk) is refused, not replaced
    std::fs::remove_file(&p).unwrap();
    std::fs::create_dir(&p).unwrap();
    assert_eq!(save(&dir, &ep(41239, TOKEN)), Err(Code::Foreign));
    std::fs::remove_dir(&p).unwrap();
    plant(&p, "junk");
    assert_eq!(save(&dir, &ep(41240, TOKEN)), Err(Code::Shape));
    assert_eq!(std::fs::read_to_string(&p).unwrap(), "junk");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn rewriting_the_same_bytes_touches_nothing() {
    let dir = tmp("idempotent");
    let wanted = ep(41241, TOKEN);
    assert_eq!(save(&dir, &wanted), Ok(Saved::Written));
    let before = std::fs::metadata(path(&dir)).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    assert_eq!(save(&dir, &wanted), Ok(Saved::Unchanged));
    let after = std::fs::metadata(path(&dir)).unwrap();
    assert_eq!(before.modified().unwrap(), after.modified().unwrap(), "identical content => the mtime does not move");
    assert_eq!(before.len(), after.len());
    let _ = std::fs::remove_dir_all(&dir);
}

/// R1-001 (blocker): `create_new`'s mode 0o600 is FILTERED by the process umask, so `umask 0277` hands the engine a file born
/// 0400 that its reader must reject while we still reported `published`. The umask is process-global, so the case runs in a
/// CHILD of this test binary: a sibling test would otherwise be born 0400 as well.
#[cfg(unix)]
#[test]
fn a_restrictive_umask_never_ships_a_file_the_engine_must_reject() {
    const CASE: &str = "windowcapture::endpoint_file::tests::a_restrictive_umask_never_ships_a_file_the_engine_must_reject";
    if std::env::var("KODA_M6A3_UMASK_CHILD").as_deref() != Ok("1") {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([CASE, "--exact", "--test-threads=1"]).env("KODA_M6A3_UMASK_CHILD", "1").output().unwrap();
        assert!(child.status.success(), "{}{}", String::from_utf8_lossy(&child.stdout), String::from_utf8_lossy(&child.stderr));
        return;
    }
    // SAFETY: a child of the runner with exactly one test in it; the umask is set once and restored, and never read elsewhere.
    // The fixture root is created FIRST: the root is born 0700 at creation and a umask also filters THAT mode, so 0o277 would
    // leave it 0400 and the case would fail on our own fixture instead of on the writer. The umask this test is about applies
    // to the write below, which is the only thing it reads.
    let dir = tmp("umask");
    unsafe { libc::umask(0o277) };
    let wanted = ep(41248, TOKEN);
    let outcome = save(&dir, &wanted);
    let born = mode_of(&path(&dir));
    unsafe { libc::umask(0o022) };
    assert_eq!(outcome, Ok(Saved::Written), "the writer sets 0600 on the open fd instead of trusting the umask");
    assert_eq!(born, 0o600, "0600 exactly, whatever the umask masked at creation");
    assert_eq!(load(&dir), Load::Ours(wanted), "and the engine's reader loads it");
    let _ = std::fs::remove_dir_all(&dir);
}

/// R1-001 (blocker): a `create_dir` followed by a `chmod` is open for the length of that window, and the umask picks the
/// born mode. The fixture root is therefore 0700 OR NOT AT ALL: a CHILD of this binary (the umask is process-global) runs
/// with `umask 0o000`, creates the root through the SHARED helper and reads its mode immediately — no chmod in between.
#[cfg(unix)]
#[test]
fn a_permissive_umask_never_births_a_fixture_root_another_local_user_can_enter() {
    const CASE: &str = "windowcapture::endpoint_file::tests::a_permissive_umask_never_births_a_fixture_root_another_local_user_can_enter";
    if std::env::var("KODA_M6A3_UMASK_ROOT_CHILD").as_deref() != Ok("1") {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([CASE, "--exact", "--test-threads=1"]).env("KODA_M6A3_UMASK_ROOT_CHILD", "1").output().unwrap();
        assert!(child.status.success(), "{}{}", String::from_utf8_lossy(&child.stdout), String::from_utf8_lossy(&child.stderr));
        // Behaviour first, then the SHAPE: a `create_dir` and a deferred `chmod` both END at 0700 once the helper returns, so
        // no read can tell them apart after the fact. The root is born private by the creation call itself, never narrowed.
        let source = include_str!("endpoint_file_tests.rs");
        let helper = &source[source.find("fn fresh_private(").expect("the shared fixture helper")..];
        let helper = &helper[..helper.find("\n}\n").expect("the end of the helper")];
        assert!(helper.contains(".mode(0o700)") && !helper.contains("set_permissions"), "0700 at creation, no chmod after: {helper}");
        return;
    }
    // SAFETY: a child of the runner with exactly one test in it; the umask is set once and restored, and never read elsewhere.
    let previous = unsafe { libc::umask(0o000) };
    let dir = tmp("umask-root");
    let born = mode_of(&dir); // read IMMEDIATELY: nothing ran between the creation and this line
    let masked = unsafe { libc::umask(previous) };
    assert_eq!(masked, 0o000, "this child masked nothing while the root was created");
    assert_eq!(born, 0o700, "0700 at creation: no local user enters the fixture root, not even for an instant");
    let _ = std::fs::remove_dir_all(&dir);
}

/// R1-001: the umask case cannot make `fchmod` itself fail, so the `fstat` check that runs BEFORE the rename is pinned here, on
/// its own: ours, one link, regular and EXACTLY 0600 (any setuid bit too), or it is a refusal.
#[cfg(unix)]
#[test]
fn the_handle_check_refuses_anything_that_is_not_exactly_0600_of_ours_single_linked() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmp("verify");
    let p = dir.join("handle.json");
    plant(&p, "x");
    for (mode, ok) in [(0o600, true), (0o400, false), (0o640, false), (0o1600, false)] {
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(super::verified(&std::fs::File::open(&p).unwrap()), ok, "{mode:o}");
    }
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::hard_link(&p, dir.join("second-link.json")).unwrap();
    assert!(!super::verified(&std::fs::File::open(&p).unwrap()), "a second hard link is not a file of ours");
    assert!(!super::verified(&std::fs::File::open(&dir).unwrap()), "a directory is not the file");
    let _ = std::fs::remove_dir_all(&dir);
}

/// R1-003: a temp name that already exists is a stale temp of a dead process (or a reused pid), NOT ours: it is never unlinked,
/// the next nonce is tried, and only N collisions end in the closed refusal.
#[cfg(unix)]
#[test]
fn a_taken_temp_name_is_never_unlinked_and_a_fresh_nonce_is_tried() {
    let dir = tmp("collide");
    let stale = super::temp_path(&dir);
    plant(&stale, "stale");
    let mut names = vec![stale.clone(), super::temp_path(&dir)].into_iter();
    let (tmp, _handle) = super::create_temp(|| names.next().unwrap()).expect("the second name is free");
    assert_ne!(tmp, stale, "the collision picked a fresh nonce");
    assert_eq!(std::fs::read_to_string(&stale).unwrap(), "stale", "the file this invocation did not create is untouched");
    let _ = std::fs::remove_file(&tmp);
    assert_eq!(super::create_temp(|| stale.clone()).err(), Some(Code::Write), "after N collisions: a closed refusal");
    assert_eq!(std::fs::read_to_string(&stale).unwrap(), "stale", "still not ours to delete");
    let _ = std::fs::remove_dir_all(&dir);
}

/// R4-002/R5-001: a directory that cannot be synced must not report identical bytes as `unchanged` once, and durable for ever after.
/// The failure is INJECTED at the writer's own sync step instead of staged with `chmod 0100`, which a privileged runner simply opens.
#[cfg(unix)]
#[test]
fn unchanged_bytes_are_not_called_durable_when_the_directory_cannot_be_synced() {
    let dir = tmp("unchanged-sync");
    let wanted = ep(41249, TOKEN);
    assert_eq!(save(&dir, &wanted), Ok(Saved::Written));
    super::FAIL_SYNC.with(|flag| flag.set(true));
    let outcome = save(&dir, &wanted);
    super::FAIL_SYNC.with(|flag| flag.set(false));
    assert_eq!(outcome, Err(Code::Write), "the directory sync failed, so nothing here is durable");
    assert_eq!(load(&dir), Load::Ours(wanted.clone()), "the file itself is untouched");
    assert_eq!(save(&dir, &wanted), Ok(Saved::Unchanged), "and the refusal came from the sync alone: the gate open, the same bytes pass");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_failed_write_leaves_the_previous_file_intact() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmp("atomic");
    let old = ep(41242, TOKEN);
    assert_eq!(save(&dir, &old), Ok(Saved::Written));
    // an unwritable directory: the temp file cannot be created, so the rename never happens
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    let refused = save(&dir, &ep(41243, "ffffffffffffffff"));
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(refused, Err(Code::Write));
    assert_eq!(load(&dir), Load::Ours(old), "the previous endpoint survives a failed write");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_token_never_reaches_a_debug_line_or_a_refusal() {
    // CANARY: a token we could grep for. Neither the value nor any fragment of it appears in what a caller may print.
    let canary = "CANARYTOKEN0123456789abcdef";
    let endpoint = ep(41244, canary);
    let debug = format!("{endpoint:?}");
    assert!(debug.contains("redacted"), "{debug}");
    assert!(!debug.contains(canary), "no token in Debug");
    let codes = [Code::Symlink, Code::NotOurs, Code::Mode, Code::Foreign, Code::Shape, Code::TooBig, Code::NoRoot, Code::Write, Code::Unsupported];
    for code in codes {
        let text = format!("{code:?} {}", code.as_str());
        assert!(!text.contains(canary), "{text}");
    }
    // and the persisted text is the only place it lives: it is not in the path, and the refusal of a bad token says so
    // without echoing it.
    let (good, bad) = (tmp("canary"), tmp("canary-bad"));
    assert!(!path(&good).to_string_lossy().contains(canary));
    #[cfg(unix)]
    assert_eq!(save(&bad, &ep(1, "short")), Err(Code::Shape));
    let _ = std::fs::remove_dir_all(&good);
    let _ = std::fs::remove_dir_all(&bad);
}

#[cfg(unix)]
#[test]
fn the_write_is_gated_to_unix_and_says_so_elsewhere() {
    // The engine's file contract is POSIX only; on Windows `save` refuses with `Unsupported` without touching disk.
    assert!(cfg!(unix));
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/windowcapture/endpoint_file.rs")).unwrap();
    let needle = |parts: &[&str]| parts.concat();
    assert!(source.contains(needle(&["#[cfg(not(", "unix))]\npub fn save"]).as_str()), "the non-POSIX arm exists and refuses");
    assert!(source.contains(needle(&["Err(Code::", "Unsupported"]).as_str()), "and it answers with the closed code");
}
