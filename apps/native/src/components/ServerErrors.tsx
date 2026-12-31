import { hasServerWideAccess } from '@repo/shared/common';
import { Button, Icon, IconButton, Text, theme, useThemeColors } from '@repo/shared/native';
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
  background-color: ${theme.colors.error.base};
`;

const Message = styled(Text)`
  flex: 1;
`;

type BannerActions = { onDismiss?: () => void; onRetryStart?: () => void };

function RetryBanner({
  message,
  retry,
  pending,
  onDismiss,
  onRetryStart,
}: BannerActions & { message: string; retry: () => void; pending?: boolean }) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return (
    <Banner accessibilityRole="alert">
      <Icon.TriangleExclamationPoint color={colors.text.light} size={18} aria-hidden />
      <Message color={colors.text.light}>{message}</Message>
      <Button
        variant="secondary"
        size="small"
        onPress={() => {
          onRetryStart?.();
          retry();
        }}
        loading={pending}
      >
        {t('retry')}
      </Button>
      {onDismiss && (
        <IconButton
          icon={Icon.X}
          tone="light"
          center
          size="small"
          accessibilityLabel={t('close')}
          onPress={onDismiss}
        />
      )}
    </Banner>
  );
}

function ConnectionError({ server, ...actions }: BannerActions & { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const { mutate, isPending } = useReconnectServer(server);
  const key = server.client.serverDisabled ? 'connections.unavailable' : 'connections.offline';
  return (
    <RetryBanner message={t(key, { server: server.label })} retry={() => mutate()} pending={isPending} {...actions} />
  );
}

type Props = {
  errors: ServerQueryError[];
  disconnected?: 'visible' | 'backups';
  serverId?: string;
  fallback?: ReactNode;
  onRetryStart?: () => void;
};

export function ServerErrors({ errors, disconnected, serverId, fallback, onRetryStart }: Props) {
  const { t } = useTranslation();
  const { allServers, filteredServers, dismissServerError } = useServerContext();
  // Offline sessions are absent from filteredServers, so there is no query to refetch.
  const offline = disconnected
    ? allServers.filter(({ id, hidden, client }) => {
        if (serverId && id !== serverId) return false;
        if (hidden || client.status === ClientStatus.LOGGED_OUT || client.status === ClientStatus.INITIALIZING)
          return false;
        if (disconnected === 'backups' && client.account && !hasServerWideAccess(client.account.role)) return false;
        return client.status === ClientStatus.ERROR || (client.serverDisabled && client.account?.role !== 'owner');
      })
    : [];

  // Use the same visible connections on every tab, including servers without backup access.
  const canDismiss =
    disconnected &&
    !serverId &&
    filteredServers.some((server) => !errors.some((error) => error.serverId === server.id));
  const dismissed = (id: string) =>
    canDismiss && allServers.some((server) => server.id === id && server.dismissedError);
  const connections = offline.filter((server) => !dismissed(server.id));
  const failures = errors.filter(
    (error) => !dismissed(error.serverId) && !offline.some((server) => server.id === error.serverId)
  );
  if (!connections.length && !failures.length) return fallback ?? null;

  return (
    <>
      {connections.map((server) => (
        <ConnectionError
          key={server.id}
          server={server}
          onRetryStart={onRetryStart}
          onDismiss={canDismiss ? () => dismissServerError(server.id) : undefined}
        />
      ))}
      {failures.map(({ serverId, resource, label, error, refetch }) => {
        const key = isServerDisabledError(error) ? 'connections.unavailable' : 'connections.loadFailed';
        return (
          <RetryBanner
            key={serverId}
            message={t(key, { server: label })}
            retry={refetch}
            onRetryStart={onRetryStart}
            onDismiss={canDismiss ? () => dismissServerError(serverId, resource) : undefined}
          />
        );
      })}
    </>
  );
}
