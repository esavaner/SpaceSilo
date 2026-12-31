import { Link } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, theme, useModal, useThemeColors } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { ConnectionStatus, getConnectionStatus } from '@/api/_client';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import { sortServers } from '@/utils/common';
import { CardTarget, Panel, Row, Section } from './layout';
import { SettingsHeading } from './settings-layout';
import { ServerSummary, SetDefaultServerButton } from './server-default';
import { ServerSessionButton } from './ServerSessionButton';
import { ConfirmModal } from './modals/Confirm.modal';

const CardLink = styled(CardTarget)`
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  right: 0;
  border-radius: ${theme.radius[200]};
  background-color: transparent;
  &:hover,
  &:active,
  &:focus-visible {
    background-color: ${theme.colors.surface.medium};
  }
`;

const CardSlot = styled(Panel)`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  overflow: hidden;
`;

const SummaryRow = styled(Row)`
  width: 100%;
  margin-bottom: ${theme.spacing[200]};
`;

type Props = { onTvSignIn?: (baseUrl: string) => void };

function ConnectionCard({
  server,
  status,
  onTvSignIn,
}: Props & { server: ServerConnectionWithClient; status: ConnectionStatus }) {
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
      {!onTvSignIn && (
        <Link asChild href={{ pathname: '/connections/[serverId]', params: { serverId: server.id } }}>
          <CardLink
            accessibilityRole="link"
            accessibilityLabel={`${name}, ${t(`connections.status.${status}`)}, ${server.baseUrl}`}
            android_ripple={{ color: colors.surface.stronger }}
          />
        </Link>
      )}
      <SummaryRow pointerEvents="none" aria-hidden={!onTvSignIn}>
        <ServerSummary server={server} status={status} />
        {!onTvSignIn && <Icon.ChevronRight size={20} color={colors.text.secondary} aria-hidden />}
      </SummaryRow>
      {onTvSignIn ? (
        <ServerSessionButton server={server} onTvSignIn={onTvSignIn} />
      ) : (
        !isDefault && <SetDefaultServerButton server={server} />
      )}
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
    </CardSlot>
  );
}

export function ConnectionList({ onTvSignIn }: Props) {
  const { t } = useTranslation();
  const { allServers, defaultServer } = useServerContext();
  const connections = sortServers(allServers, defaultServer?.id).map((server) => ({
    server,
    status: getConnectionStatus(server.client.status, server.client.serverDisabled),
  }));

  // Keep cards under one parent so moving between groups preserves focus and pending actions.
  const rows = [true, false].flatMap((online) => {
    const group = connections.filter(({ status }) => (status === ConnectionStatus.ONLINE) === online);
    if (!group.length) return [];
    return [
      <SettingsHeading
        key={online ? 'online' : 'other'}
        icon={online ? Icon.DatabaseBackup : Icon.Unplug}
        title={t(online ? 'connections.onlineServers' : 'connections.otherServers')}
      />,
      ...group.map(({ server, status }) => (
        <ConnectionCard key={server.id} server={server} status={status} onTvSignIn={onTvSignIn} />
      )),
    ];
  });
  return rows.length ? <Section>{rows}</Section> : null;
}
