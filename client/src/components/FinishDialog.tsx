// Confirmation before the student ends the exam and closes the app. Ending is final: the server
// does not let them log in again while the exam is open (only the teacher can allow it).
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../bridge.ts';

export function FinishDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => Promise<void> }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);

  return (
    <div className="modal-backdrop" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onCancel(); }}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="finish-title" aria-describedby="finish-text">
        <h2 id="finish-title">{t('student.finish.title')}</h2>
        <div id="finish-text">
          <p className="warning-text">{t('student.finish.warning')}</p>
          <p>{t('student.finish.graded')}</p>
        </div>
        {error && <p className="error" role="alert">{t(error.key, error.params as Record<string, string>)}</p>}
        <div className="row end">
          <button ref={cancel} type="button" onClick={onCancel} disabled={busy}>{t('student.finish.cancel')}</button>
          <button
            type="button"
            className="danger-solid"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
              } catch (e) {
                setError(e instanceof ApiError ? e : new ApiError(0, 'error.internal'));
                setBusy(false);
              }
            }}
          >
            {busy ? t('student.finish.ending') : t('student.finish.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
