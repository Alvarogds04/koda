//! K3-09 M6b-2a — retiring Koda's OWN old agent-hook artifacts.
//!
//! The engine now installs the agent-notice hooks of five clients, but it does not know the two files Koda 0.2 used to
//! write itself (`apps/desktop-daemon/src/agent-hooks.cjs`): `~/.copilot/hooks/koda-island.json` and
//! `~/.config/opencode/plugins/koda-island.js`. Left in place after the engine's install they would be a second, dead
//! hook. This module removes each of them ONCE, and only when the file is really ours.
//!
//! The rule is narrow on purpose — a delete outside the project is the riskiest thing in this unit:
//! - it runs only after the engine answered `hooks_install` with `ok:true` for `copilot-cli` (resp. `opencode`), never
//!   after a failure, a `plan_changed` or a plain preview ([`claim`]);
//! - the target must be a REGULAR file (lstat + `O_NOFOLLOW`, never a symlink, never a directory), owned by our uid,
//!   at most 64 KiB, and its content must carry Koda's marker (`koda-island-hooks/1` or the 0.1 `abito-island-hooks/1`)
//!   exactly as `agent-hooks.cjs` decides it: anywhere in a `.json`, in the first two lines of a script;
//! - anything else is left byte-for-byte alone and reported as a closed [`Outcome`]; a missing file is `absent`, not an
//!   error, and the engine's own new `abito-island*` files are never touched.
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Koda 0.2's own marker (the first line of every artifact Koda wrote).
pub const MARKER: &str = "koda-island-hooks/1";
/// Koda 0.1's marker: still ours, so a 0.1 artifact is retired instead of being left behind (as in `agent-hooks.cjs`).
pub const LEGACY_MARKER: &str = "abito-island-hooks/1";
/// The most we will ever read of somebody else's file: a hook artifact is a few KiB.
const MAX_BYTES: u64 = 64 * 1024;

/// The two clients Koda wrote an old artifact for: the only clients [`claim`] can ever retire.
pub const RETIRE_IDS: [&str; 2] = ["copilot-cli", "opencode"];

/// The one old artifact Koda wrote for `client`, relative to the home. `None` for a client Koda never wrote one for
/// (`gemini-cli`'s old hooks live in a directory the engine's plan owns, and `amp`/`cursor` are not ours to clean up
/// here), so nothing but these two exact paths can ever be deleted.
pub fn old_artifact(client: &str) -> Option<&'static str> {
    match client {
        "copilot-cli" => Some(".copilot/hooks/koda-island.json"),
        "opencode" => Some(".config/opencode/plugins/koda-island.js"),
        _ => None,
    }
}

/// What happened to one old artifact. A closed set: the host logs it, never a path or an engine string.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// It was ours and it is gone.
    Removed,
    /// It is not ours (no marker, a symlink, a directory, another owner, too big): untouched.
    KeptForeign,
    /// There is no file there. Not an error.
    Absent,
    /// It looked like ours but could not be read or deleted. Untouched.
    Failed,
}

impl Outcome {
    pub fn code(self) -> &'static str {
        match self {
            Outcome::Removed => "removed",
            Outcome::KeptForeign => "kept_foreign",
            Outcome::Absent => "absent",
            Outcome::Failed => "failed",
        }
    }
}

/// The client whose successful install still owes a retirement, or `None`. `view` is the folded state
/// (`hooks_action`), and `seen` is the verdict counter (`n`) the host already acted on, so ONE `ok:true` retires at
/// most once — a re-emitted view, a reconnect or a second read never deletes anything again.
pub fn claim(view: &Value, seen: &mut Option<u64>) -> Option<&'static str> {
    let Some(action) = view.get("hooks_action").filter(|a| a.is_object()) else {
        // no verdict on this connection (yet, or any more): its counter starts over, so a NEW connection's first
        // verdict retires again even when it happens to carry the same `n` as the old one.
        *seen = None;
        return None;
    };
    let client = action.get("clientId").and_then(Value::as_str).and_then(|c| RETIRE_IDS.iter().copied().find(|k| *k == c))?;
    // only a SUCCESSFUL INSTALL: a removal has nothing to retire, and a failure (any closed code, `plan_changed`
    // included) means the engine wrote nothing, so Koda's old file must stay where it is.
    if action.get("action").and_then(Value::as_str) != Some("install")
        || action.get("ok").and_then(Value::as_bool) != Some(true)
    {
        return None;
    }
    let n = action.get("n").and_then(Value::as_u64).filter(|n| *n > 0)?;
    if *seen == Some(n) {
        return None;
    }
    *seen = Some(n);
    Some(client)
}

