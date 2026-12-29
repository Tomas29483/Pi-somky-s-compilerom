//! Exam client: the React UI runs in WebView2; this side owns the connection to the server
//! (pinned TLS, telemetry stream), the window lockdown and the anticheat checks.
use std::sync::Arc;

use tauri::{AppHandle, Manager, State, WindowEvent};

mod anticheat;
#[cfg(windows)]
pub mod kiosk;
mod lockdown;
mod net;
mod update;

use net::{ApiResponse, IncomingEvent, Net};

struct AppState {
    net: Arc<Net>,
}

#[tauri::command]
async fn api_request(state: State<'_, AppState>, method: String, path: String, body: Option<String>) -> Result<ApiResponse, String> {
    state.net.request(&method, &path, body).await
}

#[tauri::command]
fn connect(app: AppHandle, state: State<'_, AppState>, token: String) {
    state.net.connect(app, token);
}

#[tauri::command]
fn disconnect(app: AppHandle, state: State<'_, AppState>) {
    state.net.disconnect();
    if let Some(w) = app.get_webview_window("main") {
        lockdown::set_active(&w, false);
    }
}

#[tauri::command]
fn telemetry(state: State<'_, AppState>, events: Vec<IncomingEvent>) -> u64 {
    state.net.push(events)
}

#[tauri::command]
fn set_exam_mode(app: AppHandle, active: bool, keywords: Vec<String>) {
    if let Ok(mut k) = anticheat::KEYWORDS.lock() {
        *k = keywords.into_iter().map(|w| w.to_lowercase()).filter(|w| w.chars().count() >= 4).take(100).collect();
    }
    if let Some(w) = app.get_webview_window("main") {
        lockdown::set_active(&w, active);
    }
}

/// Quitting is possible only outside an exam (login, waiting and "exam ended" screens). To leave
/// during an exam the student finishes it first (POST /student/finish, which also turns exam
/// mode off), so the server knows and does not let them log back in.
#[tauri::command]
fn quit(app: AppHandle) {
    if !lockdown::is_active() {
        app.exit(0);
    }
}

/// Is a newer version of the app published on the server? (login screen)
#[tauri::command]
async fn check_update(app: AppHandle, state: State<'_, AppState>) -> Result<update::UpdateInfo, String> {
    update::check(&state.net, &app.package_info().version.to_string()).await
}

/// Download, verify and install the newer version, then restart into it. Refused during an exam.
#[tauri::command]
async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    if lockdown::is_active() {
        return Err("exam".into());
    }
    let v = update::install(&state.net, &app.package_info().version.to_string()).await?;
    // let the UI show "restarting" first
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        update::restart(&h);
    });
    Ok(v)
}

/// Entry point of the keyboard-hook helper process (`--keyboard-hook`, see lockdown/hook.rs).
#[cfg(windows)]
pub fn keyboard_hook_helper() -> ! {
    lockdown::hook::helper_main()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = net::crypto_provider().install_default();
    update::cleanup();
    let net = Arc::new(Net::new());

    tauri::Builder::default()
        .manage(AppState { net: net.clone() })
        .setup(move |app| {
            if let Some(w) = app.get_webview_window("main") {
                lockdown::harden_webview(&w);
                if lockdown::kiosk_fullscreen() {
                    let _ = w.set_fullscreen(true);
                }
                lockdown::start(&w, net.clone());
            }
            anticheat::start(net.clone());
            Ok(())
        })
        .on_window_event(|_window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && lockdown::is_active() {
                    api.prevent_close();
                }
        })
        .invoke_handler(tauri::generate_handler![api_request, connect, disconnect, telemetry, set_exam_mode, quit, check_update, install_update])
        .run(tauri::generate_context!())
        .expect("error while running the exam client");
}
