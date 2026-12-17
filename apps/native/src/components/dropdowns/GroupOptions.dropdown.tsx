import { useTranslation } from 'react-i18next';
import { Icon, useModal, useThemeColors } from '@repo/shared/native';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { GroupAddMembersModal } from '../modals/GroupAddMembers.modal';
import { GroupFormModal } from '../modals/GroupForm.modal';
import { GroupExitModal } from '../modals/GroupExit.modal';
import { GroupTransferOwnershipModal } from '../modals/GroupTransferOwnership.modal';
import type { GroupDetail } from '@/hooks/useGroupList';

type Props = {
  group: GroupDetail;
  onOpenChange?: (open: boolean) => void;
  onExit?: () => void;
};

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
      onPress: () => openModal(<GroupAddMembersModal group={group} />),
    });
  }
  if (!group.personal && group.members.some((member) => member.userId !== group.ownerId)) {
    items.push({
      label: t('groups.transfer'),
      icon: <Icon.Users size={18} aria-hidden />,
      onPress: () => openModal(<GroupTransferOwnershipModal group={group} />),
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
