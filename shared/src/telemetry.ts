// Telemetry protocol shared by the student client (sender), the server (storage + flags)
// and the teacher UI (replay). Every event: { seq, type, ts, taskId?, data }.

/** One text change, relative to the document *before* the whole edit event. */
export type Change = [offset: number, deleteLength: number, insert: string];

export interface EventData {
  /**
   * Editor change. Changes are sorted by offset, descending, so applying them in order is
   * correct (Monaco's IModelContentChange.rangeOffset/rangeLength/text, UTF-16 offsets).
   * p: 1 when the edit came from an (allowed, in-app) paste.
   */
  edit: { c: Change[]; p?: 1 };
  /** Full document, every ~15 s and whenever a task is opened. */
  snapshot: { text: string };
  /** The student opened a task (any kind); taskId is the task. Drives the replay's question lanes. */
  view: Record<string, never>;
  /** Allowed paste of text copied inside the app. */
  paste: { len: number };
  /** Blocked paste from outside the app (system clipboard). */
  paste_blocked: { len: number };
  /** Blocked shortcut such as Alt+Tab, Win, Alt+F4. */
  shortcut_blocked: { combo: string };
  /** WebView focus / visibility (independent source #1). */
  focus: { state: 'focus' | 'blur' | 'visible' | 'hidden' };
  /** Native window check from the Rust side, ~250 ms poll (independent source #2). */
  window: { state: 'in' | 'out'; reason?: 'foreground' | 'desktop' | 'foreign' | 'minimized' | 'covered' | 'locked' };
  /** Result of an anticheat scan. */
  anticheat: {
    check: 'vm' | 'network' | 'llm' | 'capture';
    severity: 0 | 1 | 2 | 3;
    findings: string[];
  };
}

export type EventType = keyof EventData;

export interface TelemetryEvent<T extends EventType = EventType> {
  seq: number;
  type: T;
  /** client clock, ms since epoch */
  ts: number;
  taskId?: number | null;
  data: EventData[T];
}

/** Apply one edit to a document. */
export function applyChanges(text: string, changes: Change[]): string {
  for (const [offset, del, ins] of changes) {
    text = text.slice(0, offset) + ins + text.slice(offset + del);
  }
  return text;
}

/**
 * Latest text of every task from stored edit/snapshot events, in the order they were stored
 * (each session in seq order, sessions one after another). Used to restore unsaved work when a
 * student restarts the client or moves to another laptop. Malformed events are skipped.
 */
export function reconstructDrafts(
  events: Iterable<{ type: string; taskId: number | null; data: unknown }>,
): Map<number, string> {
  const docs = new Map<number, string>();
  for (const e of events) {
    if (e.taskId == null) continue;
    const d = e.data as { text?: unknown; c?: unknown } | null;
    if (e.type === 'snapshot' && typeof d?.text === 'string') docs.set(e.taskId, d.text);
    else if (e.type === 'edit' && Array.isArray(d?.c)) {
      const ok = (d.c as unknown[]).every((c) => Array.isArray(c) && c.length === 3 && Number.isInteger(c[0]) && Number.isInteger(c[1])
        && (c[0] as number) >= 0 && (c[1] as number) >= 0 && typeof c[2] === 'string');
      if (ok) docs.set(e.taskId, applyChanges(docs.get(e.taskId) ?? '', d.c as Change[]));
    }
  }
  return docs;
}

/** Characters inserted by an edit (for burst detection / graphs). */
export function insertedLength(changes: Change[]): number {
  let n = 0;
  for (const c of changes) n += c[2].length;
  return n;
}

export function deletedLength(changes: Change[]): number {
  let n = 0;
  for (const c of changes) n += c[1];
  return n;
}

/** Flag types the server records; the teacher UI translates `flag.<type>`. */
export const FLAG_TYPES = [
  'paste_blocked',
  'shortcut_blocked',
  'left_window',
  'window_sources_disagree',
  'burst_insert',
  'document_diverged',
  'sequence_gap',
  'heartbeat_missing',
  'heartbeat_resumed',
  'session_replaced',
  'anticheat_vm',
  'anticheat_network',
  'anticheat_llm',
  'anticheat_capture',
  'malformed_event',
] as const;

export type FlagType = (typeof FLAG_TYPES)[number];
