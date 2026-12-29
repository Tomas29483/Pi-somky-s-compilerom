import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { SeverityDot } from './ui.tsx';
import { FLAG_CATEGORIES, flagCategory, type FlagCategory } from '../../../shared/src/telemetry.ts';

export interface FlagRow {
  id: number;
  studentId: number;
  displayName: string;
  type: string;
  severity: number;
  details: Record<string, any> | null;
  at: string;
}

/** Human-readable details for a flag: "len 120", "3 s", findings... */
export function FlagDetails({ f }: { f: FlagRow }) {
  const { t, i18n } = useTranslation();
  const d = f.details ?? {};
  const parts: string[] = [];
  const nf = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  if (typeof d.len === 'number') parts.push(t('teacher.flags.d.chars', { count: d.len }));
  if (typeof d.chars === 'number') parts.push(t('teacher.flags.d.chars', { count: d.chars }));
  if (typeof d.ms === 'number') parts.push(t('teacher.flags.d.seconds', { n: nf.format(d.ms / 1000) }));
  if (typeof d.sinceMs === 'number') parts.push(t('teacher.flags.d.seconds', { n: nf.format(d.sinceMs / 1000) }));
  if (typeof d.gapMs === 'number') parts.push(t('teacher.flags.d.seconds', { n: nf.format(d.gapMs / 1000) }));
  if (d.combo) parts.push(String(d.combo));
  if (d.reason) parts.push(t(`teacher.flags.reason.${d.reason}`, { defaultValue: String(d.reason) }));
  if (d.source) parts.push(t(`teacher.flags.source.${d.source}`));
  if (d.outSource) parts.push(t(`teacher.flags.source.${d.outSource}`));
  if (typeof d.expected === 'number' && typeof d.got === 'number') parts.push(`#${d.expected} → #${d.got}`);
  if (Array.isArray(d.findings)) parts.push(d.findings.join(', '));
  return <span className="muted">{parts.join(' · ')}</span>;
}

/**
 * Flags grouped by category (pasting, shortcuts, leaving the window, screen sharing, ...): one
 * expandable section per category with the number of flags, how many students they concern and
 * the highest severity. Categories without flags stay listed (dimmed), so it is clear what is watched.
 */
export function FlagGroups({ flags, renderItem, perStudent = true }: {
  flags: FlagRow[];
  renderItem: (f: FlagRow) => ReactNode;
  /** show "n students" in the summaries (the live view; not in one student's replay) */
  perStudent?: boolean;
}) {
  const { t } = useTranslation();
  const groups = new Map<FlagCategory, FlagRow[]>();
  for (const c of [...Object.keys(FLAG_CATEGORIES), 'other'] as FlagCategory[]) groups.set(c, []);
  for (const f of flags) groups.get(flagCategory(f.type))!.push(f);
  const list = [...groups.entries()]
    .filter(([c, fs]) => c !== 'other' || fs.length)
    .map(([c, fs]) => ({ c, fs, sev: Math.max(0, ...fs.map((f) => f.severity)) }))
    .sort((a, b) => (b.fs.length ? 1 : 0) - (a.fs.length ? 1 : 0) || b.sev - a.sev || b.fs.length - a.fs.length);
  return (
    <div className="flag-groups">
      {list.map(({ c, fs, sev }) => {
        const students = new Set(fs.map((f) => f.studentId)).size;
        return (
          <details key={c} className={`flag-group ${fs.length ? '' : 'empty'}`}>
            <summary>
              <SeverityDot level={sev} />
              <span className="fg-name">{t(`teacher.flags.cat.${c}`)}</span>
              {perStudent && fs.length > 0 && <span className="muted small">{t('teacher.flags.students', { count: students })}</span>}
              <span className="count">{fs.length}</span>
            </summary>
            {fs.length > 0 && <ul>{[...fs].reverse().slice(0, 300).map((f) => <li key={f.id}>{renderItem(f)}</li>)}</ul>}
          </details>
        );
      })}
    </div>
  );
}