/// Retire, for `client`, the ONE old Koda artifact under `home`. Best-effort: every answer is a closed [`Outcome`].
pub fn retire_old_koda_hook_files(home: &Path, client: &str) -> Option<Outcome> {
    let rel = old_artifact(client)?;
    Some(retire(&home.join(rel)))
}

/// [`retire_old_koda_hook_files`] against the process's own home. `None` when there is no absolute home to look in
/// (nothing is guessed and nothing is deleted) or when the client has no old artifact of ours.
pub fn retire_now(client: &str) -> Option<Outcome> {
    retire_old_koda_hook_files(&home()?, client)
}

/// The home the engine wrote to: `HOME`, or `USERPROFILE` on Windows. Only an absolute path is used, so a relative
/// value can never resolve against whatever the app's working directory happens to be.
fn home() -> Option<PathBuf> {
    let raw = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    let path = PathBuf::from(raw);
    path.is_absolute().then_some(path)
}

fn retire(path: &Path) -> Outcome {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Outcome::Absent,
        Err(_) => return Outcome::Failed,
    };
    // a symlink is never followed and a directory is never removed: both are somebody else's.
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_BYTES || !owned_by_us(&meta) {
        return Outcome::KeptForeign;
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        // O_NOFOLLOW closes the swap-a-symlink-in-after-the-lstat window at the open itself.
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let Ok(file) = options.open(path) else { return Outcome::Failed };
    let Ok(opened) = file.metadata() else { return Outcome::Failed };
    if !opened.is_file() || opened.len() > MAX_BYTES || !same_file(&opened, &meta) || !owned_by_us(&opened) {
        return Outcome::KeptForeign;
    }
    let mut bytes: Vec<u8> = Vec::new();
    if file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_err() {
        return Outcome::Failed;
    }
    if bytes.len() as u64 > MAX_BYTES || !carries_marker(&bytes, path) {
        return Outcome::KeptForeign;
    }
    match std::fs::remove_file(path) {
        Ok(()) => Outcome::Removed,
        Err(_) => Outcome::Failed,
    }
}

/// `agent-hooks.cjs`'s `isOurs`: a `.json` artifact carries the marker anywhere; a script carries it in its first two
/// lines (a file whose body merely mentions the marker is not ours).
fn carries_marker(bytes: &[u8], path: &Path) -> bool {
    let text = String::from_utf8_lossy(bytes);
    let has = |s: &str| s.contains(MARKER) || s.contains(LEGACY_MARKER);
    match path.extension().and_then(|e| e.to_str()) {
        Some("json") => has(&text),
        _ => text.lines().take(2).any(has),
    }
}

/// Is this file ours to delete? On Unix, our effective uid; elsewhere the home is already the user's (documented).
#[cfg(unix)]
fn owned_by_us(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: geteuid has no preconditions and touches no memory of ours.
    meta.uid() == unsafe { libc::geteuid() }
}
#[cfg(not(unix))]
fn owned_by_us(_meta: &std::fs::Metadata) -> bool {
    true
}

