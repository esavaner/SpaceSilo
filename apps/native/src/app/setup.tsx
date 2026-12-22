import { Redirect } from 'expo-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { LocalMessageError, tApiErr } from '@/i18n/translate';
import { ApiError } from '@/api/_client';
import { requestHomeSetup, SETUP_COMPLETE_KEY, useBundledHome } from '@/lib/home';
import { useServerContext } from '@/providers/ServerProvider';
import { OnboardingAuthForm, type OnboardingFormValues } from '@/components/onboarding/auth-form';
import { FullScreenPage } from '@/components/full-screen-page';

export default function SetupScreen() {
  const { t } = useTranslation();
  const home = useBundledHome();
  const { adoptHomeAuthResponse } = useServerContext();
  const { mutate, isPending } = useMutation({
    mutationFn: async (values: OnboardingFormValues) => {
      if (!home) throw new LocalMessageError('auth.hostedOnly');
      const response = await requestHomeSetup(home.baseUrl, values);
      await adoptHomeAuthResponse(response, home.baseUrl);
    },
    onSuccess: () => {
      // The hosted app reloads to read its new setup state. Show feedback after that reload.
      try {
        window.sessionStorage.setItem(SETUP_COMPLETE_KEY, '1');
      } catch {
        toast.success('setupComplete', t('auth.setupComplete'));
      }
      window.location.assign('/');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.responseBody?.message === 'setup.alreadyConfigured') {
        window.location.assign('/login');
        return;
      }
      toast.error('setupFailed', tApiErr(t, error));
    },
  });

  if (home === undefined) return null;
  if (home === null) return <Redirect href="/" />;

  return (
    <FullScreenPage>
      <OnboardingAuthForm
        includeName
        includeServerName
        title={t('auth.setup')}
        submitLabel={t('auth.create')}
        submitting={isPending}
        onSubmit={mutate}
      />
    </FullScreenPage>
  );
}
