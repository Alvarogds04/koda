//! K3-09 M6a-3: the `window-mcp.json` contract, its stability across Koda starts, and its fail-closed refusals.
use super::{load, parse, path, port_of, save, text, valid_token, valid_url, Code, Endpoint, Load, MAX_BYTES};
use std::path::PathBuf;

fn tmp(name: &str) -> PathBuf {
    // The island root is a private directory of ours (0700); a world-readable temp dir is refused before anything is
    // written, which the `NoRoot` test below pins separately.
    let dir = std::env::temp_dir().join(format!("koda-m6a3-{}-{name}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir
}
fn ep(port: u16, token: &str) -> Endpoint {
    Endpoint { url: format!("http://127.0.0.1:{port}/mcp"), token: token.to_owned() }
}
const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

#[cfg(unix)]
fn mode_of(p: &std::path::Path) -> u32 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(p).unwrap().mode() & 0o777
}

/// POSIX only, like the writer: on Windows `save` refuses with `Unsupported` (pinned below).
#[cfg(unix)]
#[test]
fn the_written_file_is_mode_0600_exactly_and_holds_exactly_the_two_keys() {
    let dir = tmp("write");
    let wanted = ep(41234, TOKEN);
    assert_eq!(save(&dir, &wanted), Ok(()));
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
    assert_eq!(save(&dir, &first), Ok(()));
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
    for w in workers { assert_eq!(w.join().unwrap(), Ok(()), "neither publication fails on the other's temp"); }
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
    assert_eq!(parse(&format!("{{\"url\":\"http://127.0.0.1:1/mcp\",\"token\":\"{TOKEN}\"}}\n")), Some(ep(1, TOKEN)), "a trailing newline is tolerated on READ");
}

#[cfg(unix)]
#[test]
fn a_symlink_destination_is_refused_and_nothing_is_written_through_it() {
    let dir = tmp("symlink");
    let real = dir.join("elsewhere.json");
    std::fs::write(&real, "{}").unwrap();
    std::os::unix::fs::symlink(&real, path(&dir)).unwrap();
    assert_eq!(save(&dir, &ep(41236, TOKEN)), Err(Code::Symlink));
    assert_eq!(std::fs::read_to_string(&real).unwrap(), "{}", "the target is never touched");
    assert!(std::fs::symlink_metadata(path(&dir)).unwrap().file_type().is_symlink());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_foreign_or_looser_existing_file_is_refused_and_left_exactly_as_it_was() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmp("mode");
    let p = path(&dir);
    std::fs::write(&p, text(&ep(41237, TOKEN))).unwrap();
    for mode in [0o644, 0o640, 0o660, 0o604] {
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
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
    std::fs::write(&p, "junk").unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(save(&dir, &ep(41240, TOKEN)), Err(Code::Shape));
    assert_eq!(std::fs::read_to_string(&p).unwrap(), "junk");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn rewriting_the_same_bytes_touches_nothing() {
    let dir = tmp("idempotent");
    let wanted = ep(41241, TOKEN);
    assert_eq!(save(&dir, &wanted), Ok(()));
    let before = std::fs::metadata(path(&dir)).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    assert_eq!(save(&dir, &wanted), Ok(()));
    let after = std::fs::metadata(path(&dir)).unwrap();
    assert_eq!(before.modified().unwrap(), after.modified().unwrap(), "identical content => the mtime does not move");
    assert_eq!(before.len(), after.len());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_failed_write_leaves_the_previous_file_intact() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmp("atomic");
    let old = ep(41242, TOKEN);
    assert_eq!(save(&dir, &old), Ok(()));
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
    assert!(!path(&tmp("canary")).to_string_lossy().contains(canary));
    #[cfg(unix)]
    assert_eq!(save(&tmp("canary-bad"), &ep(1, "short")), Err(Code::Shape));
    let _ = std::fs::remove_dir_all(tmp("canary"));
    let _ = std::fs::remove_dir_all(tmp("canary-bad"));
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
