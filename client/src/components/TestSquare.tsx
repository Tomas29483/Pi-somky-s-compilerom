// One test as a coloured square: green check, red cross, yellow clock with a warning sign
// (time limit), grey skip (not run). Same component in teacher-ui/src/components/TestSquare.tsx.
import { useTranslation } from 'react-i18next';

/** Runner verdicts, plus SKIP (not run, e.g. after a compile error) and null (not submitted yet). */
export type Verdict = 'OK' | 'WA' | 'RE' | 'TLE' | 'MLE' | 'SE' | 'SKIP' | null;

const WARN = <><path className="ts-warn" d="M17.5 12.4l5 9h-10z" /><path className="ts-warn-mark" d="M17.5 15.6v2.6 M17.5 20.1v.1" /></>;

function Icon({ v }: { v: Verdict }) {
  switch (v) {
    case 'OK': return <path d="M6 12.5l4 4 8-9" />;
    case 'WA': return <path d="M7 7l10 10M17 7L7 17" />;
    case 'RE': return <path d="M12 5.5v8.5 M12 18v.5" />;
    case 'TLE': return <><circle cx="11" cy="11" r="6.5" /><path d="M11 7.5v3.8l2.4 1.6" />{WARN}</>;
    case 'MLE': return <><rect x="5.5" y="6.5" width="11" height="9" rx="1" /><path d="M8.5 4.5v2M11 4.5v2M13.5 4.5v2M8.5 15.5v2M11 15.5v2M13.5 15.5v2" />{WARN}</>;
    case 'SE': return <path d="M9.2 9.2a2.8 2.8 0 1 1 3.6 2.7c-.6.3-.8.8-.8 1.4v.7 M12 17.6v.4" />;
    case 'SKIP': return <path d="M6 7l6 5-6 5z M12 7l6 5-6 5z M18.5 7v10" />;
    default: return null;
  }
}

export function TestSquare({ n, verdict, hint, detail }: { n: number; verdict: Verdict; hint?: string | null; detail?: string }) {
  const { t } = useTranslation();
  const label = verdict === null ? t('tests.pending') : verdict === 'SKIP' ? t('tests.skipped') : t(`verdict.${verdict}`);
  const title = [`${t('tests.testN', { n })}: ${label}`, detail, verdict !== 'OK' ? hint : null].filter(Boolean).join('\n');
  return (
    <span className={`test-square ts-${verdict ?? 'pending'}`} title={title} role="img" aria-label={title}>
      <svg viewBox="0 0 24 24" aria-hidden><Icon v={verdict} /></svg>
    </span>
  );
}
