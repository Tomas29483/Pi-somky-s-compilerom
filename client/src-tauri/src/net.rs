//! Connection to the exam server: TLS with the server's public key pinned, the REST proxy for
//! the UI, and the websocket that carries telemetry (buffered, sequence-numbered, resent after
//! a reconnect) and brings back job results, console output and session revocations.
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::Message;

/// Server address and the base64 SHA-256 of its SubjectPublicKeyInfo, fixed at build time
/// (`install-app.sh` prints the pin). Debug builds may override the address at run time
/// (e.g. an SSH tunnel), but the pin always applies.
const SERVER: &str = match option_env!("PISOMKY_SERVER") {
    Some(s) => s,
    None => "https://192.168.10.10",
};
const SPKI_PIN: &str = match option_env!("PISOMKY_SPKI_PIN") {
    Some(s) => s,
    None => "x5gVOedALewj5TX9nbDprrIYCn42sjnjDSFP9vlrGr4=",
};

pub fn server_url() -> String {
    if cfg!(debug_assertions)
        && let Ok(s) = std::env::var("PISOMKY_SERVER") {
            return s.trim_end_matches('/').to_string();
        }
    SERVER.trim_end_matches('/').to_string()
}

// ---- TLS ------------------------------------------------------------------------------------

/// Accepts exactly the pinned key; hostname and CA do not matter (there is no CA and no DNS on
/// the exam network). Handshake signatures are still verified, so the server must hold the key.
#[derive(Debug)]
struct PinnedKey {
    pin: Vec<u8>,
    provider: Arc<CryptoProvider>,
}

pub fn spki_sha256(cert_der: &[u8]) -> Option<[u8; 32]> {
    let (_, cert) = x509_parser::parse_x509_certificate(cert_der).ok()?;
    Some(Sha256::digest(cert.tbs_certificate.subject_pki.raw).into())
}

impl ServerCertVerifier for PinnedKey {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        match spki_sha256(end_entity.as_ref()) {
            Some(h) if h.as_slice() == self.pin.as_slice() => Ok(ServerCertVerified::assertion()),
            Some(_) => Err(rustls::Error::General("server key does not match the pinned key".into())),
            None => Err(rustls::Error::InvalidCertificate(rustls::CertificateError::BadEncoding)),
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// ring provider (no post-quantum key exchange, which nothing here needs; it builds without
/// the cmake/NASM toolchain aws-lc wants).
#[allow(deprecated)]
pub fn crypto_provider() -> CryptoProvider {
    rustls::crypto::ring::default_provider()
}

pub fn tls_config() -> Arc<rustls::ClientConfig> {
    let provider = Arc::new(crypto_provider());
    let pin = base64::engine::general_purpose::STANDARD
        .decode(SPKI_PIN)
        .expect("PISOMKY_SPKI_PIN must be base64");
    let mut cfg = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("TLS versions")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(PinnedKey { pin, provider }))
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Arc::new(cfg)
}

// ---- shared state ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
struct QueuedEvent {
    seq: u64,
    #[serde(rename = "type")]
    kind: String,
    ts: i64,
    #[serde(rename = "taskId")]
    task_id: Option<i64>,
    data: Value,
}

/// An event from the UI, before it gets its sequence number.
#[derive(Debug, Deserialize)]
pub struct IncomingEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub ts: i64,
    #[serde(rename = "taskId")]
    pub task_id: Option<i64>,
    pub data: Value,
}

#[derive(Default)]
struct Telemetry {
    next_seq: u64,
    /// sent or not, until the server acknowledges them
    queue: VecDeque<QueuedEvent>,
    /// highest seq written to the current socket
    sent_up_to: u64,
}

pub struct Net {
    http: reqwest::Client,
    tls: Arc<rustls::ClientConfig>,
    base: String,
    token: Mutex<Option<String>>,
    telemetry: Mutex<Telemetry>,
    wake: Notify,
    /// bumped on every connect/disconnect; a socket loop stops when it no longer matches
    generation: Mutex<u64>,
}

