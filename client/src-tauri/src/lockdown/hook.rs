//! WH_KEYBOARD_LL hook, modelled on Safe Exam Browser's KeyboardInterceptor: while the exam is
//! active it swallows Alt+Tab, Alt+Esc, Alt+F4, Alt+Space, Ctrl+Esc, Ctrl+Shift+Esc, the Win and
//! Menu keys, Print Screen, every Win+key combination, and all injected (synthetic) key events,
//! so automation tools cannot type into the exam. (Ctrl+Alt+Del and Win+L are handled by Windows
//! itself and cannot be blocked; the kiosk desktop makes most of the rest harmless anyway.)
//!
//! The hook lives in a helper process (see [`start`]). Windows silently removes a low-level hook
//! that once takes too long to answer (a busy or starved machine is enough), so it is
//! reinstalled every 2 s. Modifier state is tracked here from the hook's own events: swallowed keys never reach Windows' key state, and
//! GetAsyncKeyState lags behind inside the hook.
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT,
    LLKHF_ALTDOWN, LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER,
};

use super::ACTIVE;

static SINK: OnceLock<Mutex<Sender<String>>> = OnceLock::new();
static WIN: AtomicBool = AtomicBool::new(false);
static ALT: AtomicBool = AtomicBool::new(false);
static CTRL: AtomicBool = AtomicBool::new(false);
static SHIFT: AtomicBool = AtomicBool::new(false);

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const VK_TAB: u32 = 0x09;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;
const VK_F4: u32 = 0x73;
const VK_SNAPSHOT: u32 = 0x2C;
const VK_DELETE: u32 = 0x2E;
const VK_APPS: u32 = 0x5D;

fn modifier(vk: u32) -> Option<&'static AtomicBool> {
    match vk {
        0x5B | 0x5C => Some(&WIN),
        0x12 | 0xA4 | 0xA5 => Some(&ALT),
        0x11 | 0xA2 | 0xA3 => Some(&CTRL),
        0x10 | 0xA0 | 0xA1 => Some(&SHIFT),
        _ => None,
    }
}

fn key_name(vk: u32) -> String {
    match vk {
        0x30..=0x39 | 0x41..=0x5A => char::from_u32(vk).map(String::from).unwrap_or_default(),
        VK_TAB => "Tab".into(),
        VK_ESCAPE => "Esc".into(),
        VK_F4 => "F4".into(),
        VK_SPACE => "Space".into(),
        0x25 => "Left".into(),
        0x26 => "Up".into(),
        0x27 => "Right".into(),
        0x28 => "Down".into(),
        v => format!("0x{v:02X}"),
    }
}

/// The blocked combination for this key event, if any.
fn combo(vk: u32, alt_flag: bool) -> Option<String> {
    let win = WIN.load(Ordering::Relaxed);
    let alt = ALT.load(Ordering::Relaxed) || alt_flag;
    let ctrl = CTRL.load(Ordering::Relaxed);
    let shift = SHIFT.load(Ordering::Relaxed);
    if vk == 0x5B || vk == 0x5C {
        return Some("Win".into());
    }
    if vk == VK_APPS {
        return Some("Menu".into());
    }
    if vk == VK_SNAPSHOT {
        return Some("PrintScreen".into());
    }
    if win {
        if modifier(vk).is_some() {
            return Some(String::new()); // Ctrl/Alt/Shift while Win is held: swallow, do not report
        }
        return Some(format!("Win+{}{}", if ctrl { "Ctrl+" } else { "" }, key_name(vk)));
    }
    if alt && matches!(vk, VK_TAB | VK_ESCAPE | VK_F4 | VK_SPACE) {
        return Some(format!("Alt+{}{}", if shift { "Shift+" } else { "" }, key_name(vk)));
    }
    if ctrl && vk == VK_ESCAPE {
        return Some(if shift { "Ctrl+Shift+Esc".into() } else { "Ctrl+Esc".into() });
    }
    None
}

/// Hand a blocked combination to the reporting thread (never blocks the hook).
fn report(combo: String) {
    if let Some(s) = SINK.get() {
        let _ = s.lock().map(|s| s.send(combo));
    }
}

unsafe extern "system" fn proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for WH_KEYBOARD_LL with HC_ACTION, lparam points to a KBDLLHOOKSTRUCT.
        let kb = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        let vk = kb.vkCode;
        let msg = wparam.0 as u32;
        let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
        let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
        let injected = kb.flags.0 & (LLKHF_INJECTED.0 | LLKHF_LOWER_IL_INJECTED.0) != 0;
        if ACTIVE.load(Ordering::Relaxed) && injected {
            if down {
                report("Injected".into());
            }
            return LRESULT(1);
        }
        if let Some(m) = modifier(vk)
            && (down || up)
        {
            m.store(down, Ordering::Relaxed);
        }
        // Ctrl+Alt+Del switches to the secure desktop and the Ctrl/Alt key-ups never arrive here
        if down && vk == VK_DELETE && CTRL.load(Ordering::Relaxed) && ALT.load(Ordering::Relaxed) {
            CTRL.store(false, Ordering::Relaxed);
            ALT.store(false, Ordering::Relaxed);
        }
        if ACTIVE.load(Ordering::Relaxed) {
            let alt_flag = kb.flags.0 & LLKHF_ALTDOWN.0 != 0;
            // releasing a modifier always passes (except Win), so Windows' own state stays sane
            let releasing_modifier = up && modifier(vk).is_some() && vk != 0x5B && vk != 0x5C;
            if !releasing_modifier && let Some(c) = combo(vk, alt_flag) {
                if down && !c.is_empty() {
                    report(c);
                }
                return LRESULT(1);
            }
        }
    }
    // SAFETY: forwarding the unmodified arguments to the next hook.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

