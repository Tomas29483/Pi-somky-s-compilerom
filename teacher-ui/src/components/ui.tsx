import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api.ts';

export function ErrorText({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const e = error instanceof ApiError ? error : new ApiError(0, 'error.internal');
  return <p className="error" role="alert">{t(e.key, e.params as Record<string, string>)}</p>;
}

export function Loading() {
  const { t } = useTranslation();
  return <p className="muted">{t('teacher.common.loading')}</p>;
}

/** Button that runs an async action, shows busy state and its error. */
export function ActionButton(props: {
  onClick: () => Promise<unknown>;
  children: ReactNode;
  kind?: 'primary' | 'danger' | 'plain';
  confirm?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <span className="action">
      <button
        type="button"
        className={props.kind ?? 'plain'}
        disabled={busy || props.disabled}
        onClick={async () => {
          if (props.confirm && !window.confirm(props.confirm)) return;
          setBusy(true);
          setErr(null);
          try {
            await props.onClick();
          } catch (e) {
            setErr(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        {props.children}
      </button>
      <ErrorText error={err} />
    </span>
  );
}

export function SeverityDot({ level }: { level: number }) {
  const { t } = useTranslation();
  if (!level) return <span className="sev sev0" aria-label={t('teacher.flags.none')} />;
  return <span className={`sev sev${level}`} title={t(`teacher.flags.severity${level}`)} aria-label={t(`teacher.flags.severity${level}`)} />;
}

export function fmtTime(v: string | number | null | undefined, lang: string): string {
  if (v === null || v === undefined) return '—';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z'));
  return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDateTime(v: string | null | undefined, lang: string): string {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z'));
  return d.toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' });
}
