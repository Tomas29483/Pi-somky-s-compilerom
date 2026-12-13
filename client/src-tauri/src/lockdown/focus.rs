//! Takes the foreground back when another window gets it during the exam.
//!
//! On the kiosk desktop (release builds) no other application has windows, so this only covers
//! stray windows (a crash dialog, an IME window) and the no-kiosk debug setup. Like Safe Exam
//! Browser it relies on the desktop rather than fighting Windows' foreground lock: no synthetic
//! input is sent (the hook drops injected keys anyway).
use std::sync::atomic::Ordering;
use std::time::Duration;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, SetForegroundWindow, SetWindowPos,
    ShowWindow, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SW_RESTORE,
};

use super::ACTIVE;

pub fn start(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    std::thread::spawn(move || {
        let ours = HWND(hwnd as *mut _);
        // SAFETY: Win32 window calls on our own window handle and the current foreground window.
        unsafe {
            let pid = GetCurrentProcessId();
            loop {
                std::thread::sleep(Duration::from_millis(250));
                if !ACTIVE.load(Ordering::Relaxed) {
                    continue;
                }
                let fg = GetForegroundWindow();
                let minimized = IsIconic(ours).as_bool();
                let mut fg_pid = 0u32;
                if !fg.0.is_null() {
                    GetWindowThreadProcessId(fg, Some(&mut fg_pid));
                }
                if !minimized && (fg == ours || fg_pid == pid) {
                    continue; // ours (including our own WebView child windows)
                }
                if fg.0.is_null() && !minimized {
                    continue; // nothing in front: lock screen / secure desktop; nothing to do
                }
                if minimized {
                    let _ = ShowWindow(ours, SW_RESTORE);
                }
                let _ = SetWindowPos(ours, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                let _ = BringWindowToTop(ours);
                let _ = SetForegroundWindow(ours);
            }
        }
    });
}
