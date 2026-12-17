import { useTranslation } from 'react-i18next';
import { Badge, Button, Text } from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import { useGroupInvites } from '@/hooks/useGroupInvites';
import { useServerContext } from '@/providers/ServerProvider';
import { GroupIdentity } from './GroupIdentity';
import { ServerErrors } from './ServerErrors';
import { Panel, Row, Section, SecondaryText, WrappingRow } from './layout';

export const PendingGroupInvites = () => {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  const { data: invites, isLoading, errors } = useGroupInvites();
  const { invite: response } = useGroupActions();
  const actingInvite = response.isPending ? response.variables : undefined;

  if (!isLoading && !invites.length && !errors.length) return null;

  return (
    <Section>
      <Text.H3>{t('invites.title')}</Text.H3>
      <ServerErrors errors={errors} />
      {isLoading && !invites.length ? <SecondaryText>{t('invites.loading')}</SecondaryText> : null}
      {invites.map((invite) => {
        const serverLabel = allServers.find((server) => server.id === invite.serverId)?.label;
        const isActing = actingInvite?.id === invite.id && actingInvite.serverId === invite.serverId;
        return (
          <Panel key={`${invite.serverId}:${invite.id}`}>
            <Row>
              <GroupIdentity group={invite.group} subtitle={serverLabel} />
              <Badge style={{ alignSelf: 'center' }}>{t(`files.access.${invite.access}`)}</Badge>
            </Row>
            <WrappingRow style={{ justifyContent: 'space-between' }}>
              <SecondaryText>{t('invites.by', { name: invite.inviter.name || invite.inviter.email })}</SecondaryText>
              <Row style={{ marginLeft: 'auto' }}>
                {(['decline', 'accept'] as const).map((action) => (
                  <Button
                    key={action}
                    variant={action === 'decline' ? 'tertiary' : 'primary'}
                    disabled={response.isPending}
                    loading={isActing && actingInvite.action === action}
                    onPress={() => response.mutate({ id: invite.id, serverId: invite.serverId, action })}
                  >
                    {t(action)}
                  </Button>
                ))}
              </Row>
            </WrappingRow>
          </Panel>
        );
      })}
    </Section>
  );
};
