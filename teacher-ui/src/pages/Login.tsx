import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post, setToken } from '../api.ts';
import { ErrorText } from '../components/ui.tsx';

export function Login({ onLogin }: { onLogin: (me: { displayName: string }) => void }) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const r = await post<{ token: string; displayName: string }>('/auth/login', { role: 'teacher', username, password });
            setToken(r.token);
            onLogin({ displayName: r.displayName });
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>{t('teacher.app.title')}</h1>
        <label>
          {t('teacher.login.username')}
          <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label>
          {t('teacher.login.password')}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <ErrorText error={error} />
        <button className="primary" disabled={busy}>{t('teacher.login.submit')}</button>
      </form>
    </div>
  );
}
