//! K3-09 M6a: the vendored daemon's spawn is gone, so the host tests that drove `Host`/`HostSlot` (`drop`, reap, process
//! group, early exit, HU-046's install-then-start, `installed_daemon_cli`) are gone with it. What stays is the runtime
//! lookup the engine's `agents-direct.cjs` job still uses (`daemonhost::discover`), the one part of this module with a
//! live caller.
#![cfg(target_os = "linux")]
use koda_island::daemonhost::discover;
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

// A concurrent fork can inherit a script's writable fd until exec, even with
// CLOEXEC, making another test's script spawn fail with ETXTBSY. Serialize all
// script creation and process spawning in this harness.
static PROCESS_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct TestDir(std::path::PathBuf);
impl TestDir {
    fn new() -> std::io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("abito-host-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
    fn path(&self) -> &Path { &self.0 }
}
impl Drop for TestDir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
fn executable(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn discovery_orders_session_path_before_canonical_fallbacks() {
    let _guard = PROCESS_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let root = TestDir::new().unwrap();
    let home = root.path().join("home");
    let bin = root.path().join("bin");
    executable(&home.join(".local/bin/pi"), "#!/bin/sh\nexit 0\n");
    executable(&bin.join("pi"), "#!/bin/sh\nexit 0\n");
    assert_eq!(discover("pi", Some(bin.as_os_str()), Some(home.as_os_str())).unwrap(), bin.join("pi"));
    assert_eq!(discover("pi", Some(std::ffi::OsStr::new("/usr/local/bin:/usr/bin:/bin")), Some(home.as_os_str())).unwrap(), home.join(".local/bin/pi"));
    // The canonical fallbacks are tried in this order; the runner decides which exist (hosted Ubuntu has
    // /usr/local/bin/node, many desktops only /usr/bin/node). Assert the ORDER, never one machine's layout (K2-01b CI).
    // No version-manager environment (the runner's NVM_DIR etc. must not decide this either).
    let no_managers = koda_island::nodefinder::Env::default();
    let canonical = [Path::new("/usr/local/bin/node"), Path::new("/usr/bin/node")];
    let runnable = |p: &Path| fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false);
    let found = koda_island::daemonhost::discover_in("node", Some(std::ffi::OsStr::new("/not-present")), None, &no_managers);
    match canonical.iter().copied().find(|p| runnable(p)) {
        Some(first) => assert_eq!(found.unwrap(), first, "the first runnable canonical location wins"),
        None => assert!(found.is_err(), "no canonical node on this machine: discovery reports it missing"),
    }
    assert!(discover("missing-runtime", Some(bin.as_os_str()), Some(home.as_os_str())).unwrap_err().contains("missing-runtime missing"));
}
