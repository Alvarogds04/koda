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

/// R1-003: which clients THIS host has a `hooks_install` ask in flight for (one slot per client of the closed five,
/// [`crate::agentclient::HOOK_ACTION_IDS`]) plus the verdict counter already retired for. The engine also broadcasts
/// an `ok:true` install verdict when ANOTHER client of its own installs something, so a verdict alone proves nothing:
/// [`claim`] needs the slot, which only a frame that left this host's own socket can have set.
#[derive(Default)]
pub struct Pending {
    asked: [bool; crate::agentclient::HOOK_ACTION_IDS.len()],
    seen: Option<u64>,
}

impl Pending {
    pub const fn new() -> Pending {
        Pending { asked: [false; crate::agentclient::HOOK_ACTION_IDS.len()], seen: None }
    }
    /// Record OUR ask just before it leaves the socket; false for a client we may not ask for.
    pub fn begin(&mut self, client: &str) -> bool {
        slot(client).map(|i| self.asked[i] = true).is_some()
    }
    pub fn cancel(&mut self, client: &str) {
        if let Some(i) = slot(client) {
            self.asked[i] = false;
        }
    }
    fn take(&mut self, client: &str) -> bool {
        slot(client).is_some_and(|i| std::mem::replace(&mut self.asked[i], false))
    }
}

fn slot(client: &str) -> Option<usize> {
    crate::agentclient::HOOK_ACTION_IDS.iter().position(|k| *k == client)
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
    /// This platform has no dir-fd walk (no `openat`): nothing was looked at and nothing was deleted.
    Unsupported,
}

impl Outcome {
    pub fn code(self) -> &'static str {
        match self {
            Outcome::Removed => "removed",
            Outcome::KeptForeign => "kept_foreign",
            Outcome::Absent => "absent",
            Outcome::Failed => "failed",
            Outcome::Unsupported => "unsupported",
        }
    }
}

/// Correlate the engine's verdict with an ask of OURS and say whose old artifact to retire. A verdict with no ask of ours
/// behind it is somebody else's broadcast: it retires nothing, whatever it says.
pub fn claim(view: &Value, pending: &mut Pending) -> Option<&'static str> {
    // A connection that is not up (yet, or any more) answers no ask of ours: every marker goes with its counter, so a
    // NEW connection must record its own ask and can never inherit an old one's.
    if view.get("connection").and_then(Value::as_str) != Some("connected") {
        *pending = Pending::new();
        return None;
    }
    let Some(action) = view.get("hooks_action").filter(|a| a.is_object()) else {
        pending.seen = None;
        return None;
    };
    let client = action.get("clientId").and_then(Value::as_str).filter(|c| slot(c).is_some())?;
    // only a SUCCESSFUL INSTALL: a removal has nothing to retire, and it answers no install of ours.
    if action.get("action").and_then(Value::as_str) != Some("install") {
        return None;
    }
    // THE correlation (R1-003/R3-001): no slot, no action — and taking it is what makes ONE ask retire at most once.
    if !pending.take(client) {
        return None;
    }
    // a failure (any closed code, `plan_changed` included) means the engine wrote nothing, so Koda's old file must stay.
    if action.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let client = RETIRE_IDS.iter().copied().find(|k| *k == client)?;
    let n = action.get("n").and_then(Value::as_u64).filter(|n| *n > 0)?;
    if pending.seen == Some(n) {
        return None;
    }
    pending.seen = Some(n);
    Some(client)
}

