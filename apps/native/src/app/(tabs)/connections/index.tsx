import { isTV, useTVReturnFocus } from '@/tv';
import { FormActions } from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsPanel } from '@/components/settings-layout';
import { formSubmit } from '@/components/FormInput';
import { AddButton } from '@/components/page-header';
import { BaseLayout } from '@/components/base-layout';
import { ConnectionList } from '@/components/ConnectionList';
import { CredentialFields } from '@/components/onboarding/auth-form';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext } from '@/providers/ServerProvider';
import { toast } from '@/lib/toast';
import { zodResolver } from '@hookform/resolvers/zod';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { useForm } from 'react-hook-form';
import type { LoginRequest } from '@repo/shared/common';
import { Button, Icon } from '@repo/shared/native';
import { type ScrollViewInstance } from 'react-native';

type ConnectionForm = LoginRequest & { serverUrl: string };

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const validators = useValidators();
  const { loginAndSaveServer } = useServerContext();
  const [adding, setAdding] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const isTv = isTV();
  const addFocus = useTVReturnFocus(adding);

  const {
    control,
    handleSubmit,
    reset,
    setFocus,
    formState: { isSubmitting },
  } = useForm<ConnectionForm>({
    resolver: zodResolver(validators.credentials.extend({ serverUrl: validators.serverUrl })),
    defaultValues: { serverUrl: '', email: '', password: '' },
  });

  const startAdding = (serverUrl = '') => {
    if (isTv) reset({ serverUrl, email: '', password: '' });
    scroller.current?.scrollTo({ y: 0, animated: false });
    setAdding(true);
  };

  const connect = async ({ serverUrl, ...credentials }: ConnectionForm) => {
    try {
      const savedServer = await loginAndSaveServer({ ...credentials, baseUrl: serverUrl });
      toast.success('connectionAdded', t('connections.added', { name: savedServer.label }));
      reset();
      setAdding(false);
      if (isTv) router.replace('/gallery');
    } catch (error) {
      toast.error('connectionFailed', tApiErr(t, error, 'connections.failed'));
    }
  };

  const submit = formSubmit(handleSubmit, connect, isSubmitting);
  const addButton = !adding && (
    <AddButton {...addFocus} stretch={isTv} label={t('connections.add')} onPress={() => startAdding()} />
  );

  return (
    <BaseLayout
      title={t('nav.connections')}
      scrollerRef={scroller}
      back={
        adding && !isSubmitting ? { label: t('nav.backToConnections'), onPress: () => setAdding(false) } : undefined
      }
      refresh={{ page: 'connections' }}
      action={!isTv && addButton}
    >
      <SettingsContent>
        {adding ? (
          <SettingsPanel>
            <SettingsHeading icon={Icon.Plus} title={t('connections.add')} />
            <CredentialFields
              disabled={isSubmitting}
              control={control}
              submit={submit}
              includeServerUrl
              setFocus={setFocus}
            />
            <FormActions>
              <Button variant="secondary" disabled={isSubmitting} onPress={() => setAdding(false)}>
                {t('cancel')}
              </Button>
              <Button onPress={submit} loading={isSubmitting}>
                {t('connections.connect')}
              </Button>
            </FormActions>
          </SettingsPanel>
        ) : (
          isTv && addButton
        )}

        {(!isTv || !adding) && <ConnectionList onTvSignIn={isTv ? startAdding : undefined} />}
      </SettingsContent>
    </BaseLayout>
  );
}
