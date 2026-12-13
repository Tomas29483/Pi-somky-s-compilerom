//! Independent out-of-window check (~250 ms), separate from the blocking code.
use std::sync::atomic::Ordering;
use std::time::Duration;

use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Shell::{IVirtualDesktopManager, VirtualDesktopManager};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic};

use super::ACTIVE;
use super::foreign::Watcher;
use crate::kiosk::{input_desktop_name, on_kiosk_desktop, own_desktop_name};

fn covers_monitor(hwnd: HWND) -> bool {
    // SAFETY: out-parameters are local, properly sized structs.
    unsafe {
        let mut r = RECT::default();
        if GetWindowRect(hwnd, &mut r).is_err() {
            return true;
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(mon, &mut info).as_bool() {
            return true;
        }
        let m = info.rcMonitor;
        r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom
    }
}

pub fn start(hwnd: isize, report: impl Fn(&'static str, Option<&'static str>) + Send + 'static) {
    if hwnd == 0 {
        return;
    }
    std::thread::spawn(move || {
        let ours = HWND(hwnd as *mut _);
        // SAFETY: COM is initialised for this thread before use; window calls use valid handles.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let vdm: Option<IVirtualDesktopManager> = CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL).ok();
            let pid = GetCurrentProcessId();
            // the kiosk desktop in release builds, "Default" otherwise
            let ours_desk = own_desktop_name().unwrap_or_else(|| "Default".into());
            // on the kiosk desktop every other program's window is foreign (see foreign.rs)
            let mut watcher = on_kiosk_desktop().then(Watcher::new);
            let mut last: Option<Option<&'static str>> = None; // None = not reporting yet
            let mut warmup = 0u32;
            loop {
                std::thread::sleep(Duration::from_millis(250));
                if !ACTIVE.load(Ordering::Relaxed) {
                    last = None;
                    warmup = 0;
                    continue;
                }
                // let the switch to full screen / always-on-top finish (~1.5 s)
                if warmup < 6 {
                    warmup += 1;
                    continue;
                }
                let input = input_desktop_name();
                let reason: Option<&'static str> = if input.is_none() {
                    Some("locked") // secure desktop: lock screen, Ctrl+Alt+Del, UAC
                } else if input.is_some_and(|n| !n.eq_ignore_ascii_case(&ours_desk)) {
                    Some("desktop") // another desktop took input (the supervisor switches back)
                } else if watcher.as_mut().is_some_and(Watcher::sweep) {
                    Some("foreign") // another program's window on the exam desktop
                } else if IsIconic(ours).as_bool() {
                    Some("minimized")
                } else if vdm.as_ref().is_some_and(|m| m.IsWindowOnCurrentVirtualDesktop(ours).map(|b| !b.as_bool()).unwrap_or(false)) {
                    Some("desktop")
                } else {
                    let fg = GetForegroundWindow();
                    let mut fg_pid = 0u32;
                    if !fg.0.is_null() {
                        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
                    }
                    if fg != ours && fg_pid != pid {
                        Some("foreground")
                    } else if !covers_monitor(ours) {
                        Some("covered")
                    } else {
                        None
                    }
                };
                // first sample after activation is only reported when out
                match last {
                    None => {
                        if reason.is_some() {
                            report("out", reason);
                        }
                    }
                    Some(prev) if prev != reason => {
                        if reason.is_some() {
                            report("out", reason);
                        } else {
                            report("in", None);
                        }
                    }
                    _ => {}
                }
                last = Some(reason);
            }
        }
    });
}
