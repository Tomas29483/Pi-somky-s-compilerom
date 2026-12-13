import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import sk from '../../shared/i18n/sk.json';
import en from '../../shared/i18n/en.json';

export const LANGUAGES = { sk: 'Slovenčina', en: 'English' } as const;
export type Lang = keyof typeof LANGUAGES;

const saved = localStorage.getItem('lang') as Lang | null;

void i18n.use(initReactI18next).init({
  resources: { sk: { translation: sk }, en: { translation: en } },
  lng: saved && saved in LANGUAGES ? saved : 'sk',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

i18n.on('languageChanged', (l) => {
  localStorage.setItem('lang', l);
  document.documentElement.lang = l;
});

export default i18n;
