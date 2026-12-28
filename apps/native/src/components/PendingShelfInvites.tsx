import { useIsFocused } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Badge, Button, LoadingState, Text } from '@repo/shared/native';
import { useShelfActions } from '@/hooks/useShelfActions';
import { useServerQueries } from '@/hooks/useServerQueries';
import { useServerContext } from '@/providers/ServerProvider';
import { ShelfIdentity } from './ShelfIdentity';
import { ServerErrors } from './ServerErrors';
import { Panel, Row, Section, SecondaryText, WrappingRow } from './layout';

type InviteActionsProps = {
  id: string;
  serverId: string;
  description: string;
  response: ReturnType<typeof useShelfActions>['invite'];
};

export function InviteActions({ id, serverId, description, response }: InviteActionsProps) {
  const { t } = useTranslation();
  const pending = response.isPending ? response.variables : undefined;
  const isActing = pending?.id === id && pending.serverId === serverId;
  return (
    <WrappingRow>
      {(['decline', 'accept'] as const).map((action) => (
        <Button
          key={action}
          variant={action === 'decline' ? 'tertiary' : 'primary'}
          disabled={response.isPending}
          loading={isActing && pending.action === action}
          onPress={() => response.mutate({ id, serverId, action, description })}
        >
          {t(action)}
        </Button>
      ))}
    </WrappingRow>
  );
}

export const PendingShelfInvites = () => {
  const { t } = useTranslation();
  const { allServers, filteredServers } = useServerContext();
  const focused = useIsFocused();
  const {
    data: invites,
    isLoading,
    errors,
  } = useServerQueries({
    resource: 'shelfInvites',
    enabled: focused,
    servers: filteredServers,
    queryFn: (server) => server.client.shelves.findInvites(),
  });
  const { invite: response } = useShelfActions();

  if (!isLoading && !invites.length && !errors.length) return null;

  return (
    <Section>
      <Text.H3>{t('invites.title')}</Text.H3>
      <ServerErrors errors={errors} />
      {isLoading && !invites.length ? <LoadingState label={t('invites.loading')} /> : null}
      {invites.map((invite) => {
        const serverLabel = allServers.find((server) => server.id === invite.serverId)?.label;
        return (
          <Panel key={`${invite.serverId}:${invite.id}`}>
            <Row>
              <ShelfIdentity shelf={invite.shelf} subtitle={serverLabel} />
              <Badge style={{ alignSelf: 'center' }}>{t(`files.access.${invite.access}`)}</Badge>
            </Row>
            <WrappingRow style={{ justifyContent: 'space-between' }}>
              <SecondaryText>{t('invites.by', { name: invite.inviter.name || invite.inviter.email })}</SecondaryText>
              <Row style={{ marginLeft: 'auto' }}>
                <InviteActions
                  id={invite.id}
                  serverId={invite.serverId}
                  description={[invite.shelf.name, serverLabel].filter(Boolean).join(' · ')}
                  response={response}
                />
              </Row>
            </WrappingRow>
          </Panel>
        );
      })}
    </Section>
  );
};
