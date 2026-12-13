//! Safe Exam Browser's application monitor, reduced to what the kiosk desktop needs: during the
//! exam only this client and its WebView2 processes may show windows there. Anything else got
//! there through Task Manager (Ctrl+Alt+Del cannot be blocked) or its "Run new task"; its
//! process is terminated and the window check reports it. Terminating fails for elevated
//! processes (Task Manager run by an administrator): those keep being reported while open.
use std::collections::{HashMap, HashSet};

use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::StationsAndDesktops::EnumDesktopWindows;
use windows::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, TerminateProcess, PROCESS_TERMINATE};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, GetWindowThreadProcessId, IsWindowVisible};
use windows::core::BOOL;

unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam is the &mut Vec passed to EnumDesktopWindows below, alive for the call.
    let windows = unsafe { &mut *(lparam.0 as *mut Vec<HWND>) };
    windows.push(hwnd);
    true.into()
}

/// Shown on screen: visible, not cloaked by DWM, not empty.
fn on_screen(hwnd: HWND) -> bool {
    // SAFETY: plain queries on a window handle; out-parameters are locals of the right size.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4).is_ok() && cloaked != 0 {
            return false;
        }
        let mut r = RECT::default();
        GetWindowRect(hwnd, &mut r).is_ok() && r.right > r.left && r.bottom > r.top
    }
}

/// This process and its descendants (the WebView2 browser, renderer and GPU processes).
fn family(own: u32) -> HashSet<u32> {
    let mut parent = HashMap::new();
    // SAFETY: snapshot iteration with a correctly sized entry; the handle is closed.
    unsafe {
        if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    parent.insert(e.th32ProcessID, e.th32ParentProcessID);
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
    }
    let mut set = HashSet::from([own]);
    loop {
        let before = set.len();
        for (&pid, ppid) in &parent {
            if pid != 0 && set.contains(ppid) {
                set.insert(pid);
            }
        }
        if set.len() == before {
            return set;
        }
    }
}

pub struct Watcher {
    own: u32,
    allowed: HashSet<u32>,
}

impl Watcher {
    pub fn new() -> Self {
        // SAFETY: no preconditions.
        let own = unsafe { GetCurrentProcessId() };
        Watcher { own, allowed: family(own) }
    }

    /// Terminate every other process with a window on this desktop; true if any was found.
    pub fn sweep(&mut self) -> bool {
        let mut windows: Vec<HWND> = Vec::new();
        // SAFETY: the callback only pushes into `windows`, which outlives the call.
        unsafe {
            let _ = EnumDesktopWindows(None, Some(collect), LPARAM((&raw mut windows) as isize));
        }
        let mut foreign = HashSet::new();
        for w in windows {
            let mut pid = 0u32;
            // SAFETY: plain query on a window handle.
            unsafe { GetWindowThreadProcessId(w, Some(&mut pid)) };
            if pid != 0 && !self.allowed.contains(&pid) && on_screen(w) {
                foreign.insert(pid);
            }
        }
        if foreign.is_empty() {
            return false;
        }
        self.allowed = family(self.own); // WebView2 may have started new processes
        foreign.retain(|p| !self.allowed.contains(p));
        for &pid in &foreign {
            // SAFETY: the process handle is closed after use.
            unsafe {
                if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                    let ok = TerminateProcess(h, 1).is_ok();
                    log::warn!("kiosk: foreign window of process {pid}, terminated: {ok}");
                    let _ = CloseHandle(h);
                } else {
                    log::warn!("kiosk: foreign window of process {pid}, cannot terminate");
                }
            }
        }
        !foreign.is_empty()
    }
}
