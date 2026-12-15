import { defaultPasswordRequirements } from '@repo/shared/native';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import * as yup from 'yup';

export function usePasswordRequirements() {
  const { t } = useTranslation();
  const passwordRequirements = useMemo(
    () =>
      defaultPasswordRequirements.map((requirement) => {
        const label = t(`password.rule.${requirement.id}`);
        return { ...requirement, label, errorMessage: label };
      }),
    [t]
  );
  const passwordSchema = passwordRequirements.reduce(
    (schema, rule) => schema.test(rule.id, rule.errorMessage, rule.validate),
    yup.string().required(t('form.passwordRequired'))
  );
  return {
    passwordSchema,
    passwordProps: {
      requirements: passwordRequirements,
      requirementsLabel: t('password.rules'),
      requirementStatusLabel: (requirement: string, met: boolean) =>
        t(met ? 'password.met' : 'password.unmet', { requirement }),
      showPasswordLabel: t('password.show'),
      hidePasswordLabel: t('password.hide'),
    },
  };
}
