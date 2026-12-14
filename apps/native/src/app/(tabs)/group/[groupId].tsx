import { WrappingRow, Section, SectionHeader } from '@/components/layout';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Platform, View, type ViewProps } from 'react-native';
import styled from 'styled-components/native';
import {
  Avatar,
  Badge,
  Button,
  DropdownMenu,
  DropdownOption,
  EmptyState,
  LoadingState,
  Icon,
  ListRow,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { GroupFormModal } from '@/components/modals/GroupForm.modal';
import { GroupAddMembersModal } from '@/components/modals/GroupAddMembers.modal';
import { GroupExitModal } from '@/components/modals/GroupExit.modal';
import { GroupTransferOwnershipModal } from '@/components/modals/GroupTransferOwnership.modal';
import { BaseLayout } from '@/components/base-layout';
import { useGroupActions } from '@/hooks/useGroupActions';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  type AddGroupMemberRequest,
  GroupAccessLevel,
  type GroupResponse,
  type UserResponse,
} from '@repo/shared/common';
import { useTranslation } from 'react-i18next';

type AccessLevel = NonNullable<AddGroupMemberRequest['access']>;
type GroupMemberWithUser = NonNullable<GroupResponse['members']>[number] & {
  user: Pick<UserResponse, 'id' | 'email' | 'name' | 'color'>;
};

type GroupDetail = Omit<GroupResponse, 'members'> & {
  serverId: string;
  members: GroupMemberWithUser[];
};

const Stack = styled.View`
  gap: ${theme.spacing[400]};
`;
const Card = styled.View`
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;
const HeaderRow = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[400]};
`;
const Heading = styled.View`
  flex: 1;
  gap: ${theme.spacing[200]};
`;
const ColorSwatch = styled.View<{ $color: string }>`
  width: 12px;
  height: 12px;
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius.full};
  background-color: ${({ $color }) => $color};
`;
const AccessSelect = ({ value, onChange }: { value: AccessLevel; onChange: (value: AccessLevel) => void }) => {
  const { t } = useTranslation();
  const accessOptions = [
    { label: t('admin'), value: 'admin' },
    { label: t('edit'), value: 'edit' },
    { label: t('groups.membersModal.levels.read'), value: 'read' },
  ] as const satisfies { label: string; value: AccessLevel }[];
  const selectedLabel =
    accessOptions.find((option) => option.value === value)?.label ?? t('groups.membersModal.levels.read');

  return (
    <DropdownMenu
      label={t('groups.membersModal.access')}
      closeLabel={t('close')}
      trigger={({ isOpen, toggle, menuId }) => (
        <Button
          variant="secondary"
          size="small"
          accessibilityLabel={`${t('groups.membersModal.access')}: ${selectedLabel}`}
          accessibilityState={{ expanded: isOpen }}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
          onPress={toggle}
        >
          {selectedLabel}
          <Icon.ChevronDown size={18} aria-hidden />
        </Button>
      )}
    >
      {({ close, menuId }) => (
        <View
          nativeID={menuId}
          role={(Platform.OS === 'web' ? 'listbox' : 'list') as ViewProps['role']}
          accessibilityLabel={t('groups.membersModal.access')}
        >
          {accessOptions.map((option) => (
            <DropdownOption
              key={option.value}
              role="option"
              selected={option.value === value}
              onPress={() => {
                close();
                onChange(option.value);
              }}
            >
              <Text.S>{option.label}</Text.S>
              {option.value === value && <Icon.Check size={18} aria-hidden />}
            </DropdownOption>
          ))}
        </View>
      )}
    </DropdownMenu>
  );
};

