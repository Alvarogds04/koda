//! Island runtime lookups for the ONE child process Koda still runs: the engine's `agents-direct.cjs` job, contained on
//! Windows by a kill-on-close Job Object (`daemonhost_win.rs`), plus the Node/Pi lookup that finds it.
//!
//! K3-09 M6a (human/coordinator decision): Koda no longer starts a daemon of its own. There is no `Host`, no host slot,
//! no spawn and no lifetime sentinel any more; the engine (jesscore) is a service, and without it the app says
//! «Sin motor» and offers «Reintentar» — never a fallback daemon. The vendored `desktop-daemon/**` tree stays installed
//! and idle (rollback = revert): Koda just does not start it.
#[cfg(windows)]
#[path = "daemonhost_win.rs"]
mod win;
#[cfg(windows)]
pub(crate) use win::spawn_in_job;
// Windows runtime lookups (T2/S4): re-exported for the integration tests.
#[cfg(windows)]
pub use win::{discover_node, discover_pi};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
/// The closed code of a host that could NOT be started. K3-09 M6a: nothing spawns the vendored daemon any more, so nothing
/// in the app produces these codes and no view paints one. The type stays because `AgentConn::startup_failed` and
/// `ClientState::note_startup_failure` (`agentconn*`, `agentclient`) still name it.
pub enum StartupFailure { NodeMissing, PiMissing, BundledRuntimeInvalid, HostMissing, SpawnFailed, Unsupported }
impl StartupFailure {
    pub fn code(self) -> &'static str {
        match self {
            Self::NodeMissing => "node_missing", Self::PiMissing => "pi_missing",
            Self::BundledRuntimeInvalid => "bundled_runtime_invalid",
            Self::HostMissing => "host_missing", Self::SpawnFailed => "host_spawn_failed",
            Self::Unsupported => "host_platform_unsupported",
        }
    }
}

/// What `discover` can fail with. `Missing` is the historical fail-closed answer (no candidate matched); a bundled runtime
/// folder that EXISTS but fails validation is its own error, so startup never falls back to a system Node (K2-02 S2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DiscoverError { Missing(String), BundledRuntimeInvalid }
impl std::ops::Deref for DiscoverError {
    type Target = str;
    /// The historical message text is kept verbatim, so callers that read it as a string keep working.
    fn deref(&self) -> &str {
        match self {
            Self::Missing(message) => message,
            Self::BundledRuntimeInvalid => "the bundled runtime folder beside the executable is present but invalid",
        }
    }
}

