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

static ENDPOINT: OnceLock<(String, String)> = OnceLock::new();

/// Starts the loopback server (once) and publishes the engine's endpoint file. `enabled` is the user's on/off option,
/// read at every call: with capture off no file is written at all. A failure to bind leaves the engine without the tool:
/// nothing is captured.
pub fn start(
    desktop: Arc<dyn Desktop>,
    dialogs: Arc<dyn Dialogs>,
    enabled: Arc<dyn Fn() -> bool + Send + Sync>,
) -> bool {
    if ENDPOINT.get().is_some() {
        return true;
    }
    // Before anything can ask for a window: the backend takes its registrations (Linux: the one
    // connection to Koda's GNOME extension) once, here, not lazily on the first pick.
    desktop.start();
    let root = crate::agentconn::island_root_now();
    let (token, preferred) = choose(root.as_deref());
    let now = Arc::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0));
    let helper = Arc::new(Helper::new(desktop, dialogs, now, enabled.clone(), token.clone()));
    match server::start(helper, preferred) {
        Ok(endpoint) => {
            let wanted = Endpoint { url: endpoint.url.clone(), token: token.clone() };
            let _ = publish(root.as_deref(), enabled(), &wanted);
            ENDPOINT.set((endpoint.url, token)).is_ok()
        }
        Err(_) => false,
    }
}

/// The token and the port this run uses: the file's when it is ours — so a Koda restart neither mints a token the engine
/// does not know nor moves the URL it read once — and a fresh token on a free port otherwise.
pub(crate) fn choose(root: Option<&Path>) -> (String, Option<u16>) {
    match root.map(endpoint_file::load) {
        Some(Load::Ours(ours)) => (ours.token.clone(), endpoint_file::port_of(&ours.url)),
        _ => (mcp::new_token(), None),
    }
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
        Some((url, token)) => vec![(ENV_URL, url.clone()), (ENV_TOKEN, token.clone())],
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
