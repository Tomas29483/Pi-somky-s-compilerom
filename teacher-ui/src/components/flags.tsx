import { useTranslation } from 'react-i18next';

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
