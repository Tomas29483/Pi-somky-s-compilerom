//! Exam-time window lockdown (Windows).
//!
//! Two separate mechanisms, so that a bypass of one still shows up in the other:
//! - **Blocking** (`hook`, `focus`): a low-level keyboard hook swallows the shortcuts that leave
//!   the window, and a guard takes the foreground back if another window gets it anyway.
//! - **Independent check** (`monitor`): its own thread and timer report whether the exam window
//!   is really in front, on the current virtual desktop, not minimized, covering the screen, and
//!   whether the workstation is locked / on the secure desktop. The server compares this with
//!   the WebView's own focus events.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::json;
use tauri::WebviewWindow;

use crate::net::Net;

#[cfg(windows)]
mod focus;
#[cfg(windows)]
mod foreign;
#[cfg(windows)]
pub(crate) mod hook;
#[cfg(windows)]
mod monitor;

/// Whether the exam lockdown is on (read by the hook, guard and monitor threads).
pub static ACTIVE: AtomicBool = AtomicBool::new(false);

/// Start the background threads once; they idle while ACTIVE is false.
pub fn start(window: &WebviewWindow, net: Arc<Net>) {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        let n = net.clone();
        hook::start(move |combo| n.push_native("shortcut_blocked", json!({ "combo": combo })));
        focus::start(hwnd);
        let n = net.clone();
        monitor::start(hwnd, move |state, reason| {
            let data = match reason {
                Some(r) => json!({ "state": state, "reason": r }),
                None => json!({ "state": state }),
            };
            n.push_native("window", data);
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (window, net, json!(null));
    }
}

/// Turn off WebView2's own browser behaviour for the whole app lifetime: accelerator keys
/// (F5, Ctrl+P, Ctrl+F, F12, ...; editing keys such as Ctrl+C/V keep working), the default
/// context menu, zoom, the status bar and, in release builds, the developer tools.
pub fn harden_webview(window: &WebviewWindow) {
    #[cfg(windows)]
    let _ = window.with_webview(|pw| {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows::core::Interface;
        // SAFETY: COM calls on the live WebView2 controller, on the thread Tauri runs this on.
        unsafe {
            let Ok(core) = pw.controller().CoreWebView2() else { return };
            let Ok(settings) = core.Settings() else { return };
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
            let _ = settings.SetIsStatusBarEnabled(false);
            let _ = settings.SetIsZoomControlEnabled(false);
            let _ = settings.SetAreDevToolsEnabled(cfg!(debug_assertions));
            if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(cfg!(debug_assertions));
            }
        }
    });
    #[cfg(not(windows))]
    let _ = window;
}

/// Turn the lockdown on or off: full screen, always on top, hook and checks.
/// Release builds run on their own kiosk desktop (see kiosk.rs): fullscreen the whole time.
pub fn kiosk_fullscreen() -> bool {
    #[cfg(windows)]
    {
        crate::kiosk::on_kiosk_desktop()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn set_active(window: &WebviewWindow, active: bool) {
    ACTIVE.store(active, Ordering::SeqCst);
    #[cfg(windows)]
    hook::set_active(active);
    let _ = window.set_always_on_top(active);
    // the kiosk desktop has nothing else to show, so the window stays fullscreen there
    let _ = window.set_fullscreen(active || kiosk_fullscreen());
    if active {
        let _ = window.set_focus();
    }
}

pub fn is_active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}
