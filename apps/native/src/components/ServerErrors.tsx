import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import styled from 'styled-components/native';
import { type ServerQueryError } from '@/hooks/useServerQueries';
import { useReconnectServer } from '@/hooks/useReconnectServer';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import { ClientStatus, isServerDisabledError } from '@/api/_client';

const Banner = styled.View`
  width: 100%;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.error.default};
  background-color: ${theme.colors.error.default};
`;

const Message = styled(Text)`
  flex: 1;
`;

function RetryBanner({ message, retry, pending }: { message: string; retry: () => void; pending?: boolean }) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return (
    <Banner accessibilityRole="alert">
      <Icon.TriangleExclamationPoint color={colors.text.light} size={18} aria-hidden />
      <Message color={colors.text.light}>{message}</Message>
      <Button variant="tertiary" size="small" onPress={retry} loading={pending}>
        {t('retry')}
      </Button>
    </Banner>
  );
}

function ConnectionError({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const { mutate, isPending } = useReconnectServer(server);
  const key = server.client.serverDisabled ? 'connections.unavailable' : 'connections.offline';
  return <RetryBanner message={t(key, { server: server.label })} retry={() => mutate()} pending={isPending} />;
}

type Props = {
  errors: ServerQueryError[];
  disconnected?: 'visible' | 'backups';
  serverId?: string;
  fallback?: ReactNode;
};

export function ServerErrors({ errors, disconnected, serverId, fallback }: Props) {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  // Offline sessions are absent from filteredServers, so there is no query to refetch.
  const offline = disconnected
    ? allServers.filter(({ id, hidden, client }) => {
        if (serverId && id !== serverId) return false;
        if (hidden || client.status === ClientStatus.LOGGED_OUT || client.status === ClientStatus.INITIALIZING)
          return false;
        if (disconnected === 'backups' && client.account && client.account.role !== 'admin') return false;
        return client.status === ClientStatus.ERROR || (client.serverDisabled && client.account?.role !== 'owner');
      })
    : [];

  if (!offline.length && !errors.length) return fallback ?? null;

  return (
    <>
      {offline.map((server) => (
        <ConnectionError key={server.id} server={server} />
      ))}
      {errors.map(({ serverId, label, error, refetch }) => {
        if (offline.some((server) => server.id === serverId)) return null;
        const key = isServerDisabledError(error) ? 'connections.unavailable' : 'connections.loadFailed';
        return <RetryBanner key={serverId} message={t(key, { server: label })} retry={refetch} />;
      })}
    </>
  );
}
