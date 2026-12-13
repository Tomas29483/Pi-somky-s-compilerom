// Connection to the exam server.
//
// In the Tauri app every request goes through Rust, which pins the server's certificate and
// owns the telemetry stream (sequence numbers, buffering, resend, heartbeat, native window
// checks and anticheat reports). In a plain browser (UI development only) the same interface
// is implemented with fetch/WebSocket through the Vite proxy.
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { EventData, EventType } from '../../shared/src/telemetry.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly key: string;
  readonly params: Record<string, unknown>;
  constructor(status: number, key: string, params: Record<string, unknown> = {}) {
    super(key);
    this.status = status;
    this.key = key;
    this.params = params;
  }
}

/** An event before the sequence number is assigned. */
export interface PendingEvent<T extends EventType = EventType> {
  type: T;
  ts: number;
  taskId: number | null;
  data: EventData[T];
}

export interface JobMessage {
  submissionId: number;
  taskId: number;
  mode: 'run' | 'grade';
  result: any;
}

export interface Handlers {
  job?: (m: JobMessage) => void;
  revoked?: (key: string) => void;
  connection?: (online: boolean) => void;
}

interface Bridge {
  request(method: string, path: string, body?: unknown): Promise<{ status: number; body: string }>;
  connect(token: string): Promise<void>;
  disconnect(): Promise<void>;
  telemetry(events: PendingEvent[]): Promise<void>;
  setExamMode(active: boolean, keywords: string[]): Promise<void>;
  quit(): Promise<void>;
  subscribe(h: Handlers): Promise<() => void>;
}

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const tauriBridge: Bridge = {
  request: (method, path, body) =>
    invoke('api_request', { method, path, body: body === undefined ? null : JSON.stringify(body) }),
  connect: (token) => invoke('connect', { token }),
  disconnect: () => invoke('disconnect'),
  telemetry: (events) => invoke('telemetry', { events }),
  setExamMode: (active, keywords) => invoke('set_exam_mode', { active, keywords }),
  quit: () => invoke('quit'),
  async subscribe(h) {
    const un: UnlistenFn[] = [];
    if (h.job) un.push(await listen<JobMessage>('job', (e) => h.job!(e.payload)));
    if (h.revoked) un.push(await listen<string>('revoked', (e) => h.revoked!(e.payload)));
    if (h.connection) un.push(await listen<boolean>('connection', (e) => h.connection!(e.payload)));
    return () => un.forEach((f) => f());
  },
};

/** Browser implementation (development): same protocol as the Rust side. */
function browserBridge(): Bridge {
  let ws: WebSocket | null = null;
  let token: string | null = null;
  let seq = 0;
  let queue: (PendingEvent & { seq: number })[] = [];
  let sentUpTo = 0;
  let ready = false;
  let hb: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const handlers = new Set<Handlers>();
  const emit = (f: (h: Handlers) => void) => handlers.forEach(f);

  const flush = () => {
    if (!ws || ws.readyState !== WebSocket.OPEN || !ready) return;
    const batch = queue.filter((e) => e.seq > sentUpTo).slice(0, 500);
    if (!batch.length) return;
    ws.send(JSON.stringify({ t: 'events', events: batch }));
    sentUpTo = batch[batch.length - 1]!.seq;
  };

  const open = () => {
    if (!token) return;
    const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = s;
    s.onopen = () => s.send(JSON.stringify({ t: 'auth', token }));
    s.onmessage = (m) => {
      const msg = JSON.parse(String(m.data));
      if (msg.t === 'ready') {
        queue = queue.filter((e) => e.seq > msg.lastSeq);
        sentUpTo = msg.lastSeq;
        ready = true;
        emit((h) => h.connection?.(true));
        flush();
      } else if (msg.t === 'ack') {
        queue = queue.filter((e) => e.seq > msg.upTo);
        flush();
      } else if (msg.t === 'job') emit((h) => h.job?.(msg));
      else if (msg.t === 'revoked') emit((h) => h.revoked?.(msg.key));
    };
    s.onclose = (e) => {
      if (ws !== s) return;
      ready = false;
      ws = null;
      emit((h) => h.connection?.(false));
      if (e.code === 4001) { emit((h) => h.revoked?.('session.revoked.invalid')); return; }
      if (token) retry = setTimeout(open, 2000);
    };
  };

  return {
    async request(method, path, body) {
      const r = await fetch('/api' + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, body: await r.text() };
    },
    async connect(t) {
      token = t;
      seq = 0;
      queue = [];
      sentUpTo = 0;
      open();
      hb = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN && ready) ws.send(JSON.stringify({ t: 'hb', ts: Date.now() }));
        flush();
      }, 5000);
    },
    async disconnect() {
      token = null;
      if (hb) clearInterval(hb);
      if (retry) clearTimeout(retry);
      const s = ws;
      ws = null;
      s?.close();
    },
    async telemetry(events) {
      for (const e of events) queue.push({ ...e, seq: ++seq });
      flush();
    },
    async setExamMode() {},
    async quit() { window.close(); },
    async subscribe(h) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
  };
}

const bridge: Bridge = isTauri ? tauriBridge : browserBridge();

/** The token is also kept here for REST calls made through Rust (Rust adds the header). */
let sessionToken: string | null = null;
let unauthorized: () => void = () => {};
export function onUnauthorized(fn: () => void) {
  unauthorized = fn;
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: { status: number; body: string };
  try {
    r = await bridge.request(method, path, body);
  } catch {
    throw new ApiError(0, 'student.error.network');
  }
  let j: any = {};
  try { j = r.body ? JSON.parse(r.body) : {}; } catch { /* not JSON */ }
  if (r.status < 200 || r.status >= 300) {
    if (r.status === 401 && path !== '/auth/login') unauthorized();
    throw new ApiError(r.status, j?.error?.key ?? 'error.internal', j?.error?.params ?? {});
  }
  return j as T;
}

export async function login(username: string, password: string) {
  const r = await api<{ token: string; displayName: string }>('POST', '/auth/login', {
    role: 'student', username, password, client: { app: isTauri ? 'tauri' : 'browser' },
  });
  sessionToken = r.token;
  await bridge.connect(r.token);
  return r;
}

export async function logout() {
  await api('POST', '/auth/logout').catch(() => {});
  sessionToken = null;
  await bridge.disconnect();
}

export const hasSession = () => sessionToken !== null;
export const sendTelemetry = (events: PendingEvent[]) => bridge.telemetry(events);
export const setExamMode = (active: boolean, keywords: string[]) => bridge.setExamMode(active, keywords);
export const quit = () => bridge.quit();

/** App updates from the server (Tauri only; see src-tauri/src/update.rs). */
export interface UpdateInfo { current: string; latest: string | null; available: boolean }
export const checkUpdate = (): Promise<UpdateInfo | null> => (isTauri ? invoke<UpdateInfo>('check_update') : Promise.resolve(null));
/** Installs the newer version; the app restarts into it shortly after this resolves. */
export const installUpdate = (): Promise<string> => invoke<string>('install_update');
export const subscribe = (h: Handlers) => bridge.subscribe(h);
export const resetSession = async () => {
  sessionToken = null;
  await bridge.disconnect();
};
