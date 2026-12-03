//! Starts the capture endpoint once per launch (T1).
//!
//! The endpoint and its bearer token live in memory here and, through the environment of the
//! daemon child, in the daemon's private 0600 `mcp.json` projection. They are never logged.
//!
//! K3-09 M6a-3: since M6a no child of ours exists, so nobody receives `daemon_env()` any more. The engine — a service of
//! its own — learns where the server listens from `<isla>/window-mcp.json` (0600, `{"url","token"}`, see
//! [`super::endpoint_file`]), which it reads ONCE at ITS start.
//!
//! R1-001 (decision A, security first): a NEW bearer at EVERY start, and the file rewritten each time. Re-binding a port
//! proves nothing about who owned it: while Koda is stopped a still-running engine can spend its cached bearer on any local
//! listener that took it. The file is the URL's home — the port a convenience — never a source of credentials.
use super::endpoint_file::{self, Endpoint, Load};
use super::mcp::{self, Desktop, Dialogs, Helper};
use super::server;
use std::path::Path;
use std::sync::{Arc, OnceLock};

/// The two variables the daemon reads (`apps/desktop-daemon/src/config.cjs`).
pub const ENV_URL: &str = "KODA_WINDOW_MCP_URL";
pub const ENV_TOKEN: &str = "KODA_WINDOW_MCP_TOKEN";

/// The url, the token and what publishing came to for this run. The token never leaves this process.
type Running = (String, String, Published);
static ENDPOINT: OnceLock<Running> = OnceLock::new();

/// Starts the loopback server (once) and publishes the engine's endpoint file. `enabled` is the person's on/off option, read
/// at every call: with capture off no file is written. The closed outcome reaches the caller, so a refusal
/// (`Some(Published::Refused(code))` = listener only, `None` = nothing bound) is never reported as success.
pub fn start(
    desktop: Arc<dyn Desktop>,
    dialogs: Arc<dyn Dialogs>,
    enabled: Arc<dyn Fn() -> bool + Send + Sync>,
) -> Option<Published> {
    if let Some(run) = ENDPOINT.get() {
        return Some(run.2);
    }
    // Before anything can ask for a window: the backend takes its registrations (Linux: the one
    // connection to Koda's GNOME extension) once, here, not lazily on the first pick.
    desktop.start();
    let run = endpoint_now(crate::agentconn::island_root_now().as_deref(), desktop, dialogs, enabled)?;
    let publication = run.2;
    let _ = ENDPOINT.set(run);
    Some(ENDPOINT.get().map_or(publication, |run| run.2))
}

/// The one path a launch takes: bind the port the engine knows (or a free one), mint THIS run's token, serve, publish.
fn endpoint_now(
    root: Option<&Path>,
    desktop: Arc<dyn Desktop>,
    dialogs: Arc<dyn Dialogs>,
    enabled: Arc<dyn Fn() -> bool + Send + Sync>,
) -> Option<Running> {
    // Only the URL survives a restart: the port is a convenience, never the credential (R1-001).
    let preferred = root.map(endpoint_file::load).and_then(|load| match load { Load::Ours(ours) => endpoint_file::port_of(&ours.url), _ => None });
    let (listener, _port) = server::bind(preferred).ok()?;
    let token = mcp::new_token();
    let now = Arc::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0));
    let helper = Arc::new(Helper::new(desktop, dialogs, now, enabled.clone(), token.clone()));
    let endpoint = server::serve_on(listener, helper).ok()?;
    let publication = publish(root, enabled(), &Endpoint { url: endpoint.url.clone(), token: token.clone() });
    Some((endpoint.url, token, publication))
}

/// Publishes for the CURRENT run when capture is switched on at runtime; the token is THIS run's, the live listener's, never
/// one reused from a previous start. `None` = nothing bound.
pub fn publish_now(root: Option<&Path>) -> Option<Published> {
    let (url, token, _) = ENDPOINT.get()?;
    Some(publish(root, true, &Endpoint { url: url.clone(), token: token.clone() }))
}

