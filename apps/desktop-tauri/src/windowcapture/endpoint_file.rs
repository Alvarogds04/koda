//! The endpoint the ENGINE reads (K3-09 M6a-3, native review R3-002): `<isla>/window-mcp.json`.
//!
//! Since M6a no child of ours receives `KODA_WINDOW_MCP_URL`/`TOKEN` through its environment, so the engine is told
//! where the capture server listens through this file, which it reads ONCE at ITS start. Contract (delivered by the
//! engine): exactly `{"url","token"}` and nothing else, mode 0600, our uid, ≤ [`MAX_BYTES`], a single hard link, never a
//! symlink, and `url` a literal `http://127.0.0.1:<port>/mcp` with no userinfo and `token` 8-512 chars of
//! `[A-Za-z0-9._~+/=-]`.
//!
//! Two consequences drive it. (1) **The URL's home**: the port is persisted and preferred while it is free — a convenience
//! for the address only. R1-001: the token is minted afresh at EVERY Koda start and the file rewritten each time, because a
//! re-bound port proves nothing about who owned it in between. (2) **Fail closed**: a symlink, a file not ours or not 0600 is
//! never replaced, a refusal is a closed [`Code`], and the token never leaves this module.
use std::path::{Path, PathBuf};

/// The file name inside the island root.
pub const FILE: &str = "window-mcp.json";
/// The whole file is a url and a token: anything bigger is not ours.
pub const MAX_BYTES: usize = 4096;

/// Closed refusals. [`Code::as_str`] is all a caller may log: it never carries the url or the token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// The destination is a symlink (or a dangling one): never followed, never replaced.
    Symlink,
    /// A regular file, but not a regular file of ours (owner or link count).
    NotOurs,
    /// A regular file of ours whose mode is not exactly 0600.
    Mode,
    /// Something that is neither that file nor absent (a directory, a fifo, an unreadable path).
    Foreign,
    /// Our file, but not the closed shape above.
    Shape,
    /// Larger than [`MAX_BYTES`].
    TooBig,
    /// The island root is missing or not a private directory of ours.
    NoRoot,
    /// The atomic write failed (open/write/sync/rename/directory sync).
    Write,
    /// Not POSIX: nothing is written (the engine's contract is POSIX only).
    Unsupported,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Symlink => "symlink",
            Code::NotOurs => "not_ours",
            Code::Mode => "mode",
            Code::Foreign => "foreign",
            Code::Shape => "shape",
            Code::TooBig => "too_big",
            Code::NoRoot => "no_root",
            Code::Write => "write",
            Code::Unsupported => "unsupported",
        }
    }
}

/// What the engine reads. The token is a secret: `Debug` redacts it, and nothing here ever formats it into an error.
#[derive(Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub url: String,
    pub token: String,
}

impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Endpoint")
            .field("url", &self.url)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// The closed outcome of reading the file. `Refused` is a state a person can be told about by its code alone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Load {
    Missing,
    Ours(Endpoint),
    Refused(Code),
}

/// What a successful [`save`] actually did — decided INSIDE the writer, by the very comparison that decides whether to rewrite,
/// so no caller has to pre-read the file and guess (TV-002: the host's pre-read raced with the write it was describing).
/// `Unchanged` = the file already held exactly these bytes and its directory was synced; `Written` = a new file was renamed
/// into place and its directory synced. Closed and token-free.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Saved {
    Written,
    Unchanged,
}

/// `url` must be a literal loopback http URL with no userinfo and nothing after `/mcp`.
pub fn valid_url(url: &str) -> bool {
    if url.len() > 300 || url.contains('@') || url.chars().any(char::is_whitespace) {
        return false;
    }
    let Some(rest) = url.strip_prefix("http://") else { return false };
    let Some((host, tail)) = rest.split_once(':') else { return false };
    if host != "127.0.0.1" {
        return false;
    }
    let Some((port, path)) = tail.split_once('/') else { return false };
    path == "mcp" && port.parse::<u16>().is_ok_and(|p| p != 0)
}

/// `token`: 8-512 characters of the set the engine accepts.
pub fn valid_token(token: &str) -> bool {
    (8..=512).contains(&token.len())
        && token.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-'))
}

/// The port inside an url of ours (for re-binding the port the engine already knows).
pub fn port_of(url: &str) -> Option<u16> {
    if !valid_url(url) {
        return None;
    }
    url.strip_prefix("http://127.0.0.1:")?.split_once('/')?.0.parse().ok()
}

