import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './en.json';
import zhCN from './zh-CN.json';

export const LOCALE_STORAGE_KEY = 'narralume-locale';
export type SupportedLocale = 'zh-CN' | 'en';

export function normalizeLocale(raw: unknown): SupportedLocale {
  if (typeof raw === 'string' && raw.toLowerCase().startsWith('en')) return 'en';
  return 'zh-CN';
}

export function getInitialLocale(): SupportedLocale {
  if (typeof window === 'undefined') return 'zh-CN';
  return normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
}

export function setDocumentLocale(locale: SupportedLocale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

const initialLocale = getInitialLocale();

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: {
      'zh-CN': { translation: zhCN },
      en: { translation: en },
    },
    lng: initialLocale,
    fallbackLng: 'zh-CN',
    interpolation: { escapeValue: false },
  });
}

setDocumentLocale(initialLocale);

export default i18n;
