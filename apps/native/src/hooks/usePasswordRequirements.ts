import { defaultPasswordRequirements } from '@repo/shared/native';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export function usePasswordRequirements(value: string) {
  const { t } = useTranslation();
  const passwordRequirements = useMemo(
    () =>
      defaultPasswordRequirements.map((requirement) => {
        const label = t(`connections.details.profile.password.requirements.${requirement.id}`);
        return { ...requirement, label, errorMessage: label };
      }),
    [t]
  );
  const passwordError = passwordRequirements.find((requirement) => !requirement.validate(value))?.errorMessage;
  return {
    passwordError,
    passwordProps: {
      requirements: passwordRequirements,
      requirementsLabel: t('connections.details.profile.password.requirementsLabel'),
      requirementStatusLabel: (requirement: string, met: boolean) =>
        t(`connections.details.profile.password.${met ? 'requirementMet' : 'requirementUnmet'}`, { requirement }),
      showPasswordLabel: t('connections.details.profile.password.show'),
      hidePasswordLabel: t('connections.details.profile.password.hide'),
    },
  };
}
