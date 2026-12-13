//! Kiosk desktop, the way Safe Exam Browser does it ("create new desktop" kiosk mode).
//!
//! The client process is started a second time on a separate, randomly named Windows desktop
//! and that desktop is switched to. Nothing else runs there: no Explorer shell (taskbar, Start
//! menu, Win+ shortcuts, Alt+Tab switcher, notifications), no other application windows, and
//! programs on the normal desktop can neither show over the exam nor capture or send input to it.
//!
//! The first process stays on the normal desktop as a small supervisor: it switches back to the
//! exam desktop whenever another desktop becomes active (other than the secure desktop of
//! Ctrl+Alt+Del, UAC and the lock screen, which nothing can leave), and when the client exits or
//! crashes it switches back to the normal desktop and closes the exam desktop.
//!
//! After an app update the client exits with `update::RESTART_EXIT_CODE`; the supervisor then
//! starts the (new) exe again, which sets up a fresh exam desktop.
//!
//! Release builds always do this; debug builds only with `PISOMKY_KIOSK=1`.
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_TIMEOUT};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, CreateDesktopW, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop, SwitchDesktop,
    DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, HDESK, UOI_NAME,
};
use windows::Win32::System::Threading::{
    CreateProcessW, GetCurrentThreadId, GetExitCodeProcess, WaitForSingleObject, PROCESS_CREATION_FLAGS,
    PROCESS_INFORMATION, STARTUPINFOW,
};
use windows::Win32::System::Environment::GetCommandLineW;
use windows::core::{HSTRING, PCWSTR, PWSTR};

const GENERIC_ALL: u32 = 0x1000_0000;
const PREFIX: &str = "Pisomky-";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Name of a desktop object.
fn name_of(desk: HDESK) -> Option<String> {
    let mut buf = [0u16; 128];
    let mut needed = 0u32;
    // SAFETY: the buffer size is passed in bytes; the handle is a valid desktop handle.
    unsafe {
        GetUserObjectInformationW(
            HANDLE(desk.0),
            UOI_NAME,
            Some(buf.as_mut_ptr().cast()),
            (buf.len() * 2) as u32,
            Some(&mut needed),
        )
        .ok()?;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..len]))
}

/// Name of the desktop receiving input ("Default" normally). None when it cannot be opened,
/// which means the secure desktop (lock screen, Ctrl+Alt+Del, UAC).
pub fn input_desktop_name() -> Option<String> {
    // SAFETY: the handle is closed right after reading its name.
    unsafe {
        let desk = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS).ok()?;
        let name = name_of(desk);
        let _ = CloseDesktop(desk);
        name
    }
}

/// Name of the desktop this process's windows live on.
pub fn own_desktop_name() -> Option<String> {
    // SAFETY: GetThreadDesktop returns a handle that must not be closed.
    unsafe { GetThreadDesktop(GetCurrentThreadId()).ok().and_then(name_of) }
}

/// Whether this process runs on an exam desktop created by [`launch`].
pub fn on_kiosk_desktop() -> bool {
    own_desktop_name().is_some_and(|n| n.starts_with(PREFIX))
}

/// Called first thing in `main`. On the normal desktop: create the exam desktop, run the client
/// on it, supervise it and return the client's exit code. Returns None when this process should
/// run the client itself (already on an exam desktop, a debug build, or the desktop could not be
/// set up — then the client runs on the normal desktop rather than not at all).
pub fn launch() -> Option<i32> {
    if cfg!(debug_assertions) && std::env::var_os("PISOMKY_KIOSK").is_none_or(|v| v != "1") {
        return None;
    }
    if on_kiosk_desktop() {
        return None;
    }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0) ^ std::process::id();
    let name = format!("{PREFIX}{nonce:08x}");
    // SAFETY: Win32 calls with valid, NUL-terminated strings and local out-structs; every handle
    // obtained here is closed before returning.
    unsafe {
        let original = GetThreadDesktop(GetCurrentThreadId()).ok()?;
        let desk = CreateDesktopW(&HSTRING::from(name.as_str()), PCWSTR::null(), None, DESKTOP_CONTROL_FLAGS(0), GENERIC_ALL, None)
            .inspect_err(|e| log::error!("kiosk: CreateDesktop: {e}"))
            .ok()?;
        let exe = std::env::current_exe().ok()?;
        let mut target = wide(&format!("WinSta0\\{name}"));
        let mut cmdline: Vec<u16> = {
            let p = GetCommandLineW();
            let mut v = p.as_wide().to_vec();
            v.push(0);
            v
        };
        let si = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(target.as_mut_ptr()),
            ..Default::default()
        };
        let mut pi = PROCESS_INFORMATION::default();
        if let Err(e) = CreateProcessW(
            &HSTRING::from(exe.as_os_str()),
            Some(PWSTR(cmdline.as_mut_ptr())),
            None,
            None,
            false,
            PROCESS_CREATION_FLAGS(0),
            None,
            PCWSTR::null(),
            &si,
            &mut pi,
        ) {
            log::error!("kiosk: CreateProcess: {e}");
            let _ = CloseDesktop(desk);
            return None;
        }
        let _ = CloseHandle(pi.hThread);
        let _ = SwitchDesktop(desk);

        // Supervise: bring the exam desktop back whenever another (non-secure) desktop takes
        // input, e.g. Task Manager started from the Ctrl+Alt+Del screen.
        while WaitForSingleObject(pi.hProcess, 250) == WAIT_TIMEOUT {
            if input_desktop_name().is_some_and(|n| n != name) {
                let _ = SwitchDesktop(desk);
            }
        }
        let mut code = 0u32;
        let _ = GetExitCodeProcess(pi.hProcess, &mut code);
        let _ = CloseHandle(pi.hProcess);
        // The switch can fail while the secure desktop is up; retry briefly.
        for _ in 0..40 {
            if SwitchDesktop(original).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        let _ = CloseDesktop(desk);
        if code as i32 == crate::update::RESTART_EXIT_CODE {
            // the exe on disk is the updated one now
            match std::process::Command::new(&exe).args(std::env::args_os().skip(1)).spawn() {
                Ok(_) => return Some(0),
                Err(e) => log::error!("kiosk: restart after update: {e}"),
            }
        }
        Some(code as i32)
    }
}
