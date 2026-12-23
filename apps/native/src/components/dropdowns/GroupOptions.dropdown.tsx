import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, Icon, LoadingState, Modal, Text, useModal, useThemeColors } from '@repo/shared/native';
import { useServerClient } from '@/hooks/useServerQueries';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { GroupAddMembersModal } from '../modals/GroupAddMembers.modal';
import { GroupFormModal } from '../modals/GroupForm.modal';
import { GroupExitModal } from '../modals/GroupExit.modal';
import { GroupTransferOwnershipModal } from '../modals/GroupTransferOwnership.modal';
import type { GroupDetail, GroupListItem } from '@/hooks/useGroupList';

type Props = {
  group: GroupDetail | GroupListItem;
  onOpenChange?: (open: boolean) => void;
  onExit?: () => void;
};

function MemberAction({ group, transfer = false }: Pick<Props, 'group'> & { transfer?: boolean }) {
  const { t } = useTranslation();
  const getClient = useServerClient();
  const { id, serverId } = group;
  const { data, isError, refetch } = useQuery({
    queryKey: ['groups', serverId, 'detail', id],
    enabled: !('members' in group),
    queryFn: async () => ({ ...(await getClient(serverId).groups.findOne(id)), serverId }),
  });
  const detail = 'members' in group ? group : data;
  if (detail)
    return transfer ? <GroupTransferOwnershipModal group={detail} /> : <GroupAddMembersModal group={detail} />;
  return (
    <Modal title={t(transfer ? 'groups.transfer' : 'invites.add')} closeLabel={t('close')}>
      {isError ? (
        <>
          <Text role="alert">{t('genericError')}</Text>
          <Button onPress={() => void refetch()}>{t('retry')}</Button>
        </>
      ) : (
        <LoadingState label={t('groups.loading')} />
      )}
    </Modal>
  );
}

export const GroupOptionsDropdown = ({ group, onOpenChange, onExit }: Props) => {
  const { openModal } = useModal();
  const { t } = useTranslation();
  const colors = useThemeColors();
  const items = [
    {
      label: t('groups.edit'),
      icon: <Icon.PenLine size={18} aria-hidden />,
      onPress: () => openModal(<GroupFormModal group={group} />),
    },
  ];

  if (!group.personal) {
    items.push({
      label: t('invites.add'),
      icon: <Icon.Plus size={18} aria-hidden />,
      onPress: () => openModal(<MemberAction group={group} />),
    });
  }
  const hasMembers =
    'members' in group ? group.members.some((member) => member.userId !== group.ownerId) : group.memberCount > 0;
  if (!group.personal && hasMembers) {
    items.push({
      label: t('groups.transfer'),
      icon: <Icon.Users size={18} aria-hidden />,
      onPress: () => openModal(<MemberAction group={group} transfer />),
    });
  }

  return (
    <ItemActionsDropdown
      label={t('groups.actions', { name: group.name })}
      items={[
        ...items,
        {
          label: t('groups.remove'),
          icon: <Icon.Trash size={18} color={colors.error.default} aria-hidden />,
          color: colors.error.default,
          onPress: () => openModal(<GroupExitModal action="remove" group={group} onSuccess={onExit} />),
        },
      ]}
      onOpenChange={onOpenChange}
    />
  );
};
