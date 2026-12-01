import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import { storage } from '@/utils/storage';
import translationEn from './locales/en.json';
// import translationPl from './locales/pl.json';

export const SUPPORTED_LANGUAGES = ['en', 'pl'] as const;

export type AppLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: AppLanguage = 'en';

// Polish stays hidden until OUTDATED_pl.json is brought up to date and added back to resources.
const resources: Partial<Record<AppLanguage, { translation: typeof translationEn }>> = {
  en: { translation: translationEn },
  // pl: { translation: translationPl },
};

export const AVAILABLE_LANGUAGES = SUPPORTED_LANGUAGES.filter((language) => language in resources);

export const resolveAppLanguage = (language?: string | null): AppLanguage => {
  const normalized = language?.toLowerCase().split(/[-_]/)[0];

  return AVAILABLE_LANGUAGES.includes(normalized as AppLanguage) ? (normalized as AppLanguage) : DEFAULT_LANGUAGE;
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

const initI18n = () => {
  i18n.use(initReactI18next).init({
    compatibilityJSON: 'v4',
    resources,
    lng: getInitialLanguage(),
    fallbackLng: 'en',
    supportedLngs: AVAILABLE_LANGUAGES,
    nonExplicitSupportedLngs: true,
    interpolation: {
      escapeValue: false,
    },
  });
};

initI18n();

export default i18n;
