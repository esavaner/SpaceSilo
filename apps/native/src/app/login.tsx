import { useRouter } from 'expo-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { LocalMessageError, tApiErr } from '@/i18n/translate';
import { isSameOrigin, useBundledHome } from '@/lib/home';
import { useServerContext } from '@/providers/ServerProvider';
import { OnboardingAuthForm, type OnboardingFormValues } from '@/components/onboarding/auth-form';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';
import { Button, Text } from '@repo/shared/native';
import { ClientStatus, isServerDisabledError } from '@/api/_client';
import { useState } from 'react';

export default function LoginScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const home = useBundledHome();
  const { loginAndSaveServer, allServers, restoreError, retryRestore } = useServerContext();
  const [isRetrying, setIsRetrying] = useState(false);
  const homeServer =
    home && allServers.find((server) => server.type === 'core' && isSameOrigin(server.baseUrl, home.baseUrl));
  const isServerDisabled = Boolean(homeServer?.client.serverDisabled);
  const { mutate, isPending } = useMutation({
    mutationFn: async (values: OnboardingFormValues) => {
      if (home === undefined) throw new LocalMessageError('auth.hostedOnly');
      const baseUrl = home?.baseUrl ?? values.serverUrl;
      if (!baseUrl) throw new LocalMessageError('form.urlRequired');
      await loginAndSaveServer({ baseUrl, email: values.email, password: values.password });
      router.replace(home ? '/' : '/gallery');
    },
    onSuccess: () => toast.success('signedIn', t('auth.signedIn')),
    onError: (error) => {
      if (isServerDisabledError(error) && homeServer) homeServer.client.setServerDisabled(true);
      toast.error('signInFailed', tApiErr(t, error));
    },
  });

  if (home === undefined) return null;
  const connectionFailed =
    Boolean(restoreError) ||
    Boolean(
      homeServer &&
      !homeServer.hidden &&
      !homeServer.client.serverDisabled &&
      homeServer.client.status === ClientStatus.ERROR
    );
  if (home !== null && connectionFailed) {
    const retry = async () => {
      setIsRetrying(true);
      try {
        if (homeServer) await homeServer.client.reconnect();
        else await retryRestore();
        router.replace('/');
      } finally {
        setIsRetrying(false);
      }
    };
    return (
      <FullScreenPage>
        <FullScreenPageContent>
          <Text.H1>{t('auth.failed')}</Text.H1>
          <Text.M>{t('auth.retryHelp')}</Text.M>
          <Button style={{ alignSelf: 'flex-end' }} onPress={retry} loading={isRetrying}>
            {t('retry')}
          </Button>
        </FullScreenPageContent>
      </FullScreenPage>
    );
  }

  return (
    <FullScreenPage>
      <FullScreenPageContent>
        {isServerDisabled && <Text.M>{t('auth.disabledHelp')}</Text.M>}
        <OnboardingAuthForm
          includeServerUrl={home === null}
          title={t(isServerDisabled ? 'availability.disabled' : 'auth.title')}
          submitLabel={t('auth.login')}
          submitting={isPending}
          onSubmit={mutate}
        />
      </FullScreenPageContent>
    </FullScreenPage>
  );
}
