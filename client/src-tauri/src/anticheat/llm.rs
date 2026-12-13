//! Local language models: running servers, their APIs on localhost, model files, and (where
//! the software logs prompts) prompts that mention the exam's tasks.
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::processes::Procs;
use super::Report;

const PROCESSES: &[&str] = &[
    "ollama", "ollama app", "ollama_llama_server", "llama-server", "llama-cli", "llama-run", "llamafile", "lm studio",
    "lms", "lmstudio", "koboldcpp", "gpt4all", "jan", "cortex", "cortex-server", "msty", "anythingllm",
    "local-ai", "localai", "llamacpp", "text-generation-launcher", "vllm", "mlc_llm", "nexa", "lemonade-server",
];
/// (port, what usually listens there)
const PORTS: &[(u16, &str)] = &[
    (11434, "Ollama"),
    (1234, "LM Studio"),
    (4891, "GPT4All"),
    (1337, "Jan"),
    (39281, "Jan/Cortex"),
    (5001, "KoboldCpp"),
    (8080, "llama.cpp server"),
    (8000, "OpenAI-compatible server"),
    (3928, "Nitro"),
];
const MODEL_EXT: &[&str] = &["gguf", "ggml", "safetensors", "bin", "llamafile"];
const MIN_MODEL_BYTES: u64 = 200 * 1024 * 1024;

/// GET a path over plain HTTP on localhost; returns the first KB of the response.
fn http_get(port: u16, path: &str) -> Option<String> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(300)).ok()?;
    s.set_read_timeout(Some(Duration::from_millis(800))).ok()?;
    s.set_write_timeout(Some(Duration::from_millis(300))).ok()?;
    write!(s, "GET {path} HTTP/1.0\r\nHost: localhost\r\n\r\n").ok()?;
    let mut buf = vec![0u8; 4096];
    let n = s.read(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf[..n]).into_owned())
}

fn port_open(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

/// Large model files under `dir`, at most `depth` levels deep.
fn find_models(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if out.len() >= 10 {
            return;
        }
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() && depth > 0 {
            find_models(&p, depth - 1, out);
        } else if ft.is_file() {
            let ext = p.extension().and_then(|x| x.to_str()).map(str::to_lowercase).unwrap_or_default();
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            // Ollama stores models as "blobs/sha256-..." without an extension
            let ollama_blob = p.to_string_lossy().contains("blobs") && size >= MIN_MODEL_BYTES;
            if (MODEL_EXT.contains(&ext.as_str()) && size >= MIN_MODEL_BYTES) || ollama_blob {
                out.push(p);
            }
        }
    }
}

/// Log files of LLM software that contain prompts, modified in the last 6 hours.
fn prompt_logs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(l) = env_path("LOCALAPPDATA") {
        dirs.push(l.join("Ollama"));
    }
    if let Some(h) = home() {
        dirs.push(h.join(".ollama").join("logs"));
        dirs.push(h.join(".lmstudio").join("server-logs"));
        dirs.push(h.join(".cache").join("lm-studio").join("server-logs"));
        dirs.push(h.join("jan").join("logs"));
    }
    let recent = SystemTime::now() - Duration::from_secs(6 * 3600);
    let mut out = Vec::new();
    for d in dirs {
        let mut stack = vec![(d, 2u32)];
        while let Some((dir, depth)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                let Ok(m) = e.metadata() else { continue };
                if m.is_dir() && depth > 0 {
                    stack.push((p, depth - 1));
                } else if m.is_file()
                    && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("log") || x.eq_ignore_ascii_case("txt"))
                    && m.modified().is_ok_and(|t| t > recent)
                {
                    out.push(p);
                }
            }
        }
    }
    out
}

/// Exam keywords found in the last 512 KB of a log.
fn keywords_in(path: &Path, keywords: &[String]) -> Vec<String> {
    use std::io::{Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(512 * 1024)));
    let mut buf = Vec::new();
    let _ = f.take(512 * 1024).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).to_lowercase();
    keywords.iter().filter(|k| text.contains(k.as_str())).take(8).cloned().collect()
}

pub fn check(procs: &Procs, keywords: &[String]) -> Report {
    let mut r = Report::new();
    for p in procs.find(PROCESSES) {
        r.add(3, format!("LLM software running: {p}"));
    }
    for &(port, what) in PORTS {
        if !port_open(port) {
            continue;
        }
        let ollama = http_get(port, "/api/tags").is_some_and(|b| b.contains("\"models\""));
        let openai = http_get(port, "/v1/models").is_some_and(|b| b.contains("\"data\"") || b.contains("\"object\""));
        if ollama || openai {
            r.add(3, format!("LLM API on localhost:{port} ({what})"));
        } else if port != 8080 && port != 8000 {
            r.add(1, format!("port {port} open ({what})"));
        }
    }
    let mut models = Vec::new();
    let mut dirs: Vec<(PathBuf, u32)> = Vec::new();
    if let Some(h) = home() {
        dirs.push((h.join(".ollama").join("models"), 3));
        dirs.push((h.join(".lmstudio").join("models"), 4));
        dirs.push((h.join(".cache").join("lm-studio").join("models"), 4));
        dirs.push((h.join(".cache").join("huggingface"), 5));
        dirs.push((h.join("jan").join("models"), 3));
        dirs.push((h.join("Downloads"), 2));
        dirs.push((h.join("Documents"), 2));
        dirs.push((h.join("Desktop"), 2));
    }
    if let Some(l) = env_path("LOCALAPPDATA") {
        dirs.push((l.join("nomic.ai").join("GPT4All"), 2));
    }
    for (d, depth) in dirs {
        find_models(&d, depth, &mut models);
    }
    if !models.is_empty() {
        let names: Vec<String> = models
            .iter()
            .take(5)
            .map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
            .collect();
        r.add(1, format!("model files: {} ({})", models.len(), names.join(", ")));
    }
    if !keywords.is_empty() {
        for log in prompt_logs() {
            let hits = keywords_in(&log, keywords);
            if hits.len() >= 2 {
                r.add(3, format!("prompt log mentions the exam: {} in {}", hits.join(", "), log.display()));
            }
        }
    }
    r
}
