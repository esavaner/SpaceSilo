import {
  CORE_PORT,
  emailSchema,
  fitsPasswordLimit,
  normalizeServerUrl,
  parseServerBaseUrl,
  requiredString,
  requiredTrimmedString,
} from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

// Expo connects directly to local Core over HTTP. Never override an explicit scheme.
const devCoreAddress = new RegExp(
  String.raw`^(?:localhost|127\.0\.0\.1|\[::1\]|(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+):${CORE_PORT}/*$`,
  'i'
);

// Empty means no password when sharing. The guest form requires a value before unlocking.
export const sharePasswordError = (value: string) =>
  value && (!value.trim() || !fitsPasswordLimit(value)) ? 'api.share.password' : undefined;

export const useValidators = (emailPattern?: RegExp) => {
  const { t } = useTranslation();

  return {
    serverUrl: requiredTrimmedString(t('form.urlRequired'))
      .transform((value) => normalizeServerUrl(__DEV__ && devCoreAddress.test(value) ? `http://${value}` : value))
      .refine((value) => !!parseServerBaseUrl(value), t('form.urlInvalid')),
    serverName: requiredTrimmedString(t('api.server.name')),
    credentials: z.object({
      email: emailSchema(t('form.emailRequired'), t('form.emailInvalid'), emailPattern),
      password: requiredString(t('form.passwordRequired')).refine(fitsPasswordLimit, t('password.rule.bytes')),
    }),
  };
};
