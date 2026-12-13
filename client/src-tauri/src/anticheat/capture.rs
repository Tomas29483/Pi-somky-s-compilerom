//! Software that can share, record or read the screen.
use super::processes::Procs;
use super::Report;

/// Remote control / remote desktop: someone else can see and drive this computer.
const REMOTE: &[&str] = &[
    "anydesk", "teamviewer", "teamviewer_service", "tv_w32", "tv_x64", "rustdesk", "parsecd", "parsec",
    "remoting_host", "remote_assistance_host", "winvnc", "tvnserver", "vncserver", "uvnc_service", "winvnc4",
    "srservice", "strwinclt", "quickassist", "msra", "supremo", "ammyy_admin", "aeroadmin", "zohoassist",
];
/// Meeting / chat apps that can share the screen.
const SHARING: &[&str] = &["zoom", "ms-teams", "teams", "discord", "skype", "slack", "webex", "ciscocollabhost", "googlemeet"];
/// Recording, screenshot and OCR tools.
const RECORDING: &[&str] = &[
    "obs64", "obs32", "obs", "streamlabs obs", "xsplit.core", "bandicam", "sharex", "greenshot", "lightshot",
    "snagit32", "snagiteditor", "screentogif", "powertoys.powerocr", "flameshot", "screenpresso", "action_x64",
    "camtasia", "loom", "picpick",
];
const SNIPPING: &[&str] = &["snippingtool", "screenclippinghost"];

pub fn check(procs: &Procs) -> Report {
    let mut r = Report::new();
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
        // SAFETY: plain Win32 call without pointers.
        if unsafe { GetSystemMetrics(SM_REMOTESESSION) } != 0 {
            r.add(3, "remote desktop session");
        }
    }
    for p in procs.find(REMOTE) {
        r.add(3, format!("remote control: {p}"));
    }
    for p in procs.find(SHARING) {
        r.add(2, format!("screen sharing possible: {p}"));
    }
    for p in procs.find(RECORDING) {
        r.add(2, format!("screen capture: {p}"));
    }
    for p in procs.find(SNIPPING) {
        r.add(1, format!("screenshot tool: {p}"));
    }
    r
}
