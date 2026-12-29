import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post, getToken, setToken, setUnauthorizedHandler } from './api.ts';
import { useRoute, go } from './router.ts';
import { LANGUAGES, type Lang } from './i18n.ts';
import { Login } from './pages/Login.tsx';
import { Classes } from './pages/Classes.tsx';
import { ClassDetail } from './pages/ClassDetail.tsx';
import { Exams } from './pages/Exams.tsx';
import { ExamEditor } from './pages/ExamEditor.tsx';
import { ExamLive } from './pages/ExamLive.tsx';
import { Results } from './pages/Results.tsx';
import { Replay } from './pages/Replay.tsx';
import { Docs } from './pages/Docs.tsx';
import { Library } from './pages/Library.tsx';

export function App() {
  const { t, i18n } = useTranslation();
  const [me, setMe] = useState<{ displayName: string } | null>(null);
  const [checked, setChecked] = useState(false);
  const route = useRoute();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setToken(null);
      setMe(null);
    });
    if (!getToken()) {
      setChecked(true);
      return;
    }
    get('/auth/me/teacher')
      .then(setMe)
      .catch(() => setToken(null))
      .finally(() => setChecked(true));
  }, []);

  if (!checked) return null;
  if (!me) return <Login onLogin={(m) => { setMe(m); if (!route.length) go('exams'); }} />;

  const [section, id, sub, sid] = route;
  let page;
  if (section === 'docs') page = <Docs />;
  else if (section === 'library') page = <Library />;
  else if (section === 'classes' && id) page = <ClassDetail classId={Number(id)} />;
  else if (section === 'classes') page = <Classes />;
  else if (section === 'exams' && id === 'new') page = <ExamEditor />;
  else if (section === 'exams' && id && sub === 'edit') page = <ExamEditor examId={Number(id)} />;
  else if (section === 'exams' && id && sub === 'results') page = <Results examId={Number(id)} />;
  else if (section === 'exams' && id && sub === 'students' && sid) page = <Replay examId={Number(id)} studentId={Number(sid)} />;
  else if (section === 'exams' && id) page = <ExamLive examId={Number(id)} />;
  else page = <Exams />;

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/exams">{t('teacher.app.title')}</a>
        <nav>
          <a href="#/exams" className={!['classes', 'docs', 'library'].includes(section ?? '') ? 'active' : ''}>{t('teacher.nav.exams')}</a>
          <a href="#/classes" className={section === 'classes' ? 'active' : ''}>{t('teacher.nav.classes')}</a>
          <a href="#/library" className={section === 'library' ? 'active' : ''}>{t('teacher.nav.library')}</a>
          <a href="#/docs" className={section === 'docs' ? 'active' : ''}>{t('teacher.nav.docs')}</a>
        </nav>
        <div className="spacer" />
        <select aria-label={t('teacher.nav.language')} value={i18n.language} onChange={(e) => void i18n.changeLanguage(e.target.value as Lang)}>
          {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span className="muted">{me.displayName}</span>
        <button
          type="button"
          onClick={async () => {
            await post('/auth/logout').catch(() => {});
            setToken(null);
            setMe(null);
          }}
        >
          {t('teacher.nav.logout')}
        </button>
      </header>
      <main>{page}</main>
    </div>
  );
}
