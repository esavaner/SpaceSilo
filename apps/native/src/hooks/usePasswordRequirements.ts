import { defaultPasswordRequirements, newPasswordSchema } from '@repo/shared/common';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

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
  return {
    passwordSchema: newPasswordSchema(t('form.passwordRequired'), passwordRequirements),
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
