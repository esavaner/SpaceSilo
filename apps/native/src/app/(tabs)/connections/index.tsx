import { ActionRow, Row, Section, SectionHeader } from '@/components/layout';
import { SettingsContent, SettingsHeading } from '@/components/settings-layout';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { AddButton } from '@/components/page-header';
import { BaseLayout } from '@/components/base-layout';
import { ServerSummary } from '@/components/server-default';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { EmailPasswordFields } from '@/components/onboarding/auth-form';
import { ConnectionStatus, getConnectionStatus, ServerType } from '@/api/_client';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext } from '@/providers/ServerProvider';
import { toast } from '@repo/shared/native/toast';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { useForm } from 'react-hook-form';
import styled from 'styled-components/native';
import { Button, Icon, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { Platform, type ScrollViewInstance } from 'react-native';

type CoreNasForm = {
  serverUrl: string;
  email: string;
  password: string;
};

const ServerCard = styled(Section)`
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.default};
`;

const CardLink = styled.Pressable`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  border-radius: ${theme.radius[400]};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: ${theme.colors.surface.stronger};
  }
`;

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const validators = useValidators();
  const { allServers, defaultServer, loginAndSaveServer, removeServer } = useServerContext();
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
        type: ServerType.CORE,
        baseUrl: values.serverUrl,
        email: values.email,
        password: values.password,
      });

      toast.success(
        t('connections.added', {
          provider: t('connections.nas'),
          name: savedServer.label,
        })
      );
      reset();
      setAdding(false);
      if (isTv) router.replace('/gallery');
    } catch (error) {
      toast.error(tApiErr(t, error, 'connections.failed'));
    } finally {
      setIsSavingCoreNas(false);
    }
  };

  const submit = formSubmit(handleSubmit, onConnectCoreNas, isSavingCoreNas);

  const onRemoveCoreServer = async (serverId: string) => {
    setBusyServerId(serverId);
    try {
      if (await removeServer(serverId)) toast.success(t('connections.removed'));
    } catch {
      toast.error(t('connections.removeFailed'));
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
      back={adding ? { onPress: () => setAdding(false) } : undefined}
      refresh={{ page: 'connections' }}
      action={!isTv && !adding && <AddButton label={t('connections.add')} onPress={startAdding} />}
    >
      <SettingsContent>
        {adding ? (
          <Section>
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
            <ActionRow style={{ justifyContent: 'flex-end' }}>
              <Button variant="secondary" onPress={() => setAdding(false)}>
                {t('cancel')}
              </Button>
              <Button onPress={submit} loading={isSavingCoreNas}>
                {t('connections.addNas')}
              </Button>
            </ActionRow>
          </Section>
        ) : isTv ? (
          <Button size="large" style={{ alignSelf: 'stretch' }} onPress={startAdding}>
            <Icon.Plus size={22} aria-hidden />
            {t('connections.add')}
          </Button>
        ) : null}

        {allServers.length > 0 && (
          <Section>
            <SettingsHeading icon={Icon.DatabaseBackup} title={t('connections.existing')} />
            {allServers.map((server) => {
              const connectionStatus = getConnectionStatus(server.client.status, server.client.serverDisabled);
              const name =
                server.id === defaultServer?.id ? t('nav.defaultServer', { server: server.label }) : server.label;
              return (
                <ServerCard key={server.id}>
                  {/* Keep the full-card link behind the controls so they remain separate focus targets. */}
                  <Link asChild href={{ pathname: '/connections/[serverId]', params: { serverId: server.id } }}>
                    <CardLink
                      accessibilityRole="link"
                      accessibilityLabel={`${name}, ${t(`connections.status.${connectionStatus}`)}, ${server.baseUrl}`}
                      android_ripple={{ color: colors.surface.stronger }}
                    />
                  </Link>
                  <Row pointerEvents="box-none">
                    <ServerSummary server={server} status={connectionStatus} />
                  </Row>
                  <SectionHeader pointerEvents="box-none">
                    <Button
                      variant="destructive"
                      accessibilityLabel={t('connections.removeNamed', { name: server.label })}
                      onPress={() => confirmRemoveCoreServer(server.id, server.label)}
                      loading={busyServerId === server.id}
                    >
                      {t('remove')}
                    </Button>
                    <Row pointerEvents="none" aria-hidden>
                      {connectionStatus === ConnectionStatus.SIGNED_OUT && <Text.M>{t('connections.login')}</Text.M>}
                      <Icon.ChevronRight size={20} color={colors.text.secondary} />
                    </Row>
                  </SectionHeader>
                </ServerCard>
              );
            })}
          </Section>
        )}
      </SettingsContent>
    </BaseLayout>
  );
}
