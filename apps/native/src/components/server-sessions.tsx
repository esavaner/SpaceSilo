import { FormActions, InsetPanel, SecondaryText, WrappingRow } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { paginationLabels } from '@/i18n/control-labels';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getListState } from '@/utils/list-state';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  Icon,
  LoadingState,
  Pagination,
  Text,
  useModal,
  usePagination,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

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
    mutationFn: (id: string) => server.client.auth.revokeSession(id),
    onSuccess: () => {
      toast.success('sessionRevoked', t('sessions.revoked'));
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (mutationError) => toast.error('sessionRevokeFailed', tApiErr(t, mutationError, 'sessions.revokeFailed')),
  });

  const confirmRevoke = (id: string) => {
    openModal(
      <ConfirmModal
        title={t('sessions.confirm')}
        message={t('sessions.confirmOther')}
        confirmLabel={t('sessions.revoke')}
        destructive
        onConfirm={() => revoke(id)}
      />
    );
  };

  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(sessions, 5);
  const formatDate = (date: string | Date) => new Date(date).toLocaleString(i18n.language);
  const listState = getListState(totalCount, isFetching);

  return (
    <SettingsPanel>
      <SettingsHeading icon={Icon.Smartphone} title={t('sessions.title')} />
      <SecondaryText>{t('sessions.help')}</SecondaryText>
      {isError && <ErrorMessage>{tApiErr(t, error, 'sessions.loadFailed')}</ErrorMessage>}
      <Pagination
        variant="simple"
        jumper
        style={{ alignSelf: 'center' }}
        currentPage={currentPage}
        totalCount={totalCount}
        perPage={itemsPerPage}
        paginate={paginate}
        labels={paginationLabels(t)}
      />
      {listState === 'loading' ? (
        <LoadingState label={t('loading')} />
      ) : !isError && listState === 'empty' ? (
        <EmptyState compact description={t('sessions.empty')} />
      ) : (
        currentItems.map((session) => (
          <InsetPanel key={session.id}>
            <WrappingRow>
              <Text.M weight={700} style={{ maxWidth: '100%' }}>
                {session.deviceLabel || t('sessions.unknown')}
              </Text.M>
              {session.isCurrent && (
                <Badge variant="success" size="sm">
                  {t('sessions.current')}
                </Badge>
              )}
            </WrappingRow>
            <SecondaryText>{t('sessions.created', { date: formatDate(session.createdAt) })}</SecondaryText>
            <SecondaryText>{t('sessions.lastUsed', { date: formatDate(session.lastUsedAt) })}</SecondaryText>
            <SecondaryText>{t('expires', { date: formatDate(session.expiresAt) })}</SecondaryText>
            {!session.isCurrent && (
              <FormActions>
                <Button
                  variant="secondary"
                  size="small"
                  onPress={() => confirmRevoke(session.id)}
                  disabled={isRevoking}
                  loading={isRevoking && variables === session.id}
                >
                  {t('sessions.revoke')}
                </Button>
              </FormActions>
            )}
          </InsetPanel>
        ))
      )}
    </SettingsPanel>
  );
}