export default function SingleGroupPage() {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { groupId, serverId } = useLocalSearchParams<{ groupId: string; serverId?: string }>();
  const { allServers } = useServerContext();
  const { openModal } = useModal();
  const { removeMember, updateMember, isPending } = useGroupActions();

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
        return { ...result, members: (result.members ?? []) as GroupMemberWithUser[], serverId: server.id };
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
  const currentUserId = currentAccount?.id;
  const isOwner = Boolean(group && currentUserId && group.ownerId === currentUserId);
  const canManageGroup = isOwner || currentAccount?.role === 'owner' || currentAccount?.role === 'admin';
  const canAdminGroup =
    canManageGroup ||
    Boolean(
      group?.members.some((member) => member.userId === currentUserId && member.access === GroupAccessLevel.admin)
    );
  const canLeaveGroup = Boolean(
    group &&
    currentUserId &&
    group.ownerId !== currentUserId &&
    group.members.some((member) => member.userId === currentUserId)
  );
  const transferCandidates = group?.members.filter((member) => member.userId !== group.ownerId) ?? [];

  const handleAccessChange = (member: GroupMemberWithUser, access: AccessLevel) => {
    if (!group) {
      return;
    }

    updateMember({ id: group.id, serverId: group.serverId, userId: member.userId, access });
  };

  const handleRemoveMember = (member: GroupMemberWithUser) => {
    if (!group) {
      return;
    }

    removeMember({ id: group.id, serverId: group.serverId, userId: member.userId });
  };

  if (!group && isFetching) {
    return (
      <BaseLayout refresh={refresh}>
        <LoadingState label={t('groups.details.loading')} />
      </BaseLayout>
    );
  }

  if (!group) {
    return (
      <BaseLayout refresh={refresh}>
        <Stack>
          <Text.H2>{t('groupNotFound')}</Text.H2>
          <Button variant="secondary" onPress={() => router.replace('/groups')}>
            <Icon.ArrowLeft size={18} aria-hidden />
            {t('groups.details.backToGroups')}
          </Button>
        </Stack>
      </BaseLayout>
    );
  }

  return (
    <BaseLayout
      refresh={refresh}
      refreshing={isFetching}
      header={
        <Button variant="tertiary" onPress={() => router.replace('/groups')}>
          <Icon.ArrowLeft size={18} color={colors.primary.default} aria-hidden />
          {t('groups.details.backToGroups')}
        </Button>
      }
    >
      <Card>
        <HeaderRow>
          <Avatar alt={group.name} size="lg" color={group.color ?? undefined} />

          <Heading>
            <WrappingRow>
              <Text.H2>{group.name}</Text.H2>
              {isOwner ? <Badge variant="info">{t('groups.details.ownedByYou')}</Badge> : null}
              {group.personal ? <Badge>{t('personal')}</Badge> : <Badge>{t('shared')}</Badge>}
            </WrappingRow>

            <Text color={theme.colors.text.secondary}>#{group.id}</Text>
          </Heading>
        </HeaderRow>

        <WrappingRow>
          <Badge>{`${group.members.length} ${t('common.nouns.members')}`}</Badge>
          <Badge>{`${group.albumIds?.length ?? 0} ${t('common.nouns.albums')}`}</Badge>
          <Badge>{`${group.photoIds?.length ?? 0} ${t('common.nouns.photos')}`}</Badge>
          <Badge>
            <ColorSwatch $color={group.color ?? 'transparent'} />
            <Text.S>{t('groups.details.color')}</Text.S>
          </Badge>
        </WrappingRow>

        {canAdminGroup && !group.personal ? (
          <WrappingRow>
            <Button onPress={() => openModal(<GroupAddMembersModal group={group} />)}>
              <Icon.Plus size={18} aria-hidden />
              {t('addMembers')}
            </Button>
          </WrappingRow>
        ) : null}

        {canManageGroup ? (
          <WrappingRow>
            <Button variant="secondary" onPress={() => openModal(<GroupFormModal group={group} />)}>
              <Icon.PenLine size={18} aria-hidden />
              {t('groups.details.editGroup')}
            </Button>
            {!group.personal && transferCandidates.length > 0 ? (
              <Button variant="secondary" onPress={() => openModal(<GroupTransferOwnershipModal group={group} />)}>
                <Icon.Users size={18} aria-hidden />
                {t('transferOwnership')}
              </Button>
            ) : null}
            <Button
              variant="destructive"
              onPress={() =>
                openModal(<GroupExitModal action="remove" group={group} onSuccess={() => router.replace('/groups')} />)
              }
            >
              <Icon.Trash size={18} aria-hidden />
              {t('groups.details.removeGroup')}
            </Button>
          </WrappingRow>
        ) : null}

        {canLeaveGroup ? (
          <WrappingRow>
            <Button
              variant="destructive"
              onPress={() =>
                openModal(<GroupExitModal action="leave" group={group} onSuccess={() => router.replace('/groups')} />)
              }
            >
              {t('groups.details.leaveGroup')}
            </Button>
          </WrappingRow>
        ) : null}
      </Card>

      <Section>
        <SectionHeader>
          <Text.H3>{t('groups.details.members')}</Text.H3>
          <Text color={theme.colors.text.secondary}>{group.members.length}</Text>
        </SectionHeader>

        {group.members.length === 0 ? (
          <EmptyState
            description={t('groups.details.emptyMembers')}
            action={
              canAdminGroup && !group.personal ? (
                <Button
                  onPress={() => openModal(<GroupAddMembersModal group={group} />)}
                  style={{ alignSelf: 'flex-start' }}
                >
                  <Icon.Plus size={18} />
                  {t('addMembers')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Section>
            {group.members.map((member, index) => {
              const memberIsOwner = member.userId === group.ownerId;

              return (
                <ListRow
                  key={member.userId}
                  style={{ zIndex: group.members.length - index }}
                  leading={<Avatar alt={member.user.name ?? member.user.email} />}
                  title={
                    <WrappingRow>
                      <Text weight={500}>{member.user.name ?? member.user.email}</Text>
                      {memberIsOwner ? <Badge variant="success">{t('owner')}</Badge> : null}
                    </WrappingRow>
                  }
                  description={member.user.email}
                  trailing={
                    canAdminGroup && !memberIsOwner ? (
                      <WrappingRow>
                        <AccessSelect value={member.access} onChange={(value) => handleAccessChange(member, value)} />
                        <Button
                          variant="tertiary"
                          size="small"
                          disabled={isPending}
                          accessibilityLabel={t('groups.details.removeMember', {
                            name: member.user.name ?? member.user.email,
                          })}
                          onPress={() => handleRemoveMember(member)}
                        >
                          <Icon.Trash
                            size={18}
                            color={isPending ? colors.text.disabled : colors.primary.default}
                            aria-hidden
                          />
                        </Button>
                      </WrappingRow>
                    ) : (
                      <Badge variant={memberIsOwner ? 'success' : 'neutral'}>
                        {memberIsOwner ? t('groups.details.fullAccess') : member.access}
                      </Badge>
                    )
                  }
                />
              );
            })}
          </Section>
        )}
      </Section>
    </BaseLayout>
  );
}