/// Session PATH first; only these canonical locations are tried afterwards.
/// Empty/relative PATH components are ignored: no working-directory execution.
pub fn discover(name: &str, path: Option<&OsStr>, home: Option<&OsStr>) -> Result<PathBuf, DiscoverError> {
    discover_in(name, path, home, &crate::nodefinder::Env::from_process())
}
/// [`discover`] with the version-manager environment given explicitly (tests build it; the app passes the process's own).
pub fn discover_in(name: &str, path: Option<&OsStr>, home: Option<&OsStr>, finder: &crate::nodefinder::Env) -> Result<PathBuf, DiscoverError> {
    discover_with_runtime(name, path, home, finder, running_executable().as_deref())
}
/// The canonicalised path of the running executable: the bundled runtime is looked up beside it, never from an
/// environment variable a user could set.
fn running_executable() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|exe| exe.canonicalize().ok())
}
/// [`discover_in`] with the running executable given (tests inject a fake install layout; the app derives it from
/// `std::env::current_exe()`). `None` skips the bundled-runtime lookup entirely.
pub fn discover_with_runtime(name: &str, path: Option<&OsStr>, home: Option<&OsStr>, finder: &crate::nodefinder::Env, exe: Option<&Path>) -> Result<PathBuf, DiscoverError> {
    // K2-02 (S1, S2): BUNDLED-FIRST on every OS. The runtime folder beside our own executable, when it validates, wins
    // over PATH, nvm, Volta, Homebrew and %AppData%\npm; present but broken fails closed; absent falls through unchanged.
    if let Some(exe) = exe {
        match crate::nodefinder::bundled_runtime(exe, crate::nodefinder::Os::current(), crate::nodefinder::current_runtime_target()) {
            crate::nodefinder::Bundled::Valid(rt) => return match name {
                "node" => Ok(rt.node),
                // K2-05 (T2): the daemon's engine is the bundled Gentle Shell, which the daemon resolves itself from the
                // runtime next to the Node it runs on (runtime.cjs bundledGentleShell). This `pi` path is only the
                // island-side gate and a PATH input; Windows keeps the daemon's `pi` command bare (config.cjs
                // validateCommand refuses absolute paths there, K2-01b) and resolves the package CLI JS itself.
                "pi" => Ok(rt.pi),
                _ => Err(DiscoverError::Missing(format!("{name} has no bundled lookup"))),
            },
            crate::nodefinder::Bundled::Invalid => return Err(DiscoverError::BundledRuntimeInvalid),
            crate::nodefinder::Bundled::Absent => {}
        }
    }
    // Windows lookup lives entirely in `daemonhost_win.rs` (node.exe and the
    // npm package CLI JS — never a .cmd shim); the unix/macOS logic below is
    // untouched.
    #[cfg(windows)]
    return win::discover(name, path, home, finder).map_err(DiscoverError::Missing);
    #[cfg(not(windows))]
    {
        let mut candidates: Vec<PathBuf> = path.map(std::env::split_paths).into_iter().flatten()
            .filter(|p| p.is_absolute()).map(|p| p.join(name)).collect();
        // HU-069: a GUI launch (Finder, desktop launcher) does not load the shell profile, so version managers (nvm, fnm, Volta) and
        // the customary user bin directories are looked up here, the same way on every OS. Bounded, no shell, no recursive search.
        {
            let mut env = finder.clone();
            env.home = home.map(PathBuf::from).filter(|h| h.is_absolute());
            candidates.extend(crate::nodefinder::candidates(name, crate::nodefinder::Os::current(), &env));
        }
        match name {
            "node" => {
                #[cfg(target_os = "macos")]
                candidates.push(PathBuf::from("/opt/homebrew/bin/node"));
                candidates.extend([PathBuf::from("/usr/local/bin/node"), PathBuf::from("/usr/bin/node")]);
            }
            "pi" => {
                if let Some(home) = home.map(Path::new).filter(|h| h.is_absolute()) { candidates.push(home.join(".local/bin/pi")); }
                #[cfg(target_os = "macos")]
                candidates.push(PathBuf::from("/opt/homebrew/bin/pi"));
                candidates.extend([PathBuf::from("/usr/local/bin/pi"), PathBuf::from("/usr/bin/pi")]);
            }
            _ => {}
        }
        candidates.into_iter().find(|p| executable(p)).ok_or_else(|| DiscoverError::Missing(format!("{name} missing (PATH and canonical locations)")))
    }
}
fn executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else { return false };
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; meta.is_file() && meta.permissions().mode() & 0o111 != 0 }
    #[cfg(not(unix))]
    { meta.is_file() }
}
/// The engine's `session.json` is read by `agentconn` (the host never owns an island any more, so K-G's "skip our own
/// daemon" decision died with the spawn); these pin the validator the survivor still uses.
#[cfg(test)]
mod island_session_tests {
    #[cfg(unix)]
    #[test]
    fn engine_session_pid_reads_a_live_private_session_and_ignores_stale_unsafe_or_missing_ones() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("abito-kg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let runtime = root.join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        let session = |pid: u32| format!("{{\"protocol\":\"island-agent/1\",\"endpoint\":\"{}/runtime/p-abcdef/s\",\"token\":\"{}\",\"pid\":{pid},\"startedAt\":1}}", root.display(), "x".repeat(43));
        let file = runtime.join("session.json");
        assert_eq!(crate::agentconn::engine_session_pid(&root), None, "no session file");
        std::fs::write(&file, session(std::process::id())).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(crate::agentconn::engine_session_pid(&root), Some(std::process::id()), "a live pid owns the island");
        std::fs::write(&file, session(4_194_999)).unwrap();
        assert_eq!(crate::agentconn::engine_session_pid(&root), None, "a dead pid is a stale file, never an owner");
        std::fs::write(&file, session(std::process::id())).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(crate::agentconn::engine_session_pid(&root), None, "a group/world readable session is not trusted");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// K3-09 M-INST6 finding 4 (verifier, 26 Nov): a RECYCLED pid is not the owner of the island. The engine's
    /// `session.json` records `procStart` (field 22 of `/proc/<pid>/stat` on Linux, whole seconds from
    /// `proc_pidinfo` on macOS — the engine's own `procStartTicks`), and a live pid whose start time differs from
    /// the recorded one is somebody else now: the session is stale and K-G must let Koda start its own daemon.
    /// Degrades safely: a session WITHOUT the key, and a platform that cannot read the live start time, keep the
    /// previous "alive = owner" rule, and a match is never claimed when it was not checked.
    #[cfg(unix)]
    #[test]
    fn a_recycled_pid_with_a_different_start_time_is_not_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("abito-kg-reuse-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let runtime = root.join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        let file = runtime.join("session.json");
        let me = std::process::id();
        let start = match crate::identity::proc_start(me) {
            Some(start) => start,
            // No readable start time here: the documented degrade, and there is nothing to compare against.
            None => {
                assert_eq!(crate::agentconn::engine_session_pid(&root), None, "no session file");
                eprintln!("skipped: this platform does not report process start times");
                return;
            }
        };
        let session = |proc_start: Option<&str>| match proc_start {
            Some(start) => format!(
                "{{\"protocol\":\"island-agent/1\",\"endpoint\":\"{}/p-abcdef/s\",\"token\":\"{}\",\"pid\":{me},\"procStart\":\"{start}\",\"startedAt\":1,\"ppid\":1}}",
                runtime.display(),
                "x".repeat(43)
            ),
            None => format!(
                "{{\"protocol\":\"island-agent/1\",\"endpoint\":\"{}/p-abcdef/s\",\"token\":\"{}\",\"pid\":{me},\"startedAt\":1}}",
                runtime.display(),
                "x".repeat(43)
            ),
        };
        let write = |body: String| {
            std::fs::write(&file, body).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
            crate::agentconn::engine_session_pid(&root)
        };
        // Control: the recorded start IS this process's start, so the live pid really is the session's owner.
        assert_eq!(write(session(Some(&start))), Some(me), "a matching start time is the same process");
        // A DIFFERENT start time under the same live pid: the number now names another process.
        let recycled = format!("{start}1");
        assert_eq!(write(session(Some(&recycled))), None, "a mismatched start time is a recycled pid, never the owner");
        // No recorded start (a session from before the key, or a platform that cannot read it): unchanged rule.
        assert_eq!(write(session(None)), Some(me), "without a recorded start the alive-is-owner rule stays");
        let _ = std::fs::remove_dir_all(&root);
    }
}

/// HU-069 T3 / rule 12: the chat host must work when the app is started from Finder / Explorer / a desktop launcher,
/// i.e. with NO Node on PATH and no shell setup, whenever Node lives where a version manager keeps it. The same test runs on Linux,
/// macOS and Windows CI (only the manager layout differs). The Node binary used is the runner's own, copied into the fake layout.
#[cfg(test)]
mod gui_launch_tests {
    use super::*;

    fn real_node() -> Option<PathBuf> {
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        std::env::split_paths(&std::env::var_os("PATH")?).filter(|d| d.is_absolute()).map(|d| d.join(name)).find(|p| p.is_file())
    }
    #[test]
    fn node_is_found_with_the_minimal_finder_explorer_environment() {
        let Some(real) = real_node() else {
            assert!(std::env::var_os("CI").is_none(), "CI has Node: this test must not skip silently");
            eprintln!("skipped: no node on PATH");
            return;
        };
        let root = std::env::temp_dir().join(format!("abito-gui-launch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        let empty_path = root.join("empty-path");
        let no_program_files = root.join("no-program-files");
        for d in [&home, &empty_path, &no_program_files] { std::fs::create_dir_all(d).unwrap(); }
        // The layout each OS's version manager really uses, with a Node newer than the minimum.
        let node_dir = if cfg!(windows) {
            home.join("AppData/Roaming/fnm/node-versions/v22.21.0/installation")
        } else {
            home.join(".nvm/versions/node/v26.13.0/bin")
        };
        std::fs::create_dir_all(&node_dir).unwrap();
        let node = node_dir.join(real.file_name().unwrap());
        std::fs::copy(&real, &node).unwrap();

        // The Finder/Explorer environment, built explicitly: no process-wide variable is touched (other tests read HOME in parallel).
        let finder = crate::nodefinder::Env { home: Some(home.clone()), app_data: Some(home.join("AppData/Roaming")),
            local_app_data: Some(home.join("AppData/Local")), program_files: Some(no_program_files.clone()), ..Default::default() };
        let found = discover_in("node", Some(empty_path.as_os_str()), Some(home.as_os_str()), &finder).expect("Node must be found without PATH");
        assert_eq!(std::fs::canonicalize(&found).unwrap(), std::fs::canonicalize(&node).unwrap());
        // K2-02 (S4): the old «Instalar Pi» npm-install half of this test is gone with piinstall/nodeinstall:
        // Koda ships its own Node and Pi; the app never runs npm.
        let _ = std::fs::remove_dir_all(&root);
    }
}

/// K2-02 (S1, S2): discovery is BUNDLED-FIRST. When the runtime folder Koda ships beside its
/// own executable exists and validates, ITS node and ITS pi win over anything on PATH, nvm,
/// Volta, Homebrew, %AppData%\npm; when it exists but is broken, startup fails closed instead
/// of silently using a system Node (that would make S2 untrue in a broken install); when it
/// is absent (dev builds, `cargo run`, tests) discovery is exactly what it was before.
#[cfg(test)]
mod bundled_runtime_tests {
    use super::*;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    const PI_CLI: &str = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
    const GENTLE_SHELL: &str = "node_modules/gentle-pi/bin/gentle-shell.mjs";

    struct Rt(PathBuf);
    impl Rt {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("abito-bundled-host-{}-{tag}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn dir(&self, rel: &str) -> PathBuf {
            let d = self.0.join(rel);
            fs::create_dir_all(&d).unwrap();
            d
        }
        fn exe(&self, rel: &str) -> PathBuf {
            self.dir(rel).join(if cfg!(windows) {
                "koda.exe"
            } else {
                "koda"
            })
        }
    }
    impl Drop for Rt {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// A valid runtime folder for THIS running OS (the discovery dispatch always uses
    /// `Os::current()`), with the engine shape the K2-05 build emits (Node, Pi and the
    /// Gentle Shell engine), and a rival node/pi installed on a fake PATH.
    fn bundled_with_rival(tag: &str) -> (Rt, PathBuf, PathBuf) {
        let root = Rt::new(tag);
        let exe = root.exe("app/bin");
        let runtime =
            crate::nodefinder::bundled_runtime_dir(&exe, crate::nodefinder::Os::current()).unwrap();
        fs::create_dir_all(&runtime).unwrap();
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node = runtime.join(node_name);
        fs::write(&node, b"node").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
        let cli = runtime.join(PI_CLI);
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        fs::write(&cli, b"cli").unwrap();
        let shell = runtime.join(GENTLE_SHELL);
        fs::create_dir_all(shell.parent().unwrap()).unwrap();
        fs::write(&shell, b"shell").unwrap();
        if !cfg!(windows) {
            for launcher in ["pi", "gentle-shell"] {
                let file = runtime.join(launcher);
                fs::write(&file, b"#!/bin/sh\n").unwrap();
                #[cfg(unix)]
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        fs::write(runtime.join("koda-runtime.json"),
            format!("{{\"target\":\"{}\",\"node\":\"22.23.4\",\"pi\":\"1.4.0\",\"piCli\":\"{PI_CLI}\",\"gentlePi\":\"4.3.0\",\"gentleShell\":\"{GENTLE_SHELL}\"}}", crate::nodefinder::current_runtime_target())).unwrap();
        // The rival install: a different node and pi, first on a fake session PATH.
        let rival = root.dir("rival/bin");
        for name in [node_name, "pi"] {
            let file = rival.join(name);
            fs::write(&file, b"rival").unwrap();
            #[cfg(unix)]
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        (root, exe, rival)
    }

    fn env_without_home() -> crate::nodefinder::Env {
        crate::nodefinder::Env::default()
    }

    #[test]
    fn a_valid_bundled_runtime_wins_over_any_node_or_pi_on_the_session_path() {
        let (_root, exe, rival) = bundled_with_rival("wins");
        let path = std::env::join_paths([&rival]).unwrap();
        for name in ["node", "pi"] {
            let found = discover_with_runtime(
                name,
                Some(path.as_os_str()),
                None,
                &env_without_home(),
                Some(&exe),
            )
            .expect(name);
            let expected = crate::nodefinder::bundled_runtime(
                &exe,
                crate::nodefinder::Os::current(),
                crate::nodefinder::current_runtime_target(),
            );
            match expected {
                crate::nodefinder::Bundled::Valid(rt) => {
                    assert_eq!(
                        found,
                        if name == "node" { rt.node } else { rt.pi },
                        "{name}"
                    );
                    assert!(
                        found.starts_with(&rt.dir),
                        "{name}: must come from the bundled runtime folder"
                    );
                }
                _ => panic!("the runtime we just wrote must validate"),
            }
            assert_ne!(
                found,
                rival.join(if cfg!(windows) && name == "node" {
                    "node.exe"
                } else {
                    name
                }),
                "{name}: never the rival on PATH"
            );
        }
    }

    #[test]
    fn a_broken_bundled_runtime_fails_closed_even_when_a_node_is_on_the_path() {
        let (_root, exe, rival) = bundled_with_rival("broken");
        // Break the manifest: the folder is present but names another OS's target.
        let runtime =
            crate::nodefinder::bundled_runtime_dir(&exe, crate::nodefinder::Os::current()).unwrap();
        fs::write(
            runtime.join("koda-runtime.json"),
            r#"{"target":"not-this-os","piCli":"x.js"}"#,
        )
        .unwrap();
        let path = std::env::join_paths([&rival]).unwrap();
        for name in ["node", "pi"] {
            assert_eq!(
                discover_with_runtime(
                    name,
                    Some(path.as_os_str()),
                    None,
                    &env_without_home(),
                    Some(&exe)
                ),
                Err(DiscoverError::BundledRuntimeInvalid),
                "{name}: a broken install must never silently fall back to a system Node (S2)"
            );
        }
    }

    #[test]
    fn with_no_bundled_runtime_discovery_is_exactly_what_it_was() {
        let root = Rt::new("absent");
        let exe = root.exe("app/bin");
        let rival = root.dir("rival/bin");
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        for name in [node_name, "pi"] {
            let file = rival.join(name);
            fs::write(&file, b"rival").unwrap();
            #[cfg(unix)]
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = std::env::join_paths([&rival]).unwrap();
        let found = discover_with_runtime(
            "node",
            Some(path.as_os_str()),
            None,
            &env_without_home(),
            Some(&exe),
        )
        .expect("previous behaviour: the session PATH is searched");
        assert_eq!(found, rival.join(node_name));
        // And with nothing on PATH, the historical fail-closed answer stands: only the
        // canonical locations may answer (the runner may legitimately have /usr/bin/node).
        let empty = root.dir("empty");
        match discover_with_runtime(
            "node",
            Some(empty.as_os_str()),
            None,
            &env_without_home(),
            Some(&exe),
        ) {
            Ok(found) => {
                let canonical = [
                    Path::new("/usr/local/bin/node"),
                    Path::new("/usr/bin/node"),
                    Path::new("/opt/homebrew/bin/node"),
                ];
                assert!(
                    canonical.contains(&found.as_path()),
                    "no bundled runtime: only the canonical fallback may answer, got {found:?}"
                );
            }
            Err(DiscoverError::Missing(_)) => {}
            Err(other) => panic!("previous behaviour: missing stays missing, got {other:?}"),
        }
    }

    #[test]
    fn the_bundled_runtime_answers_pi_even_without_any_pi_on_the_path() {
        // K2-05 (T2): the engine is the bundled Gentle Shell, resolved from the runtime next to the Node it runs on —
        // a valid runtime answers `pi` even when NOTHING named pi exists on the session PATH.
        let (_root, exe, rival) = bundled_with_rival("no-pi-path");
        let rival_pi = rival.join("pi");
        if rival_pi.exists() { fs::remove_file(&rival_pi).unwrap(); }
        let path = std::env::join_paths([&rival]).unwrap();
        let found = discover_with_runtime("pi", Some(path.as_os_str()), None, &env_without_home(), Some(&exe))
            .expect("the bundled runtime must answer pi without any pi on PATH");
        match crate::nodefinder::bundled_runtime(&exe, crate::nodefinder::Os::current(), crate::nodefinder::current_runtime_target()) {
            crate::nodefinder::Bundled::Valid(rt) => assert_eq!(found, rt.pi, "the runtime's own pi, not a PATH find"),
            _ => panic!("the runtime we just wrote must validate"),
        }
    }

    #[test]
    fn the_broken_runtime_is_its_own_startup_failure_code() {
        assert_eq!(
            StartupFailure::BundledRuntimeInvalid.code(),
            "bundled_runtime_invalid"
        );
    }
}

/// K3-09 M6a (human/coordinator decision): Koda NEVER starts a daemon of its own any more. The engine (jesscore) is a
/// service; without it the app says «Sin motor» and offers «Reintentar», and nothing is spawned in its place. These are
/// SOURCE guards: the compiler already breaks every caller of the deleted `start()`, and these catch the one thing a
/// signature cannot — a NEW hand-written spawn of the vendored daemon written inline.
#[cfg(test)]
mod no_own_spawn_tests {
    /// CODE only: a comment may name what it documents, a statement may not. Without this the guard would match the very
    /// doc comments that explain WHY the spawn is gone.
    fn code_of(name: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(name);
        std::fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("{name} must be readable"))
            .lines()
            .filter(|line| { let text = line.trim_start(); !(text.starts_with("//") || text.starts_with('*')) })
            .collect::<Vec<_>>()
            .join("\n")
    }
    /// Assembled at run time on purpose: written whole, these literals would make this module fail its own guard.
    fn needle(parts: &[&str]) -> String { parts.concat() }

    /// The four files the spawn lived in. Anything that names the vendored daemon, its CLI, the slot that kept the child
    /// or the spawn-failure channel it reported on means the fallback came back (M6a mutation: a new inline
    /// `Command::new(node)` with the daemon's CLI compiles perfectly).
    #[test]
    fn nothing_in_the_host_starts_the_vendored_daemon() {
        let needles = [
            needle(&["desktop", "-daemon"]),
            needle(&["cli", ".cjs"]),
            needle(&["Host", "Slot"]),
            needle(&["installed_daemon", "_cli"]),
            needle(&["startup", "_failed("]),
            needle(&["skip_own", "_daemon"]),
            needle(&["SENTINEL", "_FLAG"]),
            needle(&["host", "-sentinel"]),
        ];
        for name in ["main.rs", "settingshost.rs", "daemonhost.rs", "phonehost.rs"] {
            let text = code_of(name);
            for needle in &needles {
                assert!(!text.contains(needle.as_str()), "{name} still carries {needle}: Koda must never start its own daemon (M6a)");
            }
        }
    }
    /// A spawn failure used to reach the page as `last_error.code` (`pi_missing`, `node_missing`, …). With no spawn there is
    /// nothing to fail: the only honest state left is the engine-absent one the connection reports. The TYPE survives
    /// (`AgentConn::startup_failed` / `ClientState::note_startup_failure` still name it, in files M6a does not touch) but NO
    /// caller may paint a failure any more, so a previously-spawn-failure fixture can only land on «Sin motor».
    #[test]
    fn a_previous_spawn_failure_can_no_longer_reach_the_view() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        for entry in std::fs::read_dir(dir).expect("src dir") {
            let path = entry.expect("entry").path();
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
            if !name.ends_with(".rs") { continue }
            let text = std::fs::read_to_string(&path).expect("read");
            let code: String = text.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
            if code.contains(needle(&[".startup", "_failed("]).as_str()) { offenders.push(name) }
        }
        assert!(offenders.is_empty(), "nothing may paint a spawn failure any more, found in: {offenders:?}");
    }
}
