import { Section } from './layout';
import { SettingsHeading } from './settings-layout';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getListState } from '@/utils/list-state';
import { type SessionResponse } from '@repo/shared/common';
import { Button, EmptyState, Icon, LoadingState, Text, theme, useModal } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const SessionCard = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  background-color: ${theme.colors.surface.default};
  border-radius: ${theme.radius[400]};
`;

const SessionActions = styled.View`
  align-items: flex-start;
  margin-top: ${theme.spacing[200]};
`;

export function ServerSessions({ server }: { server: ServerConnectionWithClient }) {
  const { t, i18n } = useTranslation();
  const { openModal } = useModal();
  const queryClient = useQueryClient();
  const {
    data: sessions = [],
    isFetching,
    isError,
    error,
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
      toast.success(t('sessions.revoked'));
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (mutationError) => toast.error(tApiErr(t, mutationError, 'sessions.revokeFailed')),
  });

  const confirmRevoke = (session: SessionResponse) => {
    const title = t('sessions.confirm');
    const message = t(session.isCurrent ? 'sessions.confirmCurrent' : 'sessions.confirmOther');
    openModal(
      <ConfirmModal
        title={title}
        message={message}
        confirmLabel={t('sessions.revoke')}
        destructive
        onConfirm={() => revoke(session)}
      />
    );
  };

  const formatDate = (date: string | Date) => new Date(date).toLocaleString(i18n.language);
  const listState = getListState(sessions.length, isFetching);

  return (
    <Section>
      <SettingsHeading icon={Icon.Smartphone} title={t('sessions.title')} />
      <Text.S color={theme.colors.text.secondary}>{t('sessions.help')}</Text.S>
      {isError && <Text.S>{tApiErr(t, error, 'sessions.loadFailed')}</Text.S>}
      {listState === 'loading' ? (
        <LoadingState label={t('loading')} />
      ) : !isError && listState === 'empty' ? (
        <EmptyState description={t('sessions.empty')} />
      ) : (
        sessions.map((session) => (
          <SessionCard key={session.id}>
            <Text.M weight={700}>{session.deviceLabel || t('sessions.unknown')}</Text.M>
            {session.isCurrent && <Text.S>{t('sessions.current')}</Text.S>}
            <Text.S color={theme.colors.text.secondary}>
              {t('sessions.created', { date: formatDate(session.createdAt) })}
            </Text.S>
            <Text.S color={theme.colors.text.secondary}>
              {t('sessions.lastUsed', { date: formatDate(session.lastUsedAt) })}
            </Text.S>
            <Text.S color={theme.colors.text.secondary}>
              {t('sessions.expires', { date: formatDate(session.expiresAt) })}
            </Text.S>
            <SessionActions>
              <Button
                variant="destructive"
                onPress={() => confirmRevoke(session)}
                disabled={isRevoking}
                loading={isRevoking && variables?.id === session.id}
              >
                {t('sessions.revoke')}
              </Button>
            </SessionActions>
          </SessionCard>
        ))
      )}
    </Section>
  );
}