/// What the STARTUP publication of THIS run came to (closed, token-free), for the UI that must show a refusal instead of
/// the generic «it will arrive after a restart». `None` before `start` (or when the listener never bound).
pub fn startup() -> Option<Published> {
    ENDPOINT.get().map(|run| run.2)
}

/// What publishing the engine's file came to. Closed: it never carries the url or the token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Published {
    Written,
    Unchanged,
    Disabled,
    Refused(endpoint_file::Code),
}

impl Published {
    /// What publishing came to, closed and token-free: «saved» and «published» differ, and this is what a reply may carry.
    pub fn status(self) -> String {
        match self {
            Published::Written => "published".to_owned(),
            Published::Unchanged => "unchanged".to_owned(),
            Published::Disabled => "disabled".to_owned(),
            Published::Refused(code) => format!("refused:{}", code.as_str()),
        }
    }
}

/// Hand the engine its endpoint (K3-09 M6a-3): only when the person turned capture ON, only where the contract can be
/// kept (POSIX), and always THROUGH the writer — which is the ONLY thing that decides `written` vs `unchanged`, because it is
/// also the only thing that retries the directory sync of matching bytes (R4-001). A refused publication is a closed code;
/// the caller may log that code and nothing else.
pub fn publish(root: Option<&Path>, enabled: bool, wanted: &Endpoint) -> Published {
    if !enabled {
        return Published::Disabled;
    }
    let Some(root) = root else { return Published::Refused(endpoint_file::Code::NoRoot) };
    // R4-001 (blocker): this used to answer `unchanged` on matching bytes WITHOUT the writer, so a rename that landed but
    // whose directory sync failed was called published a second time and could be lost by a crash. Now the identical bytes
    // go through `save`, whose unchanged path retries that sync: a persistent failure is `refused:write`, never `unchanged`.
    let already = matches!(endpoint_file::load(root), Load::Ours(current) if current == *wanted);
    match endpoint_file::save(root, wanted) {
        // The writer only reports success, so the label is its own pre-read: the bytes were already there, and it re-synced them.
        Ok(()) if already => Published::Unchanged,
        Ok(()) => Published::Written,
        Err(code) => Published::Refused(code),
    }
}

/// The two environment variables a spawned engine WOULD get; empty until `start` succeeded. Since M6a no child of ours
/// exists, so nothing in the app reads this: the engine gets the same pair from `window-mcp.json` instead (and the env
/// pair, when an operator sets it, still wins — that precedence belongs to the engine). Kept because `host_tests.rs` pins
/// the endpoint/token contract the file carries.
pub fn daemon_env() -> Vec<(&'static str, String)> {
    match ENDPOINT.get() {
        Some((url, token, _)) => vec![(ENV_URL, url.clone()), (ENV_TOKEN, token.clone())],
        None => Vec::new(),
    }
}


/// The consent dialog of this OS, asked from a worker thread (S6). Native on macOS and Windows
/// (`alert`), GTK on Linux (`consent_gtk`). Anything but an explicit Allow refuses.
pub struct AppDialogs(pub tauri::AppHandle);

impl Dialogs for AppDialogs {
    fn ask_grant(&self) -> bool {
        #[cfg(any(target_os = "macos", windows))]
        { super::alert::ask_grant(&self.0) }
        #[cfg(target_os = "linux")]
        { super::consent_gtk::ask_grant(&self.0) }
        #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
        { false }
    }
}

/// The capture backend of this OS.
pub fn system_desktop() -> Arc<dyn Desktop> {
    #[cfg(target_os = "linux")]
    { Arc::new(super::linux::LinuxDesktop::new()) }
    #[cfg(target_os = "macos")]
    { Arc::new(super::macos::MacDesktop::new()) }
    #[cfg(windows)]
    { Arc::new(super::win::WinDesktop) }
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
