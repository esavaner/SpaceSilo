import { SectionHeader } from './layout';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, ListRow, Text, theme, useThemeColors } from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import { useGroupInvites } from '@/hooks/useGroupInvites';
import { useServerContext } from '@/providers/ServerProvider';

const Invites = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;

const InviteActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${theme.spacing[200]};
`;

export const PendingGroupInvites = () => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { allServers } = useServerContext();
  const { data: invites, isLoading, errors } = useGroupInvites();
  const { invite: response } = useGroupActions();
  const actingInvite = response.isPending ? response.variables : undefined;

  if (!isLoading && invites.length === 0 && errors.length === 0) {
    return null;
  }

  return (
    <Invites>
      <SectionHeader>
        <Text.H3>{t('invites.title')}</Text.H3>
        {isLoading && invites.length === 0 ? (
          <Text.S color={theme.colors.text.secondary}>{t('invites.loading')}</Text.S>
        ) : null}
      </SectionHeader>

      {invites.map((invite) => {
        const inviterName = invite.inviter.name ?? invite.inviter.email;
        const serverLabel = allServers.find((server) => server.id === invite.serverId)?.label;
        const description = [
          t('invites.by', { name: inviterName }),
          t('invites.access', {
            access: t(invite.access),
          }),
          serverLabel ? t('invites.server', { server: serverLabel }) : undefined,
        ]
          .filter(Boolean)
          .join(' · ');
        const isActing = actingInvite?.id === invite.id && actingInvite.serverId === invite.serverId;

        return (
          <ListRow
            key={`${invite.serverId}:${invite.id}`}
            bordered
            leading={
              <Icon.Users size={20} color={isActing ? colors.text.disabled : colors.primary.default} aria-hidden />
            }
            title={invite.group.name}
            description={description}
            trailing={
              <InviteActions>
                {(['decline', 'accept'] as const).map((action) => (
                  <Button
                    key={action}
                    variant={action === 'decline' ? 'secondary' : 'primary'}
                    size="small"
                    disabled={response.isPending}
                    loading={isActing && actingInvite.action === action}
                    onPress={() => response.mutate({ id: invite.id, serverId: invite.serverId, action })}
                  >
                    {t(action)}
                  </Button>
                ))}
              </InviteActions>
            }
          />
        );
      })}
    </Invites>
  );
};
