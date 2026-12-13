import { useTranslation } from 'react-i18next';
import { LANGUAGES, type Lang } from '../i18n.ts';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  return (
    <select aria-label={t('student.language')} value={i18n.language} onChange={(e) => void i18n.changeLanguage(e.target.value as Lang)}>
      {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
}
