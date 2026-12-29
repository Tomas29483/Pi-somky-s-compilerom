import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, logout, onUnauthorized, quit, resetSession, subscribe } from './bridge.ts';
import { Login } from './pages/Login.tsx';
import { Exam, type ExamData } from './pages/Exam.tsx';
import { LanguageSwitch } from './components/LanguageSwitch.tsx';
import { disposeModels } from './components/CodeEditor.tsx';

type Screen =
  | { s: 'login'; message?: string }
  | { s: 'waiting' }
  | { s: 'exam'; data: ExamData }
  | { s: 'ended' };

export function App() {
  const { t } = useTranslation();
  const [screen, setScreen] = useState<Screen>({ s: 'login' });
  const [name, setName] = useState('');
  const [online, setOnline] = useState(true);

  // editor models live as long as the exam screen
  useEffect(() => {
    if (screen.s !== 'exam') disposeModels();
  }, [screen.s]);

  const toLogin = useCallback(async (message?: string) => {
    await resetSession();
    setScreen({ s: 'login', message });
  }, []);

  useEffect(() => {
    onUnauthorized(() => void toLogin('session.revoked.invalid'));
    let un: (() => void) | undefined;
    void subscribe({
      revoked: (key) => void toLogin(key),
      connection: setOnline,
    }).then((f) => { un = f; });
    return () => un?.();
  }, [toLogin]);

  /** Load the open exam, or wait for the teacher to open one. */
  const loadExam = useCallback(async (): Promise<boolean> => {
    try {
      const [exam, drafts] = await Promise.all([
        api<ExamData>('GET', '/student/exam'),
        api<Record<string, string>>('GET', '/student/drafts'),
      ]);
      setScreen({ s: 'exam', data: { ...exam, drafts } });
      return true;
    } catch (e) {
      // no open exam yet, or the app's connection is not up yet: the waiting room tries again
      if (e instanceof ApiError && (e.key === 'error.exam.none_open' || e.key === 'error.connection.required')) return false;
      throw e;
    }
  }, []);

  // waiting room: poll for an open exam
  useEffect(() => {
    if (screen.s !== 'waiting') return;
    const tick = () => loadExam().catch(() => {});
    const timer = setInterval(tick, 4000);
    return () => clearInterval(timer);
  }, [screen.s, loadExam]);

  const onLogin = async (displayName: string) => {
    setName(displayName);
    if (!(await loadExam())) setScreen({ s: 'waiting' });
  };

  if (screen.s === 'exam') {
    return <Exam data={screen.data} studentName={name} online={online} onEnded={() => setScreen({ s: 'ended' })} />;
  }

  return (
    <div className="center-screen">
      <div className="corner"><LanguageSwitch /></div>
      {screen.s === 'login' && <Login message={screen.message} onLogin={onLogin} />}
      {screen.s !== 'login' && (
        <div className="card narrow">
          <h1>{t(screen.s === 'waiting' ? 'student.waiting.title' : 'student.ended.title')}</h1>
          <p>{t(screen.s === 'waiting' ? 'student.waiting.text' : 'student.ended.text', { name })}</p>
          {screen.s === 'waiting' && <div className="spinner" aria-hidden />}
          <div className="row">
            <button type="button" onClick={async () => { await logout(); setScreen({ s: 'login' }); }}>{t('student.logout')}</button>
          </div>
        </div>
      )}
      <button type="button" className="quit" onClick={() => void quit()}>{t('student.quit')}</button>
    </div>
  );
}
