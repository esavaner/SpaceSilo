import { useTranslation } from 'react-i18next';
import { Text, theme } from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { ConfirmModal } from './Confirm.modal';

type Props = {
  group: Pick<GroupListItem, 'id' | 'name' | 'serverId'>;
  onLeft?: () => void;
};

export const GroupLeaveModal = ({ group, onLeft }: Props) => {
  const { t } = useTranslation();
  const { leaveGroup, isLeavingGroup } = useGroupActions();

  return (
    <ConfirmModal
      title={t('groups.details.leaveGroup')}
      message={t('groups.leaveModal.description')}
      confirmLabel={t('groups.details.leaveGroup')}
      destructive
      loading={isLeavingGroup}
      closeOnConfirm={false}
      onConfirm={() => leaveGroup({ id: group.id, serverId: group.serverId }, { onSuccess: () => onLeft?.() })}
    >
      <Text>{group.name}</Text>
      <Text.S color={theme.colors.text.secondary}>#{group.id}</Text.S>
    </ConfirmModal>
  );
};
