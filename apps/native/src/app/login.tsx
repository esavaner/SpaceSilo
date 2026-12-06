import { Redirect, useRouter } from 'expo-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { tApiErr } from '@/i18n/translate';
import { isSameOrigin, useBundledHome } from '@/lib/home';
import { useServerContext } from '@/providers/ServerProvider';
import { OnboardingAuthForm } from '@/components/onboarding/auth-form';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';
import { Button, Text } from '@repo/shared/native';
import { ClientStatus, ServerType } from '@/api/_client';
import { useState } from 'react';
import { ApiError } from '@/api/_client';

export default function LoginScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const home = useBundledHome();
  const { loginAndSaveHomeServer, allServers, restoreError, retryRestore } = useServerContext();
  const [isRetrying, setIsRetrying] = useState(false);
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async (values: { email: string; password: string }) => {
      if (!home) throw new Error(t('onboarding.errors.notBundled'));
      await loginAndSaveHomeServer(values.email, values.password, home.baseUrl);
      router.replace('/');
    },
    onError: (error) =>
      toast.error(
        error instanceof ApiError ? tApiErr(t, error, 'onboarding.errors.generic') : t('onboarding.errors.generic')
      ),
  });

  if (home === undefined) return null;
  if (home === null) return <Redirect href="/" />;
  const homeServer = allServers.find(
    (server) => server.type === ServerType.CORE && isSameOrigin(server.baseUrl, home.baseUrl)
  );
  const connectionFailed =
    Boolean(restoreError) || allServers.some((server) => !server.hidden && server.client.status === ClientStatus.ERROR);
  if (connectionFailed) {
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
      <OnboardingAuthForm
        title={t('onboarding.login.title')}
        submitLabel={t('onboarding.login.submit')}
        submitting={isPending}
        onSubmit={mutateAsync}
      />
    </FullScreenPage>
  );
}
