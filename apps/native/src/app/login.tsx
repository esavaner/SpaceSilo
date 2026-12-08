import { Redirect, useRouter } from 'expo-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { tApiErr } from '@/i18n/translate';
import { isSameOrigin, useBundledHome } from '@/lib/home';
import { useServerContext } from '@/providers/ServerProvider';
import { OnboardingAuthForm, type OnboardingFormValues } from '@/components/onboarding/auth-form';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';
import { Button, Text } from '@repo/shared/native';
import { ApiError, ClientStatus, isServerDisabledError, ServerType } from '@/api/_client';
import { useState } from 'react';
import { Platform } from 'react-native';
import { normalizeServerUrl } from '@/lib/server-url';

export default function LoginScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const home = useBundledHome();
  const isTv = Platform.isTV;
  const { loginAndSaveHomeServer, loginAndSaveServer, allServers, restoreError, retryRestore } = useServerContext();
  const [isRetrying, setIsRetrying] = useState(false);
  const homeServer =
    home && allServers.find((server) => server.type === ServerType.CORE && isSameOrigin(server.baseUrl, home.baseUrl));
  const isServerDisabled = Boolean(homeServer?.client.serverDisabled);
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async (values: OnboardingFormValues) => {
      if (isTv) {
        const serverUrl = normalizeServerUrl(values.serverUrl);
        if (!serverUrl) throw new Error(t('errors.serverUrlRequired'));
        await loginAndSaveServer({
          type: ServerType.CORE,
          baseUrl: serverUrl,
          email: values.email,
          password: values.password,
        });
        router.replace('/gallery');
      } else {
        if (!home) throw new Error(t('onboarding.errors.notBundled'));
        await loginAndSaveHomeServer(values.email, values.password, home.baseUrl);
        router.replace('/');
      }
    },
    onError: (error) => {
      if (isServerDisabledError(error) && homeServer) homeServer.client.setServerDisabled(true);
      toast.error(
        error instanceof ApiError ? tApiErr(t, error, 'onboarding.errors.generic') : t('onboarding.errors.generic')
      );
    },
  });

  if (home === undefined) return null;
  if (home === null && !isTv) return <Redirect href="/" />;
  const connectionFailed =
    Boolean(restoreError) ||
    Boolean(
      homeServer &&
      !homeServer.hidden &&
      !homeServer.client.serverDisabled &&
      homeServer.client.status === ClientStatus.ERROR
    );
  if (!isTv && connectionFailed) {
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
          <Text.H1>{t('onboarding.connectionError.title')}</Text.H1>
          <Text.M>{t('onboarding.connectionError.description')}</Text.M>
          <Button onPress={retry} loading={isRetrying}>
            {t('common.actions.retry')}
          </Button>
        </FullScreenPageContent>
      </FullScreenPage>
    );
  }

  return (
    <FullScreenPage>
      <FullScreenPageContent>
        {isServerDisabled && <Text.M>{t('onboarding.connectionError.disabledDescription')}</Text.M>}
        <OnboardingAuthForm
          includeServerUrl={isTv}
          title={t(isServerDisabled ? 'onboarding.connectionError.disabledTitle' : 'onboarding.login.title')}
          submitLabel={t('onboarding.login.submit')}
          submitting={isPending}
          onSubmit={mutateAsync}
        />
      </FullScreenPageContent>
    </FullScreenPage>
  );
}