#[derive(Serialize)]
pub struct ApiResponse {
    pub status: u16,
    pub body: String,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Net {
    pub fn new() -> Self {
        let tls = tls_config();
        let http = reqwest::Client::builder()
            .use_preconfigured_tls((*tls).clone())
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(5))
            .no_proxy()
            .build()
            .expect("http client");
        Net {
            http,
            tls,
            base: server_url(),
            token: Mutex::new(None),
            telemetry: Mutex::new(Telemetry { next_seq: 1, ..Default::default() }),
            wake: Notify::new(),
            generation: Mutex::new(0),
        }
    }

    /// REST call to `/api{path}` with the session token.
    pub async fn request(&self, method: &str, path: &str, body: Option<String>) -> Result<ApiResponse, String> {
        if !path.starts_with('/') || path.contains("://") || path.contains("..") {
            return Err("bad path".into());
        }
        let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "bad method")?;
        let mut req = self.http.request(method, format!("{}/api{}", self.base, path));
        if let Some(t) = self.token.lock().unwrap().clone() {
            req = req.bearer_auth(t);
        }
        if let Some(b) = body {
            req = req.header("content-type", "application/json").body(b);
        }
        let res = req.send().await.map_err(|e| {
            log::warn!("request failed: {e}");
            "network".to_string()
        })?;
        let status = res.status().as_u16();
        let body = res.text().await.map_err(|_| "network".to_string())?;
        Ok(ApiResponse { status, body })
    }

    /// GET a file from the API (app updates): the whole body, at most `max` bytes. Slow on a
    /// crowded exam Wi-Fi, hence the long timeout.
    pub async fn download(&self, path: &str, max: u64) -> Result<Vec<u8>, String> {
        let res = self
            .http
            .get(format!("{}/api{}", self.base, path))
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .map_err(|e| {
                log::warn!("download failed: {e}");
                "network".to_string()
            })?;
        if !res.status().is_success() {
            return Err(format!("http {}", res.status().as_u16()));
        }
        if res.content_length().is_some_and(|n| n > max) {
            return Err("too_large".into());
        }
        let body = res.bytes().await.map_err(|_| "network".to_string())?;
        Ok(body.to_vec())
    }

    /// Queue events for the server (sequence numbers are assigned here, in arrival order).
    /// Returns the seq of the last event queued so far: exam requests send it, and the server
    /// waits until everything up to it is stored (the code in the request must be in it).
    pub fn push(&self, events: impl IntoIterator<Item = IncomingEvent>) -> u64 {
        let last = {
            let mut t = self.telemetry.lock().unwrap();
            for e in events {
                let seq = t.next_seq;
                t.next_seq += 1;
                t.queue.push_back(QueuedEvent { seq, kind: e.kind, ts: e.ts, task_id: e.task_id, data: e.data });
            }
            t.next_seq - 1
        };
        self.wake.notify_one();
        last
    }

    /// Event produced by the Rust side itself (window checks, blocked shortcuts, anticheat).
    pub fn push_native(&self, kind: &str, data: Value) {
        if self.token.lock().unwrap().is_none() {
            return;
        }
        self.push([IncomingEvent { kind: kind.into(), ts: now_ms(), task_id: None, data }]);
    }

    /// Start a session: telemetry restarts at seq 1 (the server counts per session).
    pub fn connect(self: &Arc<Self>, app: AppHandle, token: String) {
        *self.token.lock().unwrap() = Some(token.clone());
        *self.telemetry.lock().unwrap() = Telemetry { next_seq: 1, ..Default::default() };
        let generation = {
            let mut g = self.generation.lock().unwrap();
            *g += 1;
            *g
        };
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.socket_loop(app, token, generation).await });
    }

    pub fn disconnect(&self) {
        *self.token.lock().unwrap() = None;
        *self.generation.lock().unwrap() += 1;
        self.wake.notify_one();
    }

    fn current(&self, generation: u64) -> bool {
        *self.generation.lock().unwrap() == generation
    }

    async fn socket_loop(self: Arc<Self>, app: AppHandle, token: String, generation: u64) {
        let mut backoff = Duration::from_millis(500);
        while self.current(generation) {
            match self.session(&app, &token, generation).await {
                Ok(SessionEnd::Revoked(key)) => {
                    if self.current(generation) {
                        let _ = app.emit("revoked", key);
                        self.disconnect();
                    }
                    return;
                }
                Ok(SessionEnd::Stopped) => return,
                Ok(SessionEnd::Lost) => backoff = Duration::from_millis(500),
                Err(e) => log::info!("socket: {e}"),
            }
            let _ = app.emit("connection", false);
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(5));
        }
    }

    async fn session(&self, app: &AppHandle, token: &str, generation: u64) -> Result<SessionEnd, String> {
        let url = url::Url::parse(&self.base).map_err(|e| e.to_string())?;
        let host = url.host_str().ok_or("no host")?.to_string();
        let port = url.port_or_known_default().unwrap_or(443);
        let tcp = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((host.as_str(), port)))
            .await
            .map_err(|_| "connect timeout")?
            .map_err(|e| e.to_string())?;
        tcp.set_nodelay(true).ok();
        let name = ServerName::try_from(host.clone()).map_err(|e| e.to_string())?;
        let tls = tokio_rustls::TlsConnector::from(self.tls.clone())
            .connect(name, tcp)
            .await
            .map_err(|e| e.to_string())?;
        let ws_url = format!("wss://{}:{}/ws", host, port);
        let request = ws_url.into_client_request().map_err(|e| e.to_string())?;
        let (ws, _) = tokio_tungstenite::client_async(request, tls).await.map_err(|e| e.to_string())?;
        let (mut tx, mut rx) = ws.split();

        tx.send(Message::text(json!({ "t": "auth", "token": token }).to_string()))
            .await
            .map_err(|e| e.to_string())?;

        let mut ready = false;
        let mut heartbeat = tokio::time::interval(Duration::from_secs(5));
        let mut flush = tokio::time::interval(Duration::from_millis(300));
        loop {
            if !self.current(generation) {
                let _ = tx.send(Message::Close(None)).await;
                return Ok(SessionEnd::Stopped);
            }
            tokio::select! {
                msg = rx.next() => {
                    let msg = match msg {
                        None => return Ok(SessionEnd::Lost),
                        Some(Err(e)) => return Err(e.to_string()),
                        Some(Ok(m)) => m,
                    };
                    match msg {
                        Message::Text(text) => {
                            let v: Value = serde_json::from_str(text.as_str()).unwrap_or(Value::Null);
                            match v["t"].as_str() {
                                Some("ready") => {
                                    let last = v["lastSeq"].as_u64().unwrap_or(0);
                                    let mut t = self.telemetry.lock().unwrap();
                                    t.queue.retain(|e| e.seq > last);
                                    t.sent_up_to = last;
                                    ready = true;
                                    let _ = app.emit("connection", true);
                                }
                                Some("ack") => {
                                    let up_to = v["upTo"].as_u64().unwrap_or(0);
                                    self.telemetry.lock().unwrap().queue.retain(|e| e.seq > up_to);
                                }
                                Some("job") => { let _ = app.emit("job", v); }
                                // output of a program running in the console (runner/terminal.ts on the server)
                                Some("term") => { let _ = app.emit("term", v); }
                                Some("revoked") => {
                                    let key = v["key"].as_str().unwrap_or("session.revoked.invalid").to_string();
                                    return Ok(SessionEnd::Revoked(key));
                                }
                                _ => {}
                            }
                        }
                        Message::Close(frame) => {
                            if frame.is_some_and(|f| f.code == CloseCode::Library(4001)) {
                                return Ok(SessionEnd::Revoked("session.revoked.invalid".into()));
                            }
                            return Ok(SessionEnd::Lost);
                        }
                        _ => {}
                    }
                }
                _ = heartbeat.tick(), if ready => {
                    tx.send(Message::text(json!({ "t": "hb", "ts": now_ms() }).to_string())).await.map_err(|e| e.to_string())?;
                }
                _ = self.wake.notified() => {}
                _ = flush.tick() => {}
            }
            if ready {
                let batch: Vec<QueuedEvent> = {
                    let t = self.telemetry.lock().unwrap();
                    t.queue.iter().filter(|e| e.seq > t.sent_up_to).take(500).cloned().collect()
                };
                if let Some(last) = batch.last().map(|e| e.seq) {
                    tx.send(Message::text(json!({ "t": "events", "events": batch }).to_string()))
                        .await
                        .map_err(|e| e.to_string())?;
                    self.telemetry.lock().unwrap().sent_up_to = last;
                }
            }
        }
    }
}

enum SessionEnd {
    Revoked(String),
    Stopped,
    Lost,
}
