import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, login } from '../bridge.ts';

export function Login({ message, onLogin }: { message?: string; onLogin: (displayName: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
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
      <button className="primary" disabled={busy}>{t('student.login.submit')}</button>
    </form>
  );
}