/// Retire, for `client`, the ONE old Koda artifact under `home`. Best-effort: every answer is a closed [`Outcome`].
pub fn retire_old_koda_hook_files(home: &Path, client: &str) -> Option<Outcome> {
    Some(retire(home, old_artifact(client)?))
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

/// Walk `rel` from `home` one component at a time, each `openat(O_DIRECTORY|O_NOFOLLOW)` from its parent's descriptor,
/// so a symlinked parent below the home stops the walk (`kept_foreign`) instead of being followed. Only `home` itself may
/// be a symlink: exactly ONE `canonicalize`, for the top directory.
#[cfg(unix)]
fn retire(home: &Path, rel: &'static str) -> Outcome {
    let top = match std::fs::canonicalize(home) {
        Ok(top) => top,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Outcome::Absent,
        Err(_) => return Outcome::Failed,
    };
    let Some((dirs, name)) = rel.rsplit_once('/') else { return Outcome::Failed };
    let mut dir = match open_at(None, top.as_os_str(), libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) {
        Ok(dir) => dir,
        Err(error) => return reached(error),
    };
    for part in dirs.split('/') {
        if !owned_by_us(&dir) {
            return Outcome::KeptForeign;
        }
        dir = match open_at(Some(&dir), std::ffi::OsStr::new(part), libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) {
            Ok(next) => next,
            Err(error) => return reached(error),
        };
    }
    if !owned_by_us(&dir) {
        return Outcome::KeptForeign;
    }
    take(&dir, name, &top.join(rel))
}

#[cfg(not(unix))]
fn retire(_home: &Path, _rel: &'static str) -> Outcome {
    Outcome::Unsupported
}

/// `openat` (or `open` for the home); the caller passes the flags. The error is the raw `errno`, so the walk can answer
/// with the right closed outcome.
#[cfg(unix)]
fn open_at(parent: Option<&std::fs::File>, name: &std::ffi::OsStr, flags: i32) -> Result<std::fs::File, i32> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    let Ok(name) = std::ffi::CString::new(name.as_bytes()) else { return Err(libc::EINVAL) };
    // SAFETY: a valid C string, a directory descriptor we hold (or AT_FDCWD) and open flags are openat's only inputs,
    // and the descriptor returned is a fresh one nothing else owns.
    let fd = match parent {
        Some(dir) => unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags) },
        None => unsafe { libc::open(name.as_ptr(), flags) },
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(libc::EIO));
    }
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

/// `ELOOP`/`ENOTDIR` is somebody else's tree, `ENOENT` is `absent`, anything else is a failure. Nothing is created,
/// followed or deleted on any of these paths.
#[cfg(unix)]
fn reached(error: i32) -> Outcome {
    match error {
        libc::ENOENT => Outcome::Absent,
        libc::ELOOP | libc::ENOTDIR => Outcome::KeptForeign,
        _ => Outcome::Failed,
    }
}

/// Verify the file on an opened handle, TAKE the entry with an atomic no-replace rename to a private unique name, and
/// `unlinkat` that name only when it holds the very dev+inode verified a moment before. A mismatch is somebody else's
/// file we grabbed: it is put back without clobbering and NOTHING is deleted. Residual: a foreign file may sit under the
/// private name for microseconds, and a crash there leaves a harmless `.koda-retire-*` — never a deleted file.
#[cfg(unix)]
fn take(dir: &std::fs::File, name: &str, at: &Path) -> Outcome {
    use std::os::fd::AsRawFd;
    let file = match open_at(Some(dir), std::ffi::OsStr::new(name), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC) {
        Ok(file) => file,
        Err(error) => return reached(error),
    };
    let Ok(meta) = file.metadata() else { return Outcome::Failed };
    if !meta.is_file() || meta.len() > MAX_BYTES || !owned_by_us(&file) {
        return Outcome::KeptForeign;
    }
    let mut bytes: Vec<u8> = Vec::new();
    if file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_err() {
        return Outcome::Failed;
    }
    if !carries_marker(&bytes, Path::new(name)) {
        return Outcome::KeptForeign;
    }
    run_seam(at, Stage::Verified);
    let dirfd = dir.as_raw_fd();
    let tomb = tombstone_name();
    if !rename_no_replace(dirfd, name, &tomb) {
        return Outcome::Failed;
    }
    run_seam(at, Stage::Taken);
    let taken = open_at(Some(dir), std::ffi::OsStr::new(&tomb), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC);
    if taken.is_ok_and(|file| is_verified(&file, &meta, name)) {
        let Ok(tomb) = std::ffi::CString::new(tomb.as_str()) else { return Outcome::Failed };
        // SAFETY: the C string of the private name we just took, and a directory descriptor we hold.
        return if unsafe { libc::unlinkat(dirfd, tomb.as_ptr(), 0) } == 0 { Outcome::Removed } else { Outcome::Failed };
    }
    if rename_no_replace(dirfd, &tomb, name) {
        return Outcome::KeptForeign;
    }
    Outcome::Failed
}

