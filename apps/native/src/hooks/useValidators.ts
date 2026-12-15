import { useTranslation } from 'react-i18next';
import * as yup from 'yup';
import { normalizeServerUrl } from '@/lib/server-url';

const isValidServerUrl = (value?: string) => {
  const normalized = normalizeServerUrl(value);
  if (!normalized) return false;

  try {
    const parsed = new URL(normalized);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
};

export const useValidators = () => {
  const { t } = useTranslation();

  return {
    serverUrl: yup
      .string()
      .transform((value) => normalizeServerUrl(value))
      .required(t('form.urlRequired'))
      .test('is-valid-server-url', t('form.urlInvalid'), isValidServerUrl),
    email: yup.string().email(t('form.emailInvalid')).required(t('form.emailRequired')),
    password: yup.string().required(t('form.passwordRequired')),
  };
};
