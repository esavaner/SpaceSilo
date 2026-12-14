import { defaultPasswordRequirements } from '@repo/shared/native';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export function usePasswordRequirements(value: string) {
  const { t } = useTranslation();
  const passwordRequirements = useMemo(
    () =>
      defaultPasswordRequirements.map((requirement) => {
        const label = t(`password.rule.${requirement.id}`);
        return { ...requirement, label, errorMessage: label };
      }),
    [t]
  );
  const passwordError = passwordRequirements.find((requirement) => !requirement.validate(value))?.errorMessage;
  return {
    passwordError,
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
