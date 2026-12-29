import { useTranslation } from 'react-i18next';

/** Shown when this UI is opened outside the app (e.g. the Vite dev server in a browser). */
export function AppOnly() {
  const { t } = useTranslation();
  return (
    <div className="card narrow">
      <h1>{t('student.app.title')}</h1>
      <p className="notice" role="alert">{t('student.app.only')}</p>
    </div>
  );
}
