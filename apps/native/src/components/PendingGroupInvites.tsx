import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, ListRow, Text, theme, useThemeColors } from '@repo/shared/native';
import { ServerErrors } from '@/components/ServerErrors';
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

const Heading = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
`;

const InviteActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${theme.spacing[200]};
`;

type ActingInvite = {
  inviteId: string;
  serverId: string;
  action: 'accept' | 'decline';
};

export const PendingGroupInvites = () => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { allServers } = useServerContext();
  const { data: invites, isLoading, errors } = useGroupInvites();
  const { acceptInvite, declineInvite, isAcceptingInvite, isDecliningInvite } = useGroupActions();
  const [actingInvite, setActingInvite] = useState<ActingInvite>();

  if (!isLoading && invites.length === 0 && errors.length === 0) {
    return null;
  }

  return (
    <Invites>
      <Heading>
        <Text.H3>{t('groups.invites.title')}</Text.H3>
        {isLoading && invites.length === 0 ? (
          <Text.S color={theme.colors.text.secondary}>{t('groups.invites.loading')}</Text.S>
        ) : null}
      </Heading>

      <ServerErrors errors={errors} />

      {invites.map((invite) => {
        const inviterName = invite.inviter.name ?? invite.inviter.email;
        const serverLabel = allServers.find((server) => server.id === invite.serverId)?.label;
        const description = [
          t('groups.invites.invitedBy', { name: inviterName }),
          t('groups.invites.access', {
            access: t(`groups.membersModal.levels.${invite.access}`),
          }),
          serverLabel ? t('groups.invites.server', { server: serverLabel }) : undefined,
        ]
          .filter(Boolean)
          .join(' · ');
        const isActing = actingInvite?.inviteId === invite.id && actingInvite.serverId === invite.serverId;

        const clearActingInvite = () =>
          setActingInvite((current) =>
            current?.inviteId === invite.id && current.serverId === invite.serverId ? undefined : current
          );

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
                <Button
                  variant="secondary"
                  size="small"
                  disabled={Boolean(actingInvite) || isAcceptingInvite || isDecliningInvite}
                  loading={isActing && actingInvite?.action === 'decline'}
                  onPress={() => {
                    setActingInvite({ inviteId: invite.id, serverId: invite.serverId, action: 'decline' });
                    declineInvite({ inviteId: invite.id, serverId: invite.serverId }, { onSettled: clearActingInvite });
                  }}
                >
                  {t('groups.invites.actions.decline')}
                </Button>
                <Button
                  size="small"
                  disabled={Boolean(actingInvite) || isAcceptingInvite || isDecliningInvite}
                  loading={isActing && actingInvite?.action === 'accept'}
                  onPress={() => {
                    setActingInvite({ inviteId: invite.id, serverId: invite.serverId, action: 'accept' });
                    acceptInvite({ inviteId: invite.id, serverId: invite.serverId }, { onSettled: clearActingInvite });
                  }}
                >
                  {t('groups.invites.actions.accept')}
                </Button>
              </InviteActions>
            }
          />
        );
      })}
    </Invites>
  );
};
