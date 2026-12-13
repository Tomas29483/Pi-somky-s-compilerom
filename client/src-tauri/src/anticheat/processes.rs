//! Running processes, lower-cased executable names (without ".exe").
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};

pub struct Procs {
    pub names: Vec<String>,
}

impl Procs {
    /// Name of the first running process that matches exactly.
    pub fn find(&self, names: &[&str]) -> Vec<String> {
        let mut out: Vec<String> = self
            .names
            .iter()
            .filter(|n| names.contains(&n.as_str()))
            .cloned()
            .collect();
        out.sort();
        out.dedup();
        out
    }
}

pub fn snapshot() -> Procs {
    let Ok(mut sys) = System::new() else { return Procs { names: Vec::new() } };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let names = sys
        .processes()
        .values()
        .map(|p| {
            let n = p.name().to_string_lossy().to_lowercase();
            n.strip_suffix(".exe").map(str::to_string).unwrap_or(n)
        })
        .collect();
    Procs { names }
}