fn install() -> Option<HHOOK> {
    // SAFETY: standard hook installation; the callback is a plain function valid for the process lifetime.
    unsafe {
        let module = GetModuleHandleW(None).ok().map(|m| HINSTANCE(m.0));
        SetWindowsHookExW(WH_KEYBOARD_LL, Some(proc), module, 0)
            .inspect_err(|e| log::error!("keyboard hook: {e}"))
            .ok()
    }
}

/// Install the hook on this thread and pump its messages forever. Windows silently removes a
/// low-level hook that once answers too slowly, so it is reinstalled every 2 s.
fn run_hook_loop() -> ! {
    let mut hook = install();
    // SAFETY: a thread timer (no window) posts WM_TIMER to this thread's queue; the message
    // struct is a local; hooks are only (un)installed from this thread.
    unsafe {
        SetTimer(None, 0, 2000, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_TIMER
                && let Some(new) = install()
                && let Some(old) = hook.replace(new)
            {
                let _ = UnhookWindowsHookEx(old);
            }
        }
    }
    std::process::exit(0)
}

/// Entry point of the helper process (`pisomky-client --keyboard-hook`). Reads the exam state
/// from stdin ("1"/"0" lines), writes each blocked combination to stdout, exits when stdin
/// closes (the client is gone).
pub fn helper_main() -> ! {
    let (tx, rx) = channel::<String>();
    let _ = SINK.set(Mutex::new(tx));
    std::thread::spawn(move || {
        let mut out = std::io::stdout().lock();
        for combo in rx {
            if writeln!(out, "{combo}").and_then(|_| out.flush()).is_err() {
                std::process::exit(0);
            }
        }
    });
    std::thread::spawn(|| {
        for line in std::io::stdin().lock().lines() {
            match line.as_deref().map(str::trim) {
                Ok("1") => ACTIVE.store(true, Ordering::SeqCst),
                Ok("0") => ACTIVE.store(false, Ordering::SeqCst),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        std::process::exit(0);
    });
    run_hook_loop()
}

/// stdin of the running helper, to send it the exam state.
static HELPER: Mutex<Option<ChildStdin>> = Mutex::new(None);

/// Tell the helper whether the exam is active (it blocks shortcuts only then).
pub fn set_active(active: bool) {
    if let Ok(mut h) = HELPER.lock()
        && let Some(stdin) = h.as_mut()
    {
        let _ = writeln!(stdin, "{}", if active { 1 } else { 0 }).and_then(|_| stdin.flush());
    }
}

/// Start the hook. It runs in a helper process (this exe with `--keyboard-hook`), not here:
/// while the foreground window belongs to a process that has a low-level keyboard hook of its
/// own, Windows does not call that hook (nor the hooks after it) for keys going to that window,
/// and with WebView2 the exam window is always ours. The helper is restarted if it exits.
/// `report` gets each blocked combination.
pub fn start(report: impl Fn(String) + Send + 'static) {
    std::thread::spawn(move || {
        // auto-repeat and injected floods: report the same combination at most once a second
        let mut last: Option<(String, std::time::Instant)> = None;
        loop {
            let exe = match std::env::current_exe() {
                Ok(e) => e,
                Err(e) => {
                    log::error!("keyboard hook helper: {e}");
                    return;
                }
            };
            let child = Command::new(exe)
                .arg("--keyboard-hook")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
            let mut child = match child {
                Ok(c) => c,
                Err(e) => {
                    log::error!("keyboard hook helper: {e}");
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
            };
            let stdout = child.stdout.take();
            if let Ok(mut h) = HELPER.lock() {
                *h = child.stdin.take();
            }
            set_active(ACTIVE.load(Ordering::SeqCst));
            if let Some(stdout) = stdout {
                for combo in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if last.as_ref().is_some_and(|(c, t)| *c == combo && t.elapsed().as_secs() < 1) {
                        continue;
                    }
                    last = Some((combo.clone(), std::time::Instant::now()));
                    report(combo);
                }
            }
            // the helper exited (killed?): start a new one
            if let Ok(mut h) = HELPER.lock() {
                *h = None;
            }
            let _ = child.kill();
            let _ = child.wait();
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}
