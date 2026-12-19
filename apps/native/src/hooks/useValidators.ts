import {
  emailSchema,
  fitsPasswordLimit,
  parseServerBaseUrl,
  requiredString,
  requiredTrimmedString,
} from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { normalizeServerUrl } from '@/lib/server-url';

export const useValidators = (emailPattern?: RegExp) => {
  const { t } = useTranslation();

  return {
    serverUrl: requiredTrimmedString(t('form.urlRequired'))
      .transform(normalizeServerUrl)
      .refine((value) => !!parseServerBaseUrl(value), t('form.urlInvalid')),
    serverName: requiredTrimmedString(t('api.server.name')),
    credentials: z.object({
      email: emailSchema(t('form.emailRequired'), t('form.emailInvalid'), emailPattern),
      password: requiredString(t('form.passwordRequired')).refine(fitsPasswordLimit, t('password.rule.bytes')),
    }),
  };
};
