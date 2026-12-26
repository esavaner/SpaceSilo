import { Link } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, theme, useModal, useThemeColors } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { ConnectionStatus, getConnectionStatus } from '@/api/_client';
import { type ServerConnection, useServerContext } from '@/providers/ServerProvider';
import { Panel, Row, Section } from './layout';
import { SettingsHeading } from './settings-layout';
import { ServerSummary, SetDefaultServerButton } from './server-default';
import { ConfirmModal } from './modals/Confirm.modal';

const CardLink = styled.Pressable`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: ${theme.colors.surface.default};
  }
`;

const CardSlot = styled(Panel)`
  padding: 0;
  gap: 0;
  overflow: hidden;
`;

const CardActions = styled(Row)`
  margin: 0 ${theme.spacing[300]};
  padding-bottom: ${theme.spacing[200]};
  justify-content: flex-end;
`;

function ConnectionCard({ server, status }: { server: ServerConnection; status: ConnectionStatus }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { defaultServer, removeServer } = useServerContext();
  const { openModal } = useModal();
  const [removing, setRemoving] = useState(false);
  const isDefault = server.id === defaultServer?.id;
  const name = isDefault ? t('nav.defaultServer', { server: server.label }) : server.label;
  const removeLabel = t('removeNamed', { name: server.label });
  const remove = async () => {
    setRemoving(true);
    try {
      if (await removeServer(server.id)) toast.success('connectionRemoved', t('connections.removed'));
    } catch {
      toast.error('connectionRemoveFailed', t('connections.removeFailed'));
    } finally {
      setRemoving(false);
    }
  };
  const confirmRemove = () =>
    openModal(
      <ConfirmModal
        title={t('connections.remove')}
        message={t('connections.removeHelp', { name: server.label })}
        confirmLabel={t('remove')}
        destructive
        onConfirm={remove}
      />
    );
  return (
    <CardSlot>
      <Link asChild href={{ pathname: '/connections/[serverId]', params: { serverId: server.id } }}>
        <CardLink
          accessibilityRole="link"
          accessibilityLabel={`${name}, ${t(`connections.status.${status}`)}, ${server.baseUrl}`}
          android_ripple={{ color: colors.surface.stronger }}
        >
          <ServerSummary server={server} status={status} />
          <Icon.ChevronRight size={20} color={colors.text.secondary} aria-hidden />
        </CardLink>
      </Link>
      <CardActions>
        <Button
          variant="destructive"
          accessibilityLabel={removeLabel}
          title={removeLabel}
          onPress={confirmRemove}
          loading={removing}
        >
          <Icon.Unplug size={16} aria-hidden />
          {t('remove')}
        </Button>
        {!isDefault && <SetDefaultServerButton server={server} />}
      </CardActions>
    </CardSlot>
  );
}

export function ConnectionList() {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  const connections = allServers.map((server) => ({
    server,
    status: getConnectionStatus(server.client.status, server.client.serverDisabled),
  }));

  return [true, false].map((online) => {
    const group = connections.filter(({ status }) => (status === ConnectionStatus.ONLINE) === online);
    if (!group.length) return null;
    return (
      <Section key={String(online)}>
        <SettingsHeading
          icon={online ? Icon.DatabaseBackup : Icon.Unplug}
          title={t(online ? 'connections.onlineServers' : 'connections.otherServers')}
        />
        {group.map(({ server, status }) => (
          <ConnectionCard key={server.id} server={server} status={status} />
        ))}
      </Section>
    );
  });
}