/// The very file that was verified: same dev+inode, still ours, marker re-read on this very handle (a swap is caught by
/// the inode, an in-place rewrite by the marker).
#[cfg(unix)]
fn is_verified(file: &std::fs::File, meta: &std::fs::Metadata, name: &str) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(now) = file.metadata() else { return false };
    if now.dev() != meta.dev() || now.ino() != meta.ino() || now.uid() != meta.uid() || !now.is_file() {
        return false;
    }
    let mut bytes: Vec<u8> = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_ok() && bytes.len() as u64 <= MAX_BYTES && carries_marker(&bytes, Path::new(name))
}

/// A private name nobody else uses, in the SAME directory: `<pid>-<nanos>-<counter>` makes it ours alone.
#[cfg(unix)]
fn tombstone_name() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!(".koda-retire-{}-{}-{}", std::process::id(), nanos, N.fetch_add(1, Ordering::SeqCst))
}

/// A rename that REFUSES to clobber (`RENAME_NOREPLACE` on Linux, `RENAME_EXCL` on macOS). `false` means it did not
/// happen, so the caller touches nothing; a target without the no-replace variant deletes nothing at all.
#[cfg(target_os = "macos")]
fn rename_no_replace(dirfd: std::os::fd::RawFd, from: &str, to: &str) -> bool {
    let (Ok(from), Ok(to)) = (std::ffi::CString::new(from), std::ffi::CString::new(to)) else { return false };
    // SAFETY: two valid C strings and the directory descriptor they are relative to; RENAME_EXCL never overwrites.
    unsafe { libc::renameatx_np(dirfd, from.as_ptr(), dirfd, to.as_ptr(), libc::RENAME_EXCL) == 0 }
}
#[cfg(target_os = "linux")]
fn rename_no_replace(dirfd: std::os::fd::RawFd, from: &str, to: &str) -> bool {
    let (Ok(from), Ok(to)) = (std::ffi::CString::new(from), std::ffi::CString::new(to)) else { return false };
    // SAFETY: `renameat2` is not in libc's portable surface, so it goes through `syscall` with two valid C strings, a
    // directory descriptor we hold and the documented RENAME_NOREPLACE flag (which never overwrites).
    unsafe { libc::syscall(libc::SYS_renameat2, dirfd, from.as_ptr(), dirfd, to.as_ptr(), libc::RENAME_NOREPLACE) == 0 }
}
#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
fn rename_no_replace(_dirfd: std::os::fd::RawFd, _from: &str, _to: &str) -> bool {
    false
}

/// TEST SEAM: the windows a replacement needs — `Verified` after the check and before the take, `Taken` after the take
/// and before the tombstone is checked. Armed only by a test, for one exact path.
#[derive(Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(test), allow(dead_code))]
enum Stage {
    Verified,
    Taken,
}
#[cfg(test)]
static SEAM: std::sync::Mutex<Vec<(PathBuf, Stage, std::sync::Arc<dyn Fn() + Send + Sync>)>> = std::sync::Mutex::new(Vec::new());

#[cfg(test)]
fn run_seam(at: &Path, stage: Stage) {
    let armed: Vec<std::sync::Arc<dyn Fn() + Send + Sync>> = SEAM
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .filter(|(path, at_stage, _)| path == at && *at_stage == stage)
        .map(|(_, _, f)| f.clone())
        .collect();
    for f in armed {
        f();
    }
}
#[cfg(not(test))]
fn run_seam(_at: &Path, _stage: Stage) {}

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

