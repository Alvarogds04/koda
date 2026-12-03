//! Starts the capture endpoint once per launch (T1).
//!
//! The endpoint and its bearer token live in memory here and, through the environment of the
//! daemon child, in the daemon's private 0600 `mcp.json` projection. They are never logged.
//!
//! K3-09 M6a-3: since M6a no child of ours exists, so nobody receives `daemon_env()` any more. The engine — a service of
//! its own — learns where the server listens from `<isla>/window-mcp.json` (0600, `{"url","token"}`, see
//! [`super::endpoint_file`]), which it reads ONCE at ITS start. That file is also where the token and the port live, so a
//! Koda restart does not invalidate what a running engine already holds.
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

/// The one path a launch takes: bind the port the engine knows (or a free one), pick the token for the port it got, serve, publish.
fn endpoint_now(
    root: Option<&Path>,
    desktop: Arc<dyn Desktop>,
    dialogs: Arc<dyn Dialogs>,
    enabled: Arc<dyn Fn() -> bool + Send + Sync>,
) -> Option<Running> {
    let persisted = root.map(endpoint_file::load).and_then(|load| match load { Load::Ours(ours) => Some(ours), _ => None });
    let (listener, port) = server::bind(persisted.as_ref().and_then(|ours| endpoint_file::port_of(&ours.url))).ok()?;
    let token = token_for(persisted.as_ref(), port);
    let now = Arc::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0));
    let helper = Arc::new(Helper::new(desktop, dialogs, now, enabled.clone(), token.clone()));
    let endpoint = server::serve_on(listener, helper).ok()?;
    let publication = publish(root, enabled(), &Endpoint { url: endpoint.url.clone(), token: token.clone() });
    Some((endpoint.url, token, publication))
}

/// The token of this run: the file's ONLY when the listener bound the very port it was published with, so a restart keeps
/// what the engine read once; any other port RETIRES it, so a stale address cannot spend its bearer (R1-003).
pub(crate) fn token_for(persisted: Option<&Endpoint>, port: u16) -> String {
    match persisted {
        Some(ours) if endpoint_file::port_of(&ours.url) == Some(port) => ours.token.clone(),
        _ => mcp::new_token(),
    }
}

/// Publishes for the CURRENT run when capture is switched on at runtime (the file is written at start only); `None` = nothing bound.
pub fn publish_now(root: Option<&Path>) -> Option<Published> {
    let (url, token, _) = ENDPOINT.get()?;
    Some(publish(root, true, &Endpoint { url: url.clone(), token: token.clone() }))
}

/// What publishing the engine's file came to. Closed: it never carries the url or the token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Published {
    Written,
    Unchanged,
    Disabled,
    Refused(endpoint_file::Code),
}

/// Hand the engine its endpoint (K3-09 M6a-3): only when the person turned capture ON, only where the contract can be
/// kept (POSIX), and only when the bytes change — an unchanged file keeps its mtime. A refusal is a closed code; the
/// caller may log that code and nothing else.
pub fn publish(root: Option<&Path>, enabled: bool, wanted: &Endpoint) -> Published {
    if !enabled {
        return Published::Disabled;
    }
    let Some(root) = root else { return Published::Refused(endpoint_file::Code::NoRoot) };
    match endpoint_file::load(root) {
        Load::Ours(current) if current == *wanted => Published::Unchanged,
        Load::Refused(code) => Published::Refused(code),
        Load::Missing | Load::Ours(_) => match endpoint_file::save(root, wanted) {
            Ok(()) => Published::Written,
            Err(code) => Published::Refused(code),
        },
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