/// The exact two-key shape, validated. `None` for anything else: a third key, a duplicate one, or a missing one.
/// R1-004: decoded into a STRUCT, never a map — a map drops the first member, so a file with two `token` members passed as
/// «ours» and could then be overwritten; a duplicate member is a decode error, so such a file is foreign.
/// TV-001: a derived struct ALSO decodes from a positional sequence, so `["url","token"]` passed as «ours» and `save`
/// overwrote it. An OBJECT is required before the decode (which still refuses duplicate members and unknown keys).
pub fn parse(text: &str) -> Option<Endpoint> {
    if !text.trim_start().starts_with('{') {
        return None;
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Wire {
        url: String,
        token: String,
    }
    let wire: Wire = serde_json::from_str(text).ok()?;
    if !valid_url(&wire.url) || !valid_token(&wire.token) {
        return None;
    }
    Some(Endpoint { url: wire.url, token: wire.token })
}

/// The exact persisted text: `{"url":…,"token":…}`, nothing else, no trailing newline.
pub fn text(endpoint: &Endpoint) -> String {
    format!("{{\"url\":\"{}\",\"token\":\"{}\"}}", endpoint.url, endpoint.token)
}

pub fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// R3-002: the pid alone repeats inside one process, so a fixed temp name made two publications share (and each delete) the
/// other's; the error path removes THIS invocation's own temp and nothing else.
#[cfg(unix)]
fn temp_path(dir: &Path) -> PathBuf {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    dir.join(format!(".{FILE}.{}.{n}.tmp", std::process::id()))
}

/// How many fresh nonces a name collision may cost before the closed refusal (R1-003).
#[cfg(unix)]
const COLLISION_TRIES: u8 = 4;

/// R1-001/R1-003: the temp of THIS invocation — born `create_new` and then given the EXACT 0600 on the OPEN handle (`fchmod`
/// through the fd, never the path), because the umask FILTERS the mode `create_new` was handed: with `umask 0277` the file is
/// born 0400, we would still write through the fd and rename, and report `published` for a file the engine's reader must reject.
/// The mode is therefore checked by `fstat` on that same handle BEFORE anything can be renamed into place. A name that already
/// exists is a stale temp of a dead process (or a reused pid), NOT ours: never unlinked, only bypassed with a fresh nonce, and
/// only [`COLLISION_TRIES`] of them end in the closed refusal.
#[cfg(unix)]
fn create_temp(mut next: impl FnMut() -> PathBuf) -> Result<(PathBuf, std::fs::File), Code> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    for _ in 0..COLLISION_TRIES {
        let tmp = next();
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW);
        let Ok(file) = options.open(&tmp) else { continue };
        if file.set_permissions(std::fs::Permissions::from_mode(0o600)).is_err() || !verified(&file) {
            let _ = std::fs::remove_file(&tmp);
            return Err(Code::Write);
        }
        return Ok((tmp, file));
    }
    Err(Code::Write)
}

/// R1-001: the handle itself — ours, a regular file, single-linked and EXACTLY 0600 (setuid and friends included) — or no.
#[cfg(unix)]
fn verified(file: &std::fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: getuid() has no preconditions and cannot fail.
    file.metadata().is_ok_and(|meta| {
        meta.is_file() && meta.uid() == unsafe { libc::getuid() } && meta.nlink() == 1 && meta.mode() & 0o7777 == 0o600
    })
}

/// Read the file: absent, ours, or a closed refusal. Never guesses, never follows a symlink.
pub fn load(dir: &Path) -> Load {
    let file = path(dir);
    let meta = match std::fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Load::Missing,
        Err(_) => return Load::Refused(Code::Foreign),
        Ok(meta) => meta,
    };
    if meta.file_type().is_symlink() {
        return Load::Refused(Code::Symlink);
    }
    if !meta.is_file() {
        return Load::Refused(Code::Foreign);
    }
    if meta.len() > MAX_BYTES as u64 {
        return Load::Refused(Code::TooBig);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: getuid() has no preconditions and cannot fail.
        if meta.uid() != unsafe { libc::getuid() } || meta.nlink() != 1 {
            return Load::Refused(Code::NotOurs);
        }
        if meta.mode() & 0o7777 != 0o600 {
            return Load::Refused(Code::Mode);
        }
    }
    // Opened with `O_NOFOLLOW`: a symlink swapped in now is refused instead of followed — and that is ALL it stops: another
    // regular file can still be substituted between the `symlink_metadata` above and this open (R2-001: handle not re-checked).
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let handle = match options.open(&file) {
        Ok(handle) => handle,
        Err(_) => return Load::Refused(Code::Foreign),
    };
    use std::io::Read;
    let mut bytes = Vec::new();
    if handle.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).is_err() {
        return Load::Refused(Code::Foreign);
    }
    if bytes.len() > MAX_BYTES {
        return Load::Refused(Code::TooBig);
    }
    match std::str::from_utf8(&bytes).ok().and_then(parse) {
        Some(endpoint) => Load::Ours(endpoint),
        None => Load::Refused(Code::Shape),
    }
}

