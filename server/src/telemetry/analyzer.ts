// Turns a student's telemetry stream into flags for the teacher. One instance per connection.
// Flags are leads, not proof; they are never shown to the student.
import { applyChanges, insertedLength, type TelemetryEvent, type EventData, type FlagType } from '../../../shared/src/telemetry.ts';

export interface Flag {
  type: FlagType;
  severity: 1 | 2 | 3;
  details: Record<string, unknown>;
}

/** Typed (not pasted) insertions longer than this in one edit look like injected text. */
const BURST_CHARS = 80;
/** Out-of-window episodes shorter than this are ignored (focus flicker). */
const MIN_OUT_MS = 1000;
/** One source says "out" while the other says "in" for longer than this: possible tampering. */
const DISAGREE_MS = 3000;

interface OutState {
  /** client time the source reported "out", null while "in" */
  since: number | null;
  reason?: string;
  /** whether the other source was also out at some point during this episode */
  confirmed: boolean;
}

export class Analyzer {
  /** reconstructed document per task, from the last snapshot + edits since */
  private docs = new Map<number, string>();
  private out: Record<'native' | 'web', OutState> = {
    native: { since: null, confirmed: false },
    web: { since: null, confirmed: false },
  };

  feed(e: TelemetryEvent): Flag[] {
    const flags: Flag[] = [];
    const task = e.taskId ?? 0;
    switch (e.type) {
      case 'snapshot': {
        const d = e.data as EventData['snapshot'];
        const known = this.docs.get(task);
        if (known !== undefined && known !== d.text) {
          flags.push({
            type: 'document_diverged', severity: 3,
            details: { taskId: task, seq: e.seq, expectedLength: known.length, actualLength: d.text.length },
          });
        }
        this.docs.set(task, d.text);
        break;
      }
      case 'edit': {
        const d = e.data as EventData['edit'];
        const doc = this.docs.get(task);
        if (doc !== undefined) this.docs.set(task, applyChanges(doc, d.c));
        const ins = insertedLength(d.c);
        if (!d.p && ins >= BURST_CHARS) {
          flags.push({ type: 'burst_insert', severity: 2, details: { taskId: task, seq: e.seq, chars: ins } });
        }
        break;
      }
      case 'paste_blocked': {
        const d = e.data as EventData['paste_blocked'];
        flags.push({ type: 'paste_blocked', severity: 2, details: { taskId: task, seq: e.seq, len: d.len } });
        break;
      }
      case 'shortcut_blocked': {
        const d = e.data as EventData['shortcut_blocked'];
        flags.push({ type: 'shortcut_blocked', severity: 1, details: { seq: e.seq, combo: d.combo } });
        break;
      }
      case 'window': {
        const d = e.data as EventData['window'];
        this.transition('native', d.state === 'out', e, d.reason, flags);
        break;
      }
      case 'focus': {
        const d = e.data as EventData['focus'];
        this.transition('web', d.state === 'blur' || d.state === 'hidden', e, d.state, flags);
        break;
      }
      case 'anticheat': {
        const d = e.data as EventData['anticheat'];
        if (d.severity > 0) {
          flags.push({
            type: `anticheat_${d.check}` as FlagType,
            severity: Math.min(3, d.severity) as 1 | 2 | 3,
            details: { seq: e.seq, findings: d.findings.slice(0, 20) },
          });
        }
        break;
      }
    }
    return flags;
  }

  private transition(src: 'native' | 'web', isOut: boolean, e: TelemetryEvent, reason: string | undefined, flags: Flag[]) {
    const me = this.out[src];
    const other = this.out[src === 'native' ? 'web' : 'native'];
    if (isOut && me.since === null) {
      me.since = e.ts;
      me.reason = reason;
      me.confirmed = other.since !== null;
      if (other.since !== null) other.confirmed = true;
      return;
    }
    if (!isOut && me.since !== null) {
      const ms = e.ts - me.since;
      // when both sources saw it, report it once (from the native check)
      if (ms >= MIN_OUT_MS && (src === 'native' || !me.confirmed)) {
        flags.push({
          type: 'left_window', severity: ms > 30_000 ? 3 : 2,
          details: { source: src, ms, reason: me.reason, from: me.since, to: e.ts },
        });
      }
      if (!me.confirmed && ms >= DISAGREE_MS) {
        flags.push({ type: 'window_sources_disagree', severity: 3, details: { outSource: src, ms, from: me.since, to: e.ts } });
      }
      me.since = null;
    }
  }
}
