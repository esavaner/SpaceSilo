import { createInstance } from 'i18next';
import en from '@/i18n/locales/en.json';

export { en };
export const i18n = createInstance();
export const t = await i18n.init({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});
export const useTranslation = () => ({ t, i18n });
