// No console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Release builds have no console: keep the reason of a crash in %TEMP%.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let path = std::env::temp_dir().join("pisomky-client-crash.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            use std::io::Write;
            let _ = writeln!(f, "{info}");
        }
        default_hook(info);
    }));
    // The same exe also runs as the keyboard-hook helper (see lockdown/hook.rs).
    #[cfg(windows)]
    if std::env::args().nth(1).as_deref() == Some("--keyboard-hook") {
        pisomky_client_lib::keyboard_hook_helper();
    }
    // Release builds re-run themselves on a separate kiosk desktop (see kiosk.rs).
    #[cfg(windows)]
    if let Some(code) = pisomky_client_lib::kiosk::launch() {
        std::process::exit(code);
    }
    pisomky_client_lib::run()
}
