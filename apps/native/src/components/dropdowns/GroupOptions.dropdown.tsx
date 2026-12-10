import { useTranslation } from 'react-i18next';
import { Icon, useModal, useThemeColors } from '@repo/shared/native';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { GroupAddMembersModal } from '../modals/GroupAddMembers.modal';
import { GroupFormModal } from '../modals/GroupForm.modal';
import { GroupRemoveModal } from '../modals/GroupRemove.modal';
import { type GroupListItem } from '@/hooks/useGroupList';

type Props = {
  group: GroupListItem;
  canManage: boolean;
  onOpenChange: (open: boolean) => void;
};

export const GroupOptionsDropdown = ({ group, canManage, onOpenChange }: Props) => {
  const { openModal } = useModal();
  const { t } = useTranslation();
  const colors = useThemeColors();

  if (!canManage) return null;

  const items = [
    {
      label: t('groups.details.editGroup'),
      icon: <Icon.PenLine size={18} color={colors.text.default} aria-hidden />,
      onPress: () => openModal(<GroupFormModal group={group} />),
    },
    ...(!group.personal
      ? [
          {
            label: t('groups.membersModal.title'),
            icon: <Icon.Plus size={18} color={colors.text.default} aria-hidden />,
            onPress: () => openModal(<GroupAddMembersModal group={group} />),
          },
        ]
      : []),
    {
      label: t('groups.details.removeGroup'),
      icon: <Icon.Trash size={18} color={colors.error.default} aria-hidden />,
      color: colors.error.default,
      onPress: () => openModal(<GroupRemoveModal group={group} />),
    },
  ];

  return <ItemActionsDropdown items={items} onOpenChange={onOpenChange} />;
};
