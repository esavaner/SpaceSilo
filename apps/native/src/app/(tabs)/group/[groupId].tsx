import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { hasGroupAccess, type GroupMemberResponse } from '@repo/shared/common';
import { Button, Icon, LoadingState, Text, theme, useModal } from '@repo/shared/native';
import { BaseLayout } from '@/components/base-layout';
import { GroupIdentity } from '@/components/GroupIdentity';
import { GroupMember } from '@/components/GroupMember';
import { Row, SecondaryText, Section, SectionHeader, WrappingRow } from '@/components/layout';
import { GroupOptionsDropdown } from '@/components/dropdowns/GroupOptions.dropdown';
import { GroupAddMembersModal } from '@/components/modals/GroupAddMembers.modal';
import { GroupExitModal } from '@/components/modals/GroupExit.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { getGroupAccess, type GroupDetail } from '@/hooks/useGroupList';
import { useGroupActions } from '@/hooks/useGroupActions';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';

const Content = styled.View`
  padding: ${theme.spacing[400]};
  gap: ${theme.spacing[600]};
  width: 100%;
  max-width: 1080px;
  align-self: center;
`;

const Columns = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${theme.spacing[400]};
`;

const Panel = styled(Section)`
  flex-grow: 1;
  flex-basis: 320px;
  max-width: 100%;
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
`;

const InfoRow = ({ label, value }: { label: string; value: string }) => (
  <SectionHeader>
    <SecondaryText>{label}</SecondaryText>
    <Text.S selectable style={{ flexShrink: 1, textAlign: 'right' }}>
      {value}
    </Text.S>
  </SectionHeader>
);

function RemoveMemberModal({ group, member }: { group: GroupDetail; member: GroupMemberResponse }) {
  const { t } = useTranslation();
  const { removeMember, isPending } = useGroupActions();
  return (
    <ConfirmModal
      title={t('groups.removeMember', { name: member.user.name || member.user.email })}
      message={t('groups.removeMemberHelp', { group: group.name })}
      confirmLabel={t('remove')}
      destructive
      loading={isPending}
      closeOnConfirm={false}
      onConfirm={() => removeMember({ id: group.id, serverId: group.serverId, userId: member.userId })}
    />
  );
}

export default function SingleGroupPage() {
  const { t, i18n } = useTranslation();
  const { groupId, serverId } = useLocalSearchParams<{ groupId: string; serverId?: string }>();
  const { allServers } = useServerContext();
  const { openModal } = useModal();
  const { updateMember, isPending } = useGroupActions();

  const getServerById = (id?: string) => (id ? allServers.find((server) => server.id === id) : undefined);

  const { data: group, isFetching } = useQuery<GroupDetail | null>({
    queryKey: ['groups', serverId ?? null, 'detail', groupId],
    enabled: Boolean(groupId),
    queryFn: async () => {
      if (!groupId) {
        return null;
      }

      const loadGroup = async (server: ServerConnectionWithClient) => {
        const result = await server.client.groups.findOne(groupId);
        return { ...result, serverId: server.id };
      };
      const directServer = getServerById(serverId);
      if (directServer) return loadGroup(directServer);

      for (const server of allServers) {
        try {
          return await loadGroup(server);
        } catch {
          continue;
        }
      }

      return null;
    },
  });

  const currentServer = getServerById(group?.serverId ?? serverId);
  const refresh = { page: 'group', groupId, serverId: currentServer?.id ?? serverId } as const;
  const currentAccount = currentServer?.client.account;
  if (!group && isFetching) {
    return (
      <BaseLayout refresh={refresh}>
        <LoadingState label={t('groups.loading')} />
      </BaseLayout>
    );
  }

  if (!group) {
    return (
      <BaseLayout refresh={refresh}>
        <Content>
          <Text.H2>{t('api.group.notFound')}</Text.H2>
          <Button variant="secondary" onPress={() => router.replace('/groups')}>
            <Icon.ArrowLeft size={18} aria-hidden />
            {t('groups.back')}
          </Button>
        </Content>
      </BaseLayout>
    );
  }

  const access = getGroupAccess(group, currentAccount);
  const isOwner = group.ownerId === currentAccount?.id;
  const members = group.members.filter((member) => member.userId !== group.ownerId);
  const canLeave = members.some((member) => member.userId === currentAccount?.id);
  const canAdmin = !group.personal && hasGroupAccess(access, 'admin');
  const owner = isOwner ? currentAccount : group.members.find((member) => member.userId === group.ownerId)?.user;
  const back = () => router.replace('/groups');

  return (
    <BaseLayout
      refresh={refresh}
      refreshing={isFetching}
      header={
        <Button variant="tertiary" onPress={back}>
          <Icon.ArrowLeft size={18} aria-hidden />
          {t('groups.back')}
        </Button>
      }
    >
      <Content>
        <SectionHeader style={{ zIndex: theme.zIndex.raised }}>
          <GroupIdentity large group={group} subtitle={t(group.personal ? 'personal' : 'shared')} />
          {access === 'owner' && <GroupOptionsDropdown group={group} onExit={back} />}
        </SectionHeader>
        <Columns>
          <Panel>
            <Text.H3>{t('groups.info')}</Text.H3>
            <InfoRow label={t('server')} value={currentServer?.label ?? group.serverId} />
            <InfoRow label={t('groupId')} value={group.id} />
            <InfoRow
              label={t('files.info.created')}
              value={new Date(group.createdAt).toLocaleDateString(i18n.language, { dateStyle: 'medium' })}
            />
            {group.albumIds && <InfoRow label={t('groups.albums')} value={String(group.albumIds.length)} />}
            {group.photoIds && <InfoRow label={t('groups.photos')} value={String(group.photoIds.length)} />}
          </Panel>
          <Panel style={{ flexGrow: 2, flexBasis: 390 }}>
            <WrappingRow style={{ justifyContent: 'space-between' }}>
              <Text.H3>{t('groups.membership')}</Text.H3>
              {canAdmin && (
                <Button size="small" onPress={() => openModal(<GroupAddMembersModal group={group} />)}>
                  <Icon.Plus size={16} aria-hidden />
                  {t('invites.add')}
                </Button>
              )}
            </WrappingRow>
            {!isOwner && <InfoRow label={t('files.info.access')} value={t(`files.access.${access}`)} />}
            {owner ? <GroupMember user={owner} access="owner" /> : <InfoRow label={t('owner')} value={group.ownerId} />}
            {members.map((member, index) => {
              const canRemove = canAdmin && member.userId !== currentAccount?.id;
              return (
                <Row key={member.userId} style={{ zIndex: members.length - index }}>
                  <GroupMember
                    user={member.user}
                    access={member.access}
                    disabled={isPending}
                    onChange={
                      canAdmin
                        ? (level) =>
                            updateMember({
                              id: group.id,
                              serverId: group.serverId,
                              userId: member.userId,
                              access: level,
                            })
                        : undefined
                    }
                    onRemove={
                      canRemove ? () => openModal(<RemoveMemberModal group={group} member={member} />) : undefined
                    }
                  />
                </Row>
              );
            })}
            {group.personal ? (
              <SecondaryText>{t('groups.personalHelp')}</SecondaryText>
            ) : !members.length ? (
              <SecondaryText>{t('groups.noMembers')}</SecondaryText>
            ) : null}
            {canLeave && (
              <Button
                variant="tertiary"
                style={{ alignSelf: 'flex-start' }}
                onPress={() => openModal(<GroupExitModal action="leave" group={group} onSuccess={back} />)}
              >
                <Text.Button color={theme.colors.error.default}>{t('groups.leave')}</Text.Button>
              </Button>
            )}
          </Panel>
        </Columns>
      </Content>
    </BaseLayout>
  );
}
