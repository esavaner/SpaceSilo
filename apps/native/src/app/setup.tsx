import { Redirect } from 'expo-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { getApiErrorDetails } from '@/i18n/translate';
import { requestHomeSetup, useBundledHome } from '@/lib/home';
import { useServerContext } from '@/providers/ServerProvider';
import { OnboardingAuthForm, type OnboardingFormValues } from '@/components/onboarding/auth-form';
import { FullScreenPage } from '@/components/full-screen-page';

export default function SetupScreen() {
  const { t } = useTranslation();
  const home = useBundledHome();
  const { adoptHomeAuthResponse } = useServerContext();
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async (values: OnboardingFormValues) => {
      if (!home) throw new Error(t('onboarding.errors.notBundled'));
      try {
        const response = await requestHomeSetup(home.baseUrl, values);
        await adoptHomeAuthResponse(response, home.baseUrl);
        window.location.assign('/');
      } catch (error) {
        if (getApiErrorDetails(error) === 'setup.alreadyConfigured') {
          window.location.assign('/login');
          return;
        }
        throw error;
      }
    },
    onError: (error) => toast.error(getApiErrorDetails(error) ? t(getApiErrorDetails(error)!) : t('onboarding.errors.generic')),
  });

  if (home === undefined) return null;
  if (home === null) return <Redirect href="/" />;

  return (
    <FullScreenPage>
      <OnboardingAuthForm
        includeName
        includeServerName
        title={t('onboarding.setup.title')}
        submitLabel={t('onboarding.setup.submit')}
        submitting={isPending}
        onSubmit={mutateAsync}
      />
    </FullScreenPage>
  );
}