/// Ours? Our effective uid, and (with the open flags) a directory.
#[cfg(unix)]
fn owned_by_us(file: &std::fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: geteuid has no preconditions and touches no memory of ours.
    file.metadata().is_ok_and(|meta| meta.uid() == unsafe { libc::geteuid() })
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
    /// The seam is process-wide, so the tests that arm it take this lock: at most one of them at a time.
    static SEAM_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn seam_lock() -> std::sync::MutexGuard<'static, ()> {
        SEAM_LOCK.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// A seam armed for one exact path and stage, cleared when the test ends so no other test can see it.
    struct Armed;
    impl Drop for Armed {
        fn drop(&mut self) {
            SEAM.lock().unwrap_or_else(|p| p.into_inner()).clear();
        }
    }
    fn seam(at: &Path, stage: Stage, f: impl Fn() + Send + Sync + 'static) -> Armed {
        SEAM.lock().unwrap_or_else(|p| p.into_inner()).push((at.to_path_buf(), stage, std::sync::Arc::new(f)));
        Armed
    }
    /// What an editor or a sync client does: another file appears atomically at `path`.
    fn swap_in(path: &Path, body: &[u8]) {
        let scratch = path.with_extension("swapped");
        let _ = std::fs::remove_file(&scratch);
        write(path.parent().expect("parent"), scratch.file_name().unwrap().to_str().expect("name"), body);
        std::fs::rename(&scratch, path).expect("atomic swap");
    }
    /// The private `.koda-retire-*` names left in `dir`: zero unless a blocked put-back (or a crash) kept one.
    fn tombstones(dir: &Path) -> usize {
        std::fs::read_dir(dir)
            .map(|entries| entries.filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().starts_with(".koda-retire-")).count())
            .unwrap_or(0)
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
        assert_eq!(tombstones(copilot.parent().expect("dir")), 0, "and no private name is left behind");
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

    #[cfg(unix)]
    #[test]
    fn a_symlinked_parent_or_grandparent_below_the_home_is_never_followed() {
        // R1-001: `~/.config/opencode` (or `.config` itself) linked into a shared dotfiles tree. A directory owned by
        // ANOTHER uid is the same rule through the fstat check, and is NOT testable here: that needs root.
        let h = home("symlink-parents");
        let real = write(&h.0, "shared/opencode/plugins/koda-island.js", opencode_body().as_bytes());
        std::fs::create_dir_all(h.0.join(".config")).expect("fixture .config");
        std::os::unix::fs::symlink(h.0.join("shared/opencode"), h.0.join(".config/opencode")).expect("fixture symlink");
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert_eq!(std::fs::read_to_string(&real).unwrap(), opencode_body(), "the file behind the linked parent is untouched");
        std::fs::remove_dir_all(h.0.join(".config")).expect("fixture reset");
        std::os::unix::fs::symlink(h.0.join("shared"), h.0.join(".config")).expect("fixture grandparent symlink");
        assert_eq!(retire_old_koda_hook_files(&h.0, "opencode"), Some(Outcome::KeptForeign));
        assert!(real.exists(), "and the file behind the linked grandparent too");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_swapped_in_while_we_verified_it_is_put_back_and_never_deleted() {
        let _serial = seam_lock();
        // R1-002: the verified handle is not the delete target, so what an editor wrote in that window survives.
        let h = home("swap");
        let at = write(&h.0, COPILOT, copilot_body().as_bytes());
        let shared = at.clone();
        let _armed = seam(&at, Stage::Verified, move || swap_in(&shared, b"{\"hooks\":{}}\n"));
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::KeptForeign));
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "{\"hooks\":{}}\n", "the foreign file is back under its name, byte for byte");
        assert_eq!(tombstones(at.parent().expect("dir")), 0, "and nothing is left under a private name");
    }

    #[cfg(unix)]
    #[test]
    fn a_marked_copy_put_in_place_of_our_file_is_kept_because_it_is_another_inode() {
        let _serial = seam_lock();
        let h = home("copy");
        let at = write(&h.0, COPILOT, copilot_body().as_bytes());
        let shared = at.clone();
        let body = copilot_body();
        let _armed = seam(&at, Stage::Verified, move || swap_in(&shared, body.as_bytes()));
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::KeptForeign));
        assert_eq!(std::fs::read_to_string(&at).unwrap(), copilot_body(), "the marker is the same, the inode is not: not ours");
        assert_eq!(tombstones(at.parent().expect("dir")), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_swapped_in_while_we_verified_it_is_put_back_with_its_target_untouched() {
        let _serial = seam_lock();
        let h = home("swap-link");
        let at = write(&h.0, COPILOT, copilot_body().as_bytes());
        let target = write(&h.0, "elsewhere/real.json", copilot_body().as_bytes());
        let (link, target_at) = (at.clone(), target.clone());
        let _armed = seam(&at, Stage::Verified, move || {
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(&target_at, &link).expect("swapped symlink");
        });
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::KeptForeign));
        assert!(at.symlink_metadata().unwrap().file_type().is_symlink(), "the link itself was put back, never deleted");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), copilot_body(), "and its target was never touched");
    }

    #[cfg(unix)]
    #[test]
    fn a_grab_that_cannot_be_given_back_fails_and_keeps_the_private_name() {
        let _serial = seam_lock();
        let h = home("putback");
        let at = write(&h.0, COPILOT, copilot_body().as_bytes());
        let (first, second) = (at.clone(), at.clone());
        let _a = seam(&at, Stage::Verified, move || swap_in(&first, b"{\"foreign\":true}\n"));
        let _b = seam(&at, Stage::Taken, move || swap_in(&second, b"{\"mine\":true}\n"));
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Failed));
        assert_eq!(std::fs::read_to_string(&at).unwrap(), "{\"mine\":true}\n", "the new file is untouched");
        assert_eq!(tombstones(at.parent().expect("dir")), 1, "the file we grabbed is kept under our private name, never deleted");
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

    fn hit(client: &str, n: u64) -> Value {
        serde_json::json!({"connection": "connected", "hooks_action": {"clientId": client, "action": "install", "ok": true, "code": null, "n": n, "plan": null}})
    }

    #[test]
    fn only_an_install_we_asked_for_retires_once_and_a_dead_connection_answers_nothing() {
        // R1-003 / R3-001: the engine broadcasts `ok:true` install verdicts caused by ANY client of its own. With no ask
        // of ours on record a verdict — even a perfect one, emitted twice — must touch nothing.
        let h = home("claim");
        let ours = write(&h.0, COPILOT, copilot_body().as_bytes());
        let mut p = Pending::new();
        assert_eq!(claim(&hit("copilot-cli", 7), &mut p), None, "a broadcast is not our ask");
        assert_eq!(claim(&hit("copilot-cli", 7), &mut p), None, "not even twice");
        assert_eq!(std::fs::read_to_string(&ours).unwrap(), copilot_body(), "byte-for-byte intact");
        assert!(p.begin("copilot-cli"), "copilot-cli is one of the closed five");
        assert_eq!(claim(&hit("copilot-cli", 1), &mut p), Some("copilot-cli"));
        assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Removed));
        assert!(!ours.exists());
        assert_eq!(claim(&hit("copilot-cli", 1), &mut p), None, "a re-emitted view deletes nothing");
        // TWO clicks retire at most once each.
        for n in [2, 3] {
            write(&h.0, COPILOT, copilot_body().as_bytes());
            assert!(p.begin("copilot-cli"));
            assert_eq!(claim(&hit("copilot-cli", n), &mut p), Some("copilot-cli"), "click {n}");
            assert_eq!(retire_old_koda_hook_files(&h.0, "copilot-cli"), Some(Outcome::Removed));
        }
        let script = write(&h.0, OPENCODE, opencode_body().as_bytes());
        assert!(p.begin("opencode"));
        assert_eq!(claim(&serde_json::json!({"connection": "connected", "hooks_action": {"clientId": "opencode", "action": "install", "ok": false, "code": "plan_changed", "n": 4, "plan": null}}), &mut p), None);
        assert_eq!(claim(&hit("opencode", 4), &mut p), None, "the failed ask's marker was spent");
        assert!(script.exists(), "a failure never retires anything");
        assert!(p.begin("opencode"));
        let lost = serde_json::json!({"connection": "lost", "hooks_action": hit("opencode", 9)["hooks_action"].clone()});
        assert_eq!(claim(&lost, &mut p), None, "a dead connection answers no ask");
        assert_eq!(claim(&hit("opencode", 10), &mut p), None, "and its markers are gone");
    }

    #[test]
    fn claim_runs_once_per_verdict_and_only_after_a_successful_install() {
        let mut pending = Pending::new();
        // every verdict below is one OURS asked for: the closure records the ask exactly as the host does at send time
        let ok = |pending: &mut Pending, client: &str, action: &str, ok: bool, code: Value, n: u64| {
            pending.begin(client);
            serde_json::json!({"connection": "connected", "hooks_action": {"clientId": client, "action": action, "ok": ok, "code": code, "n": n, "plan": null}})
        };
        let install_ok = ok(&mut pending, "copilot-cli", "install", true, Value::Null, 1);
        assert_eq!(claim(&install_ok, &mut pending), Some("copilot-cli"));
        assert_eq!(claim(&install_ok, &mut pending), None, "one verdict never retires twice (a re-emitted view deletes nothing)");
        // a removal retires nothing: the engine is taking hooks OUT
        assert_eq!(claim(&ok(&mut pending, "opencode", "remove", true, Value::Null, 2), &mut pending), None);
        // every failure code of the closed set retires nothing, `plan_changed` (nothing was written) included
        for (i, code) in ["bad_request", "plan_changed", "foreign_file", "unsafe_target", "unexpected_content", "unsupported_platform",
                          "write_failed", "busy", "unavailable", "failed"].iter().enumerate() {
            let v = ok(&mut pending, "opencode", "install", false, serde_json::json!(code), i as u64 + 3);
            assert_eq!(claim(&v, &mut pending), None, "{code}");
        }
        // a later successful install DOES retire, and each of the two clients is claimed on its own verdict
        assert_eq!(claim(&ok(&mut pending, "opencode", "install", true, Value::Null, 20), &mut pending), Some("opencode"));
        assert_eq!(claim(&ok(&mut pending, "copilot-cli", "install", true, Value::Null, 21), &mut pending), Some("copilot-cli"));
        // a client with no old artifact of ours is never claimed, and never advances the counter
        for client in ["gemini-cli", "amp", "cursor", "pi", "claude-code"] {
            let v = ok(&mut pending, client, "install", true, Value::Null, 30);
            assert_eq!(claim(&v, &mut pending), None, "{client}");
        }
        assert_eq!(pending.seen, Some(21), "only a client we can actually retire advances the marker");
        // a NEW connection starts its counter over: the same `n` must be able to retire again
        assert_eq!(claim(&ok(&mut pending, "copilot-cli", "install", true, Value::Null, 40), &mut pending), Some("copilot-cli"));
        assert_eq!(claim(&serde_json::json!({"connection": "connected", "hooks_action": null}), &mut pending), None);
        assert_eq!(pending.seen, None, "a view without a verdict clears the marker");
        assert_eq!(claim(&ok(&mut pending, "copilot-cli", "install", true, Value::Null, 1), &mut pending), Some("copilot-cli"));
        // a verdict without its counter is not claimable (and, being an object, does not clear the marker)
        assert_eq!(pending.seen, Some(1));
        assert_eq!(claim(&serde_json::json!({"connection": "connected", "hooks_action": {"clientId": "opencode", "action": "install", "ok": true}}), &mut pending), None);
        assert_eq!(pending.seen, Some(1), "an unusable verdict changes nothing");
        // malformed verdicts claim nothing (and, being non-objects, only clear the marker)
        for bad in [serde_json::json!({"connection": "connected"}), serde_json::json!({"connection": "connected", "hooks_action": "ok"})] {
            assert_eq!(claim(&bad, &mut pending), None, "{bad}");
        }
        assert_eq!(pending.seen, None);
    }
}
