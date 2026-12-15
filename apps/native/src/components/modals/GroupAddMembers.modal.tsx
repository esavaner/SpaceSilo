import { Row } from '../layout';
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
import { type AddGroupMemberRequest, type UserSearchResponse } from '@repo/shared/common';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useUserSearch } from '@/hooks/useUserSearch';

type AccessLevel = NonNullable<AddGroupMemberRequest['access']>;
type SelectedUser = UserSearchResponse & { access: AccessLevel };

type Props = {
  group: Pick<GroupListItem, 'id' | 'serverId' | 'ownerId' | 'members' | 'personal'>;
};

const MemberName = styled(Text.M)`
  flex: 1;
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
    { label: t('admin'), value: 'admin' },
    { label: t('edit'), value: 'edit' },
    { label: t('read'), value: 'read' },
  ] as const satisfies { label: string; value: AccessLevel }[];

  const handleSelect = (user: UserSearchResponse) => {
    setSelectedMembers((current) =>
      current.some((member) => member.id === user.id) ? current : [...current, { ...user, access: 'edit' }]
    );
  };

  const handleSubmit = () => {
    if (selectedMembers.length === 0) return;

    addMembers({
      id: group.id,
      serverId: group.serverId,
      members: selectedMembers.map((member) => ({ userId: member.id, access: member.access })),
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
    <Modal closeLabel={t('close')} accessibilityLabel={t('invites.add')}>
      <ModalTitle>{t('invites.add')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('invites.help')}</Text.S>
      {selectedMembers.length > 0 && <Text.S>{t('invites.count', { count: selectedMembers.length })}</Text.S>}
      {selectedMembers.map((member) => (
        <ListRow
          key={member.id}
          bordered={false}
          title={<MemberName>{member.name ?? member.email}</MemberName>}
          description={member.name ? member.email : undefined}
          trailing={
            <Row>
              <AccessField>
                <Select
                  label={t('invites.level')}
                  hideLabel
                  closeLabel={t('close')}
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
                isIcon
                variant="tertiary"
                size="small"
                disabled={isPending}
                accessibilityLabel={t('groups.removeMember', { name: member.name ?? member.email })}
                onPress={() => setSelectedMembers((current) => current.filter((item) => item.id !== member.id))}
              >
                <Icon.X size={18} color={isPending ? colors.text.disabled : colors.primary.default} aria-hidden />
              </Button>
            </Row>
          }
        />
      ))}
      <Select
        hideLabel
        label={t('invites.search')}
        placeholder={t('invites.searchHint')}
        searchable
        searchPlaceholder={t('invites.searchHint')}
        noOptionsLabel={
          searchError
            ? t('genericError')
            : isSearchLoading
              ? t('loading')
              : query.trim()
                ? t('invites.empty')
                : t('invites.searchHint')
        }
        closeLabel={t('close')}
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
          {t('cancel')}
        </Button>
        <Button onPress={handleSubmit} loading={isPending} disabled={selectedMembers.length === 0 || isPending}>
          {t('invites.send')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
