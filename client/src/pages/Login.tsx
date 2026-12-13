import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, checkUpdate, installUpdate, login } from '../bridge.ts';

type UpdateState =
  | { phase: 'none'; current?: string }
  | { phase: 'installing' | 'restarting'; current: string; latest: string }
  | { phase: 'failed'; current: string; latest: string; reason: string };

/** One check per app start: a failed update is not retried on every return to this screen. */
let updateOnce: Promise<UpdateState> | null = null;

/** Updates the app from the server before anyone logs in (never during an exam). */
function useUpdate(): UpdateState {
  const [state, setState] = useState<UpdateState>({ phase: 'none' });
  useEffect(() => {
    let live = true;
    updateOnce ??= (async (): Promise<UpdateState> => {
      const info = await checkUpdate().catch(() => null);
      if (!info) return { phase: 'none' };
      if (!info.available || !info.latest) return { phase: 'none', current: info.current };
      const base = { current: info.current, latest: info.latest };
      if (live) setState({ phase: 'installing', ...base });
      try {
        await installUpdate();
        return { phase: 'restarting', ...base };
      } catch (e) {
        return { phase: 'failed', ...base, reason: String(e) };
      }
    })();
    void updateOnce.then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, []);
  return state;
}

export function Login({ message, onLogin }: { message?: string; onLogin: (displayName: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const update = useUpdate();
  const updating = update.phase === 'installing' || update.phase === 'restarting';
  return (
    <form
      className="card narrow"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await login(username.trim(), password);
          setPassword('');
          await onLogin(r.displayName);
        } catch (err) {
          setError(err instanceof ApiError ? err : new ApiError(0, 'error.internal'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1>{t('student.app.title')}</h1>
      {update.phase === 'installing' && <p className="notice" role="status">{t('student.update.installing', { version: update.latest })}</p>}
      {update.phase === 'restarting' && <p className="notice" role="status">{t('student.update.restarting', { version: update.latest })}</p>}
      {update.phase === 'failed' && (
        <p className="notice" role="status">
          {t(update.reason === 'not_writable' ? 'student.update.notWritable' : 'student.update.failed', { version: update.latest })}
        </p>
      )}
      {message && !error && <p className="notice">{t(message, { defaultValue: t('session.revoked.invalid') })}</p>}
      <label>
        {t('student.login.username')}
        <input autoFocus autoComplete="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required />
      </label>
      <label>
        {t('student.login.password')}
        <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      {error && <p className="error" role="alert">{t(error.key, error.params as Record<string, string>)}</p>}
      <button className="primary" disabled={busy || updating}>{t('student.login.submit')}</button>
      {update.current && <p className="muted small version">{t('student.update.version', { version: update.current })}</p>}
    </form>
  );
}
