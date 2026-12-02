import { ApiError } from '@/api/_client';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { type SessionResponse } from '@repo/shared/common';
import { Button, Text, theme } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import styled from 'styled-components/native';

const Panel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const SessionCard = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const SessionActions = styled.View`
  align-items: flex-start;
  margin-top: ${theme.spacing[200]};
`;

export function ServerSessions({ server }: { server: ServerConnectionWithClient }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = (error: unknown, fallback: string) =>
    error instanceof ApiError ? tApiErr(t, error, fallback) : t(fallback);
  const {
    data: sessions,
    isPending,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['sessions', server.id],
    queryFn: () => server.client.auth.listSessions(),
  });
  const {
    mutate: revoke,
    isPending: isRevoking,
    variables,
  } = useMutation({
    mutationFn: (session: SessionResponse) =>
      session.isCurrent ? server.client.logout() : server.client.auth.revokeSession(session.id),
    onSuccess: () => {
      toast.success(t('connections.details.sessions.revoked'));
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (mutationError) => toast.error(errorMessage(mutationError, 'connections.details.sessions.revokeFailed')),
  });

  const confirmRevoke = (session: SessionResponse) => {
    const title = t('connections.details.sessions.confirmTitle');
    const message = t(
      session.isCurrent ? 'connections.details.sessions.confirmCurrent' : 'connections.details.sessions.confirmOther'
    );
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(message)) revoke(session);
      return;
    }
    Alert.alert(title, message, [
      { text: t('common.actions.cancel'), style: 'cancel' },
      { text: t('connections.details.sessions.revoke'), style: 'destructive', onPress: () => revoke(session) },
    ]);
  };

  const formatDate = (date: string | Date) => new Date(date).toLocaleString(i18n.language);

  return (
    <Panel>
      <Text.H3>{t('connections.details.sessions.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.sessions.description')}</Text.S>
      {isPending ? (
        <Text.S>{t('common.status.loading')}</Text.S>
      ) : isError ? (
        <>
          <Text.S>{errorMessage(error, 'connections.details.sessions.loadFailed')}</Text.S>
          <SessionActions>
            <Button variant="secondary" onPress={() => void refetch()}>
              {t('connections.details.sessions.retry')}
            </Button>
          </SessionActions>
        </>
      ) : sessions.length === 0 ? (
        <Text.S>{t('connections.details.sessions.empty')}</Text.S>
      ) : (
        sessions.map((session) => (
          <SessionCard key={session.id}>
            <Text.M>{session.deviceLabel || t('connections.details.sessions.unknownDevice')}</Text.M>
            {session.isCurrent && <Text.S>{t('connections.details.sessions.current')}</Text.S>}
            <Text.S color={theme.colors.text.secondary}>
              {t('connections.details.sessions.created', { date: formatDate(session.createdAt) })}
            </Text.S>
            <Text.S color={theme.colors.text.secondary}>
              {t('connections.details.sessions.lastUsed', { date: formatDate(session.lastUsedAt) })}
            </Text.S>
            <Text.S color={theme.colors.text.secondary}>
              {t('connections.details.sessions.expires', { date: formatDate(session.expiresAt) })}
            </Text.S>
            <SessionActions>
              <Button
                variant="destructive"
                onPress={() => confirmRevoke(session)}
                disabled={isRevoking}
                loading={isRevoking && variables?.id === session.id}
              >
                {t('connections.details.sessions.revoke')}
              </Button>
            </SessionActions>
          </SessionCard>
        ))
      )}
    </Panel>
  );
}
