//! Self-update from the exam server (only on the login screen, never during an exam).
//!
//! The server publishes the latest version (GET /api/client/latest: version, size, sha256 and a
//! signature) and the exe itself (GET /api/client/download), both over the pinned connection.
//! The exe is accepted only when its signature checks out against the public key built into this
//! app (`updater.pub`, made by `tauri signer generate`; the private key stays on the computer that
//! builds releases), so neither the server nor anyone on the network can install a program of
//! their own.
//!
//! The app is installed per user (NSIS currentUser), so it can replace its own exe without admin
//! rights: the running exe is renamed to `.old` (Windows allows renaming a running exe), the new
//! one is put in its place, and the app restarts. Under the kiosk supervisor (kiosk.rs) the app
//! exits with [`RESTART_EXIT_CODE`] and the supervisor starts the new exe.
use std::path::PathBuf;

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::net::Net;

/// Public half of the update signing key (base64 of the minisign public key file).
const PUBLIC_KEY: &str = include_str!("../updater.pub");
/// Exit code that asks the kiosk supervisor to start the (new) exe again.
pub const RESTART_EXIT_CODE: i32 = 75;
/// Larger than any real build; a bound against filling the disk.
const MAX_SIZE: u64 = 200 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct Latest {
    version: String,
    size: u64,
    sha256: String,
    signature: String,
}

#[derive(Debug, Serialize)]
pub struct UpdateInfo {
    current: String,
    latest: Option<String>,
    available: bool,
}

fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.trim().split('.').map(|p| p.parse::<u64>().ok());
    let r = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(r)
}

/// Whether `latest` is a higher version than `current`.
pub fn is_newer(latest: &str, current: &str) -> bool {
    matches!((parse_version(latest), parse_version(current)), (Some(l), Some(c)) if l > c)
}

async fn latest(net: &Net) -> Result<Option<Latest>, String> {
    let r = net.request("GET", "/client/latest", None).await?;
    match r.status {
        200 => serde_json::from_str(&r.body).map(Some).map_err(|_| "bad_response".to_string()),
        404 => Ok(None),
        s => Err(format!("http {s}")),
    }
}

pub async fn check(net: &Net, current: &str) -> Result<UpdateInfo, String> {
    let l = latest(net).await?;
    let available = l.as_ref().is_some_and(|l| is_newer(&l.version, current));
    Ok(UpdateInfo { current: current.to_string(), latest: l.map(|l| l.version), available })
}

/// Checks a signature made by `tauri signer sign` (base64 of a minisign signature file).
pub fn verify_signature(data: &[u8], signature_b64: &str, public_key_b64: &str) -> Result<(), String> {
    let b64 = |s: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(s.trim())
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or_else(|| "bad_signature".to_string())
    };
    let key = minisign_verify::PublicKey::decode(&b64(public_key_b64)?).map_err(|_| "bad_public_key")?;
    let sig = minisign_verify::Signature::decode(&b64(signature_b64)?).map_err(|_| "bad_signature")?;
    key.verify(data, &sig, true).map_err(|_| "bad_signature".to_string())
}

fn sibling(exe: &std::path::Path, ext: &str) -> PathBuf {
    let mut p = exe.as_os_str().to_owned();
    p.push(ext);
    PathBuf::from(p)
}

/// Puts `data` in place of the running exe, keeping the old one as `<exe>.old`.
fn replace_exe(data: &[u8]) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let new = sibling(&exe, ".new");
    let old = sibling(&exe, ".old");
    std::fs::write(&new, data).map_err(|e| {
        log::warn!("update: cannot write {}: {e}", new.display());
        "not_writable".to_string()
    })?;
    let _ = std::fs::remove_file(&old);
    if let Err(e) = std::fs::rename(&exe, &old) {
        let _ = std::fs::remove_file(&new);
        log::warn!("update: cannot move the running exe: {e}");
        return Err("not_writable".into());
    }
    if let Err(e) = std::fs::rename(&new, &exe) {
        let _ = std::fs::rename(&old, &exe);
        log::warn!("update: cannot put the new exe in place: {e}");
        return Err("not_writable".into());
    }
    Ok(())
}

/// Download, verify and install the latest version. On success the caller restarts the app.
pub async fn install(net: &Net, current: &str) -> Result<String, String> {
    let l = latest(net).await?.ok_or("none")?;
    if !is_newer(&l.version, current) {
        return Err("up_to_date".into());
    }
    if l.size > MAX_SIZE {
        return Err("too_large".into());
    }
    let data = net.download("/client/download", l.size).await?;
    if data.len() as u64 != l.size || hex(&Sha256::digest(&data)) != l.sha256.to_ascii_lowercase() {
        return Err("corrupt".into());
    }
    verify_signature(&data, &l.signature, PUBLIC_KEY)?;
    replace_exe(&data)?;
    log::info!("update: installed {} (was {current})", l.version);
    Ok(l.version)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Removes what an earlier update left behind (best effort: the old exe may still be running).
pub fn cleanup() {
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::fs::remove_file(sibling(&exe, ".old"));
        let _ = std::fs::remove_file(sibling(&exe, ".new"));
    }
}

/// Start the new exe and end this process.
pub fn restart(app: &tauri::AppHandle) {
    #[cfg(windows)]
    if crate::kiosk::on_kiosk_desktop() {
        // the kiosk supervisor on the normal desktop starts the new exe
        app.exit(RESTART_EXIT_CODE);
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::process::Command::new(exe).args(std::env::args_os().skip(1)).spawn();
    }
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(is_newer("0.2.0", "0.1.9"));
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.0.9", "0.1.0"));
        assert!(!is_newer("garbage", "0.1.0"));
        assert!(!is_newer("0.2", "0.1.0"));
    }
}