/// The one directory sync of the writer. R5-001: the unchanged-bytes case is pinned through the gate below, NOT by `chmod 0100` on the directory — a privileged runner opens a directory no matter its mode, so that staging proved nothing.
#[cfg(unix)]
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(test)]
    if FAIL_SYNC.with(|flag| flag.get()) {
        return Err(std::io::Error::from(std::io::ErrorKind::Other));
    }
    crate::telegrammigration_host::sync_directory_now(dir)
}

/// Test seam for [`sync_dir`], set only by the writer's own case and never in production.
#[cfg(all(test, unix))]
thread_local! { static FAIL_SYNC: std::cell::Cell<bool> = std::cell::Cell::new(false); }

/// The same seam for the HOST's cases (R4-001): `publish` goes through this writer, so a sibling test module must be able to
/// close the gate. Returns the previous value. Compiled only under `cfg(test)`: production has no switch for it.
#[cfg(all(test, unix))]
pub(crate) fn fail_dir_sync(on: bool) -> bool {
    FAIL_SYNC.with(|flag| flag.replace(on))
}

/// Write the file atomically, or refuse. Idempotent: byte-identical content leaves the file (and its mtime) untouched. Returns
/// what it did ([`Saved`]), never a guess: the caller repeats that instead of comparing the file itself.
#[cfg(unix)]
pub fn save(dir: &Path, wanted: &Endpoint) -> Result<Saved, Code> {
    if !valid_url(&wanted.url) || !valid_token(&wanted.token) {
        return Err(Code::Shape);
    }
    match load(dir) {
        // Already exactly this: nothing to write. R4-002: `unchanged` is only honest while the file is DURABLE, so the cheap
        // directory sync is retried here instead of trusting a previous publication whose sync failed.
        Load::Ours(current) if current == *wanted => {
            return sync_dir(dir).map_err(|_| Code::Write).map(|()| Saved::Unchanged);
        }
        // Fail closed: a file we cannot read is never replaced.
        Load::Refused(code) => return Err(code),
        Load::Missing | Load::Ours(_) => {}
    }
    let meta = std::fs::symlink_metadata(dir).map_err(|_| Code::NoRoot)?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(Code::NoRoot);
    }
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: getuid() has no preconditions and cannot fail.
        if meta.uid() != unsafe { libc::getuid() } || meta.mode() & 0o022 != 0 {
            return Err(Code::NoRoot);
        }
    }
    let body = text(wanted);
    if body.len() > MAX_BYTES {
        return Err(Code::TooBig);
    }
    use std::io::Write;
    let (tmp, mut file) = match create_temp(|| temp_path(dir)) { Ok((path, file)) => (path, file), Err(code) => return Err(code) };
    if file.write_all(body.as_bytes()).and_then(|()| file.sync_all()).is_err() {
        drop(file);
        let _ = std::fs::remove_file(&tmp);
        return Err(Code::Write);
    }
    drop(file);
    // Check-then-rename is NOT atomic: an attacker that plants a destination between the `load` above and this rename wins
    // it. Out of scope: a different uid cannot write in this owner-only directory, and a same-uid one already has the token.
    if std::fs::rename(&tmp, path(dir)).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err(Code::Write);
    }
    // The rename is durable only when the directory is.
    sync_dir(dir).map_err(|_| Code::Write).map(|()| Saved::Written)
}

/// The engine's contract is POSIX only: nothing is written elsewhere, and the caller says so.
#[cfg(not(unix))]
pub fn save(_dir: &Path, _wanted: &Endpoint) -> Result<Saved, Code> {
    Err(Code::Unsupported)
}

#[cfg(test)]
#[path = "endpoint_file_tests.rs"]
mod tests;
