import { FormActions } from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsPanel } from '@/components/settings-layout';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { AddButton } from '@/components/page-header';
import { BaseLayout } from '@/components/base-layout';
import { ConnectionList } from '@/components/ConnectionList';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { EmailPasswordFields } from '@/components/onboarding/auth-form';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext } from '@/providers/ServerProvider';
import { toast } from '@/lib/toast';
import { zodResolver } from '@hookform/resolvers/zod';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { useForm } from 'react-hook-form';
import { Button, Icon, useModal } from '@repo/shared/native';
import { Platform, type ScrollViewInstance } from 'react-native';

type CoreNasForm = {
  serverUrl: string;
  email: string;
  password: string;
};

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const validators = useValidators();
  const { loginAndSaveServer, removeServer } = useServerContext();
  const [adding, setAdding] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const startAdding = () => {
    scroller.current?.scrollTo({ y: 0, animated: false });
    setAdding(true);
  };
  const [isSavingCoreNas, setIsSavingCoreNas] = useState(false);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const isTv = Platform.isTV;

  const { control, handleSubmit, reset, setFocus } = useForm<CoreNasForm>({
    resolver: zodResolver(validators.credentials.extend({ serverUrl: validators.serverUrl })),
    defaultValues: {
      serverUrl: '',
      email: '',
      password: '',
    },
  });

  const onConnectCoreNas = async (values: CoreNasForm) => {
    setIsSavingCoreNas(true);
    try {
      const savedServer = await loginAndSaveServer({
        baseUrl: values.serverUrl,
        email: values.email,
        password: values.password,
      });

      toast.success(
        'connectionAdded',
        t('connections.added', {
          provider: t('connections.nas'),
          name: savedServer.label,
        })
      );
      reset();
      setAdding(false);
      if (isTv) router.replace('/gallery');
    } catch (error) {
      toast.error('connectionFailed', tApiErr(t, error, 'connections.failed'));
    } finally {
      setIsSavingCoreNas(false);
    }
  };

  const submit = formSubmit(handleSubmit, onConnectCoreNas, isSavingCoreNas);

  const onRemoveCoreServer = async (serverId: string) => {
    setBusyServerId(serverId);
    try {
      if (await removeServer(serverId)) toast.success('connectionRemoved', t('connections.removed'));
    } catch {
      toast.error('connectionRemoveFailed', t('connections.removeFailed'));
    } finally {
      setBusyServerId(null);
    }
  };

  const confirmRemoveCoreServer = (serverId: string, serverLabel: string) => {
    openModal(
      <ConfirmModal
        title={t('connections.remove')}
        message={t('connections.removeHelp', { name: serverLabel })}
        confirmLabel={t('remove')}
        destructive
        onConfirm={() => onRemoveCoreServer(serverId)}
      />
    );
  };

  return (
    <BaseLayout
      title={t('nav.connections')}
      scrollerRef={scroller}
      back={adding ? { label: t('nav.backToConnections'), onPress: () => setAdding(false) } : undefined}
      refresh={{ page: 'connections' }}
      action={!isTv && !adding && <AddButton label={t('connections.add')} onPress={startAdding} />}
    >
      <SettingsContent>
        {adding ? (
          <SettingsPanel>
            <SettingsHeading icon={Icon.Plus} title={t('connections.add')} />
            <FormInput
              control={control}
              name="serverUrl"
              label={t('form.url')}
              placeholder={t('form.urlHint')}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              {...formInputActions(submit, () => setFocus('email'))}
            />
            <EmailPasswordFields control={control} submit={submit} focusPassword={() => setFocus('password')} />
            <FormActions>
              <Button variant="secondary" onPress={() => setAdding(false)}>
                {t('cancel')}
              </Button>
              <Button onPress={submit} loading={isSavingCoreNas}>
                {t('connections.connect')}
              </Button>
            </FormActions>
          </SettingsPanel>
        ) : isTv ? (
          <Button size="large" style={{ alignSelf: 'stretch' }} onPress={startAdding}>
            <Icon.Plus size={22} aria-hidden />
            {t('connections.add')}
          </Button>
        ) : null}

        <ConnectionList busyServerId={busyServerId} onRemove={confirmRemoveCoreServer} />
      </SettingsContent>
    </BaseLayout>
  );
}
