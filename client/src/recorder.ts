// Editor telemetry and the in-app clipboard.
//
// - Every editor change becomes an `edit` event (changes relative to the pre-edit document,
//   descending offsets, exactly what applyChanges() replays). Pastes allowed by the guard
//   below are marked with p: 1.
// - Snapshots of the current task every ~15 s (when it changed) and on task switch.
// - WebView focus/visibility changes (independent of the native window check in Rust).
// - Pastes: only text copied inside the app may be pasted. Anything else is blocked and
//   logged as paste_blocked. Drag-and-drop of outside text is treated the same way.
import type { Change, EventData, EventType } from '../../shared/src/telemetry.ts';
import { sendTelemetry, type PendingEvent } from './bridge.ts';

let buffer: PendingEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let active = false;

export function record<T extends EventType>(type: T, data: EventData[T], taskId: number | null = currentTask) {
  if (!active) return;
  buffer.push({ type, ts: Date.now(), taskId, data } as PendingEvent);
  timer ??= setTimeout(flush, 150);
}

export function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!buffer.length) return;
  const b = buffer;
  buffer = [];
  void sendTelemetry(b);
}

/**
 * Sends everything recorded so far and returns the seq of the last event. Run, submit and
 * finish send it with the code: the server waits until telemetry up to it is stored and accepts
 * only code that the telemetry holds.
 */
export function syncPoint(): Promise<number> {
  if (timer) clearTimeout(timer);
  timer = null;
  const b = buffer;
  buffer = [];
  return sendTelemetry(b);
}

// ---- current task and snapshots -------------------------------------------------------------

let currentTask: number | null = null;
const lastSnapshot = new Map<number, string>();
let getText: (taskId: number) => string | null = () => null;

/** The editor registers how to read a task's text (for snapshots). */
export function setTextSource(fn: (taskId: number) => string | null) {
  getText = fn;
}

export function snapshot(taskId: number, force = false) {
  const text = getText(taskId);
  if (text === null) return;
  if (!force && lastSnapshot.get(taskId) === text) return;
  lastSnapshot.set(taskId, text);
  record('snapshot', { text }, taskId);
}

/** The student opened a task of any kind (code tasks also get setCurrentTask). */
export function viewTask(taskId: number) {
  record('view', {}, taskId);
}

export function setCurrentTask(taskId: number | null) {
  if (currentTask !== null && currentTask !== taskId) snapshot(currentTask);
  currentTask = taskId;
  if (taskId !== null) snapshot(taskId);
}

export function editChanges(taskId: number, changes: { rangeOffset: number; rangeLength: number; text: string }[], pasted: boolean) {
  const c: Change[] = changes
    .map((x) => [x.rangeOffset, x.rangeLength, x.text] as Change)
    .sort((a, b) => b[0] - a[0]);
  record('edit', pasted ? { c, p: 1 } : { c }, taskId);
}

// ---- clipboard guard ------------------------------------------------------------------------

/** Text last copied/cut inside the app; the only text that may be pasted. */
let internalClipboard: string | null = null;
const norm = (s: string) => s.replace(/\r\n/g, '\n');

export function setInternalClipboard(text: string) {
  internalClipboard = norm(text);
}

/** Whether pasted text came from inside the app. */
export function pasteAllowed(text: string) {
  return internalClipboard !== null && norm(text) === internalClipboard;
}

// ---- lifecycle ------------------------------------------------------------------------------

let cleanup: (() => void) | null = null;

/** Start recording for an exam. Returns nothing; call stopRecording() when the exam screen goes. */
export function startRecording() {
  if (active) return;
  active = true;
  const onFocus = () => record('focus', { state: 'focus' }, null);
  const onBlur = () => record('focus', { state: 'blur' }, null);
  const onVis = () => record('focus', { state: document.visibilityState === 'visible' ? 'visible' : 'hidden' }, null);

  // copy/cut anywhere in the app fills the in-app clipboard (the editor sets it itself)
  const onCopy = (e: ClipboardEvent) => {
    if ((e.target as HTMLElement | null)?.closest?.('.monaco-editor')) return; // the editor handles its own
    const sel = window.getSelection()?.toString();
    const el = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
    const fromField = el && 'selectionStart' in el && el.selectionStart !== null && el.selectionEnd !== null
      ? el.value.slice(el.selectionStart, el.selectionEnd) : '';
    const text = fromField || sel;
    if (text) setInternalClipboard(text);
  };
  // pastes outside the editor (answers, program input); the editor has its own handler
  const onPaste = (e: ClipboardEvent) => {
    if ((e.target as HTMLElement | null)?.closest?.('.monaco-editor')) return;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!pasteAllowed(text)) {
      e.preventDefault();
      e.stopPropagation();
      record('paste_blocked', { len: text.length });
    } else record('paste', { len: text.length });
  };
  const onDrop = (e: DragEvent) => {
    // text dragged from another program has no in-app source
    const text = e.dataTransfer?.getData('text/plain') ?? '';
    if (text && !pasteAllowed(text)) {
      e.preventDefault();
      e.stopPropagation();
      record('paste_blocked', { len: text.length });
    }
  };
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  };

  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVis);
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);
  document.addEventListener('paste', onPaste, true);
  document.addEventListener('drop', onDrop, true);
  document.addEventListener('dragover', onDragOver, true);
  const snapTimer = setInterval(() => { if (currentTask !== null) snapshot(currentTask); }, 15_000);

  cleanup = () => {
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVis);
    document.removeEventListener('copy', onCopy, true);
    document.removeEventListener('cut', onCopy, true);
    document.removeEventListener('paste', onPaste, true);
    document.removeEventListener('drop', onDrop, true);
    document.removeEventListener('dragover', onDragOver, true);
    clearInterval(snapTimer);
  };
}

export function stopRecording() {
  if (currentTask !== null) snapshot(currentTask);
  flush();
  cleanup?.();
  cleanup = null;
  active = false;
  currentTask = null;
  lastSnapshot.clear();
}

// ---- WebView shortcuts ----------------------------------------------------------------------

/**
 * Browser shortcuts that would reload, print, open devtools or navigate the WebView. Blocked
 * always (also outside exams); during an exam each attempt is logged. Window-level shortcuts
 * (Alt+Tab, Win, ...) are handled by the keyboard hook in Rust.
 */
export function installShortcutGuard() {
  const blocked = (e: KeyboardEvent): string | null => {
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const mod = (e.ctrlKey ? 'Ctrl+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.altKey ? 'Alt+' : '');
    if (['F5', 'F7', 'F11', 'F12', 'BrowserBack', 'BrowserForward', 'BrowserRefresh'].includes(k)) return mod + k;
    if (e.altKey && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home')) return mod + k;
    if (e.ctrlKey && ['R', 'P', 'S', 'O', 'N', 'T', 'W', 'J', 'U', '+', '-', '=', '0'].includes(k)) return mod + k;
    if (e.ctrlKey && e.shiftKey && ['I', 'J', 'C', 'R', 'P', 'N', 'T', 'Delete'].includes(k)) return mod + k;
    return null;
  };
  window.addEventListener('keydown', (e) => {
    const combo = blocked(e);
    if (!combo) return;
    e.preventDefault();
    e.stopPropagation();
    record('shortcut_blocked', { combo });
  }, true);
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  // Ctrl+wheel zoom
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
}
