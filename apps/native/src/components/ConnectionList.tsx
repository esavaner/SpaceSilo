import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, theme, useThemeColors } from '@repo/shared/native';
import { ConnectionStatus, getConnectionStatus } from '@/api/_client';
import { type ServerConnection, useServerContext } from '@/providers/ServerProvider';
import { Row, Section } from './layout';
import { SettingsHeading } from './settings-layout';
import { ServerSummary, SetDefaultServerButton } from './server-default';

const CardLink = styled.Pressable`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.default};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: ${theme.colors.surface.stronger};
  }
`;

const CardSlot = styled.View`
  position: relative;
`;

const CardActions = styled(Row)`
  position: absolute;
  left: ${theme.spacing[300]};
  bottom: ${theme.spacing[300]};
`;

const CardTrail = styled(Row)`
  min-height: ${theme.spacing[1000]};
  justify-content: flex-end;
`;

type Props = {
  busyServerId: string | null;
  onRemove: (id: string, label: string) => void;
};

function ConnectionCard({
  server,
  status,
  busyServerId,
  onRemove,
}: Props & { server: ServerConnection; status: ConnectionStatus }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { defaultServer } = useServerContext();
  const isDefault = server.id === defaultServer?.id;
  const name = isDefault ? t('nav.defaultServer', { server: server.label }) : server.label;
  return (
    <CardSlot>
      <Link asChild href={{ pathname: '/connections/[serverId]', params: { serverId: server.id } }}>
        <CardLink
          accessibilityRole="link"
          accessibilityLabel={`${name}, ${t(`connections.status.${status}`)}, ${server.baseUrl}`}
          android_ripple={{ color: colors.surface.stronger }}
        >
          <Row>
            <ServerSummary server={server} status={status} />
          </Row>
          <CardTrail>
            <Icon.ChevronRight size={20} color={colors.text.secondary} aria-hidden />
          </CardTrail>
        </CardLink>
      </Link>
      <CardActions pointerEvents="box-none">
        <Button
          variant="destructive"
          accessibilityLabel={t('connections.removeNamed', { name: server.label })}
          onPress={() => onRemove(server.id, server.label)}
          loading={busyServerId === server.id}
        >
          {t('remove')}
        </Button>
        {!isDefault && <SetDefaultServerButton server={server} />}
      </CardActions>
    </CardSlot>
  );
}

export function ConnectionList({ busyServerId, onRemove }: Props) {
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
          <ConnectionCard
            key={server.id}
            server={server}
            status={status}
            busyServerId={busyServerId}
            onRemove={onRemove}
          />
        ))}
      </Section>
    );
  });
}
