import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { Button, Input, Text, theme } from '@repo/shared/components';
import { toast } from '@repo/shared/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const Panel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const Actions = styled.View`
  align-items: flex-start;
  margin-top: ${theme.spacing[200]};
`;

export function ServerProfile({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const userId = server.client.account?.id;
  const queryKey = ['profile', server.id, userId];
  const [name, setName] = useState('');

  const {
    data: profile,
    isPending,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: () => server.client.users.findOne(userId!),
    enabled: !!userId,
  });

  useEffect(() => {
    setName(profile?.name ?? '');
  }, [profile?.name]);

  const { mutate: save, isPending: isSaving } = useMutation({
    mutationFn: (value: string) => server.client.users.update(userId!, { name: value }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
      if (server.client.account) server.client.account = { ...server.client.account, name: updated.name };
      toast.success(t('connections.details.profile.saved'));
    },
    onError: (mutationError) => toast.error(tApiErr(t, mutationError, 'connections.details.profile.saveFailed')),
  });

  const trimmed = name.trim();

  return (
    <Panel>
      <Text.H3>{t('connections.details.profile.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.profile.description')}</Text.S>
      {!userId || isPending ? (
        <Text.S>{t('common.status.loading')}</Text.S>
      ) : isError ? (
        <>
          <Text.S>{tApiErr(t, error, 'connections.details.profile.loadFailed')}</Text.S>
          <Actions>
            <Button variant="secondary" onPress={() => void refetch()}>
              {t('connections.details.profile.retry')}
            </Button>
          </Actions>
        </>
      ) : (
        <>
          <Input label={t('inputs.email')} value={profile.email} editable={false} />
          <Input
            label={t('connections.details.profile.name')}
            placeholder={t('connections.details.profile.namePlaceholder')}
            value={name}
            onChangeText={setName}
            onSubmitEditing={() => trimmed !== (profile.name ?? '') && save(trimmed)}
          />
          <Actions>
            <Button onPress={() => save(trimmed)} loading={isSaving} disabled={trimmed === (profile.name ?? '')}>
              {t('common.actions.save')}
            </Button>
          </Actions>
        </>
      )}
    </Panel>
  );
}
