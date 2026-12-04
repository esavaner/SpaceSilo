import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import {
  Button,
  Icon,
  ListRow,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { type AddGroupMemberRequest, type GroupResponse, type UserSearchResponse } from '@repo/shared/common';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useUserSearch } from '@/hooks/useUserSearch';

type AccessLevel = NonNullable<AddGroupMemberRequest['access']>;
type SearchUserResult = UserSearchResponse;
type ExistingGroupMember = NonNullable<GroupResponse['members']>[number] & { user?: SearchUserResult };
type GroupWithMembers = Omit<GroupResponse, 'members'> & {
  members?: ExistingGroupMember[];
  serverId?: GroupListItem['serverId'];
};
type SelectedUser = SearchUserResult & Required<Pick<AddGroupMemberRequest, 'userId'>> & { access: AccessLevel };

type Props = {
  group: GroupWithMembers;
};

const MemberName = styled(Text.M)`
  flex: 1;
`;

const MemberActions = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const AccessField = styled.View`
  width: 130px;
`;

export const GroupAddMembersModal = ({ group }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const { addMembers, isPending } = useGroupActions();
  const { query, results, isSearchLoading, searchError, searchUsers } = useUserSearch(group.serverId);
  const existingMembers = group.members ?? [];
  const [selectedMembers, setSelectedMembers] = useState<SelectedUser[]>([]);
  const accessOptions = [
    { label: t('groups.membersModal.levels.admin'), value: 'admin' },
    { label: t('groups.membersModal.levels.edit'), value: 'edit' },
    { label: t('groups.membersModal.levels.read'), value: 'read' },
  ] as const satisfies { label: string; value: AccessLevel }[];

  const handleSelect = (user: SearchUserResult) => {
    setSelectedMembers((current) =>
      current.some((member) => member.id === user.id)
        ? current
        : [...current, { ...user, userId: user.id, access: 'edit' }]
    );
  };

  const handleSubmit = () => {
    if (selectedMembers.length === 0) return;

    addMembers({
      id: group.id,
      serverId: group.serverId,
      members: selectedMembers.map((member) => ({ userId: member.userId, access: member.access })),
    });
  };

  const availableUsers = results.filter(
    (user) =>
      user.id !== group.ownerId &&
      !selectedMembers.some((member) => member.id === user.id) &&
      !existingMembers.some((member) => member.userId === user.id)
  );
  const options = availableUsers.map((user) => ({
    label: user.name ? `${user.name} (${user.email})` : user.email,
    value: user.id,
  }));

  if (group.personal) {
    return null;
  }

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('groups.membersModal.title')}>
      <ModalTitle>{t('groups.membersModal.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t('groups.membersModal.invitationDescription')}
      </Text.S>
      {selectedMembers.length > 0 && (
        <Text.S>{t('groups.membersModal.selectedCount', { count: selectedMembers.length })}</Text.S>
      )}
      {selectedMembers.map((member) => (
        <ListRow
          key={member.id}
          bordered={false}
          title={<MemberName>{member.name ?? member.email}</MemberName>}
          description={member.name ? member.email : undefined}
          trailing={
            <MemberActions>
              <AccessField>
                <Select
                  label={t('groups.membersModal.access')}
                  hideLabel
                  closeLabel={t('common.actions.close')}
                  value={member.access}
                  options={accessOptions}
                  disabled={isPending}
                  onOptionChange={(option) => {
                    const access = accessOptions.find((item) => item.value === option.value);
                    if (access) {
                      setSelectedMembers((current) =>
                        current.map((item) => (item.id === member.id ? { ...item, access: access.value } : item))
                      );
                    }
                  }}
                />
              </AccessField>
              <Button
                variant="tertiary"
                size="small"
                disabled={isPending}
                accessibilityLabel={t('groups.details.removeMember', { name: member.name ?? member.email })}
                onPress={() => setSelectedMembers((current) => current.filter((item) => item.id !== member.id))}
              >
                <Icon.X size={18} color={isPending ? colors.text.disabled : colors.text.brand} aria-hidden />
              </Button>
            </MemberActions>
          }
        />
      ))}
      <Select
        hideLabel
        label={t('groups.membersModal.search')}
        placeholder={t('groups.membersModal.searchPlaceholder')}
        searchable
        searchPlaceholder={t('groups.membersModal.searchPlaceholder')}
        noOptionsLabel={
          searchError
            ? t('common.messages.genericError')
            : isSearchLoading
              ? t('common.status.loading')
              : query.trim()
                ? t('groups.membersModal.noSearchResults')
                : t('groups.membersModal.searchPlaceholder')
        }
        closeLabel={t('common.actions.close')}
        value=""
        options={options}
        disabled={isPending}
        onSearchChange={searchUsers}
        onOptionChange={(option) => {
          const user = availableUsers.find((item) => item.id === option.value);
          if (user) handleSelect(user);
        }}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={handleSubmit} loading={isPending} disabled={selectedMembers.length === 0 || isPending}>
          {t('groups.membersModal.inviteButton')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
