// Connection to the exam server.
//
// Every request goes through Rust, which pins the server's certificate and owns the telemetry
// stream (sequence numbers, buffering, resend, heartbeat, native window checks and anticheat
// reports). The student UI works only inside the app: the server refuses exam requests of a
// login without the app's live connection, and there is no browser version of this file.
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

/** Output of a program running in the console: s = 'o' stdout, 'e' stderr. */
export interface TermMessage {
  submissionId: number;
  taskId: number;
  s: 'o' | 'e';
  d: string;
}

export interface Handlers {
  job?: (m: JobMessage) => void;
  term?: (m: TermMessage) => void;
  revoked?: (key: string) => void;
  connection?: (online: boolean) => void;
}

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const bridge = {
  request: (method: string, path: string, body?: unknown) =>
    invoke<{ status: number; body: string }>('api_request', { method, path, body: body === undefined ? null : JSON.stringify(body) }),
  connect: (token: string) => invoke<void>('connect', { token }),
  disconnect: () => invoke<void>('disconnect'),
  /** Queues events; resolves to the seq of the last event queued so far. */
  telemetry: (events: PendingEvent[]) => invoke<number>('telemetry', { events }),
  setExamMode: (active: boolean, keywords: string[]) => invoke<void>('set_exam_mode', { active, keywords }),
  quit: () => invoke<void>('quit'),
  async subscribe(h: Handlers) {
    const un: UnlistenFn[] = [];
    if (h.job) un.push(await listen<JobMessage>('job', (e) => h.job!(e.payload)));
    if (h.term) un.push(await listen<TermMessage>('term', (e) => h.term!(e.payload)));
    if (h.revoked) un.push(await listen<string>('revoked', (e) => h.revoked!(e.payload)));
    if (h.connection) un.push(await listen<boolean>('connection', (e) => h.connection!(e.payload)));
    return () => un.forEach((f) => f());
  },
};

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
    role: 'student', username, password, client: { app: 'tauri' },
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
export const checkUpdate = (): Promise<UpdateInfo> => invoke<UpdateInfo>('check_update');
/** Installs the newer version; the app restarts into it shortly after this resolves. */
export const installUpdate = (): Promise<string> => invoke<string>('install_update');
export const subscribe = (h: Handlers) => bridge.subscribe(h);
export const resetSession = async () => {
  sessionToken = null;
  await bridge.disconnect();
};
