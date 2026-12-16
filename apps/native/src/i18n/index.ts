import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import { storage } from '@/utils/storage';
import translationEn from './locales/en.json';

type AppLanguage = 'en' | 'pl';
// Polish stays hidden until OUTDATED_pl.json is brought up to date.
const resources = { en: { translation: translationEn } };
export const AVAILABLE_LANGUAGES = Object.keys(resources) as AppLanguage[];

export const resolveAppLanguage = (language?: string | null): AppLanguage => {
  const normalized = language?.toLowerCase().split(/[-_]/)[0];

  return AVAILABLE_LANGUAGES.find((value) => value === normalized) ?? 'en';
};

const LANGUAGE_KEY = 'language';

const getInitialLanguage = (): AppLanguage => {
  const saved = storage.getSync(LANGUAGE_KEY);
  if (saved) return resolveAppLanguage(saved);

  const locale = getLocales()[0];
  return resolveAppLanguage(locale?.languageCode ?? locale?.languageTag);
};

export const setAppLanguage = async (language: AppLanguage) => {
  await i18n.changeLanguage(language);
  await storage.set(LANGUAGE_KEY, language);
};

i18n.use(initReactI18next).init({
  resources,
  lng: getInitialLanguage(),
  fallbackLng: 'en',
  supportedLngs: AVAILABLE_LANGUAGES,
  nonExplicitSupportedLngs: true,
  interpolation: {
    escapeValue: false,
  },
});

export default i18n;