/// The opened handle must be the same inode the lstat saw (a swap between the two reads is not ours).
#[cfg(unix)]
fn same_file(opened: &std::fs::Metadata, stat: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    opened.dev() == stat.dev() && opened.ino() == stat.ino()
}
#[cfg(not(unix))]
fn same_file(_opened: &std::fs::Metadata, _stat: &std::fs::Metadata) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const COPILOT: &str = ".copilot/hooks/koda-island.json";
    const OPENCODE: &str = ".config/opencode/plugins/koda-island.js";

    /// A private fixture home (0700 at creation, one DirBuilder call) that removes itself even when an assertion
    /// panics: a failing run leaves no fixture behind.
    struct Home(PathBuf);
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn home(tag: &str) -> Home {
        use std::sync::atomic::{AtomicU64, Ordering};
        static N: AtomicU64 = AtomicU64::new(0);
        let base = std::env::temp_dir().canonicalize().expect("canonical temp dir");
        let dir = base.join(format!("koda-hooksretire-{}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst), tag));
        let _ = std::fs::remove_dir_all(&dir);
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir).expect("private fixture home");
        Home(dir)
    }
    /// A fixture file created private and exclusively (never over an existing one).
    fn write(home: &Path, rel: &str, body: &[u8]) -> PathBuf {
        let path = home.join(rel);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("fixture parents");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).expect("exclusive fixture file");
        file.write_all(body).expect("fixture bytes");
        file.sync_all().expect("fixture bytes on disk");
        path
    }
    fn copilot_body() -> String {
        format!("{{\"version\":1,\"hooks\":{{\"sessionStart\":[{{\"env\":{{\"KODA_ISLAND_HOOKS\":\"{MARKER}\"}}}}]}}}}\n")
    }
    fn opencode_body() -> String {
        format!("// {MARKER} opencode plugin — generated by the Koda island daemon.\nexport const KodaIsland = async () => ({{}})\n")
    }
    fn legacy_opencode_body() -> String {
        format!("// {LEGACY_MARKER} opencode plugin — generated by the Abito island daemon.\nexport const AbitoIsland = async () => ({{}})\n")
    }

    #[test]
    fn an_artifact_of_ours_is_removed_for_both_clients() {
        let h = home("ours");
        let copilot = write(&h.0, COPILOT, copilot_body().as_bytes());
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Removed));
        assert!(!copilot.exists(), "our own copilot artifact is gone");
        let opencode = write(&h.0, OPENCODE, opencode_body().as_bytes());
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::Removed));
        assert!(!opencode.exists());
        // the 0.1 name is ours too (same rule as agent-hooks.cjs)
        let legacy = write(&h.0, OPENCODE, legacy_opencode_body().as_bytes());
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::Removed));
        assert!(!legacy.exists());
    }

    #[test]
    fn a_file_without_our_marker_is_left_exactly_as_it_was() {
        let h = home("foreign");
        let body = "{\"version\":1,\"hooks\":{\"sessionStart\":[{\"type\":\"command\",\"exec\":\"/usr/bin/node\"}]}}\n";
        let copilot = write(&h.0, COPILOT, body.as_bytes());
        let script = write(&h.0, OPENCODE, b"// somebody else's plugin\nexport default async () => ({})\n");
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::KeptForeign));
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert_eq!(std::fs::read_to_string(&copilot).unwrap(), body, "byte-for-byte untouched");
        assert!(script.exists(), "a foreign script stays");
        // a marker that only appears deep in the body of a SCRIPT is not ours (the json rule is wider, by design)
        std::fs::remove_file(&script).unwrap();
        let deep = write(&h.0, OPENCODE, format!("// other tool\n// other tool\nexport const x = \"{MARKER}\"\n").as_bytes());
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert!(deep.exists());
    }

    #[test]
    fn a_symlink_a_directory_and_an_oversized_file_are_never_touched() {
        let h = home("unsafe");
        // a symlink pointing at OUR marker file: the link is not deleted and the target is not deleted either
        let target = write(&h.0, "outside/target.json", copilot_body().as_bytes());
        let link = h.0.join(COPILOT);
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).expect("fixture symlink");
        #[cfg(not(unix))]
        std::os::windows::fs::symlink_file(&target, &link).expect("fixture symlink");
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::KeptForeign));
        assert!(link.symlink_metadata().is_ok(), "the symlink is untouched");
        assert!(target.exists(), "and its target was never followed");
        // a directory where the artifact should be
        let opencode = h.0.join(OPENCODE);
        std::fs::create_dir_all(&opencode).unwrap();
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert!(opencode.is_dir(), "a directory is never removed");
        // larger than the cap, marker and all
        std::fs::remove_dir_all(&opencode).unwrap();
        let mut big = copilot_body().into_bytes();
        big.resize(MAX_BYTES as usize + 1, b' ');
        let oversized = write(&h.0, OPENCODE, &big);
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert!(oversized.exists(), "an oversized file is not ours to delete");
        // the engine's own new names are never targets: with our symlink still in the way, the old path is only ever
        // read, and `.copilot/hooks/abito-island.json` — the engine's own artifact — is never the path looked at.
        let engine = write(&h.0, ".copilot/hooks/abito-island.json", copilot_body().as_bytes());
        assert_ne!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Removed), "the engine's file is never our target");
        assert!(engine.exists(), "the engine's own artifact is not Koda's to delete");
        assert_eq!(old_artifact("copilot-cli"), Some(COPILOT), "exactly one path per client, and it is ours");
    }

    #[test]
    fn an_absent_artifact_is_not_an_error_and_a_client_without_one_is_skipped() {
        let h = home("absent");
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Absent));
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::Absent));
        assert_eq!(Outcome::Absent.code(), "absent");
        for client in ["gemini-cli", "amp", "cursor", "claude-code", "codex", "statusline", "pi", ""] {
            assert_eq!(old_artifact(client), None, "{client} has no old artifact of ours");
            assert_eq!(retire_old_koda_hook_files(&h.0, client), None, "{client}");
        }
    }

    #[test]
    fn claim_runs_once_per_verdict_and_only_after_a_successful_install() {
        let mut seen = None;
        let ok = |client: &str, action: &str, ok: bool, code: Value, n: u64| {
            serde_json::json!({"hooks_action": {"clientId": client, "action": action, "ok": ok, "code": code, "n": n, "plan": null}})
        };
        let install_ok = ok("copilot-cli", "install", true, Value::Null, 1);
        assert_eq!(claim(&install_ok, &mut seen), Some("copilot-cli"));
        assert_eq!(claim(&install_ok, &mut seen), None, "one verdict never retires twice (a re-emitted view deletes nothing)");
        // a removal retires nothing: the engine is taking hooks OUT
        assert_eq!(claim(&ok("opencode", "remove", true, Value::Null, 2), &mut seen), None);
        // every failure code of the closed set retires nothing, `plan_changed` (nothing was written) included
        for (i, code) in ["bad_request", "plan_changed", "foreign_file", "unsafe_target", "unexpected_content", "unsupported_platform",
                          "write_failed", "busy", "unavailable", "failed"].iter().enumerate() {
            let v = ok("opencode", "install", false, serde_json::json!(code), i as u64 + 3);
            assert_eq!(claim(&v, &mut seen), None, "{code}");
        }
        // a later successful install DOES retire, and each of the two clients is claimed on its own verdict
        assert_eq!(claim(&ok("opencode", "install", true, Value::Null, 20), &mut seen), Some("opencode"));
        assert_eq!(claim(&ok("copilot-cli", "install", true, Value::Null, 21), &mut seen), Some("copilot-cli"));
        // a client with no old artifact of ours is never claimed, and never advances the counter
        for client in ["gemini-cli", "amp", "cursor", "pi", "claude-code"] {
            let v = ok(client, "install", true, Value::Null, 30);
            assert_eq!(claim(&v, &mut seen), None, "{client}");
        }
        assert_eq!(seen, Some(21), "only a client we can actually retire advances the marker");
        // a NEW connection starts its counter over: the same `n` must be able to retire again
        assert_eq!(claim(&ok("copilot-cli", "install", true, Value::Null, 40), &mut seen), Some("copilot-cli"));
        assert_eq!(claim(&serde_json::json!({"hooks_action": null}), &mut seen), None);
        assert_eq!(seen, None, "a view without a verdict clears the marker");
        assert_eq!(claim(&ok("copilot-cli", "install", true, Value::Null, 1), &mut seen), Some("copilot-cli"));
        // a verdict without its counter is not claimable (and, being an object, does not clear the marker)
        assert_eq!(seen, Some(1));
        assert_eq!(claim(&serde_json::json!({"hooks_action": {"clientId": "opencode", "action": "install", "ok": true}}), &mut seen), None);
        assert_eq!(seen, Some(1), "an unusable verdict changes nothing");
        // malformed verdicts claim nothing (and, being non-objects, only clear the marker)
        for bad in [serde_json::json!({}), serde_json::json!({"hooks_action": "ok"})] {
            assert_eq!(claim(&bad, &mut seen), None, "{bad}");
        }
        assert_eq!(seen, None);
    }
}
