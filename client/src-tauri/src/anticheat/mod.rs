//! Anticheat checks. They only collect evidence and report it silently as `anticheat` telemetry
//! events ({ check, severity 0–3, findings }); nothing here blocks, warns or changes behaviour.
//! Each check runs when the exam starts and then every minute; a report is sent when its result
//! changes (the first one always, so the teacher sees that the check ran).
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;

use crate::net::Net;

mod capture;
mod llm;
mod network;
mod processes;
mod vm;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub severity: u8,
    pub findings: Vec<String>,
}

impl Report {
    pub fn new() -> Self {
        Report { severity: 0, findings: Vec::new() }
    }
    pub fn add(&mut self, severity: u8, finding: impl Into<String>) {
        self.severity = self.severity.max(severity);
        let f = finding.into();
        if !self.findings.contains(&f) {
            self.findings.push(f);
        }
    }
}

/// Words from the exam's tasks, for spotting prompts about the exam in local LLM logs.
pub static KEYWORDS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn start(net: Arc<Net>) {
    std::thread::spawn(move || {
        let mut last: HashMap<&'static str, Report> = HashMap::new();
        loop {
            if !crate::lockdown::is_active() {
                last.clear();
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }
            let procs = processes::snapshot();
            let keywords = KEYWORDS.lock().map(|k| k.clone()).unwrap_or_default();
            let results: [(&'static str, Report); 4] = [
                ("vm", vm::check(&procs)),
                ("network", network::check()),
                ("llm", llm::check(&procs, &keywords)),
                ("capture", capture::check(&procs)),
            ];
            for (name, report) in results {
                if !crate::lockdown::is_active() {
                    break;
                }
                if last.get(name) != Some(&report) {
                    net.push_native(
                        "anticheat",
                        json!({ "check": name, "severity": report.severity, "findings": report.findings }),
                    );
                    last.insert(name, report);
                }
            }
            for _ in 0..60 {
                if !crate::lockdown::is_active() {
                    break;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    });
}
