import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { Text, theme } from '@repo/shared/native';
import { ConfirmModal } from './Confirm.modal';

type Props = {
  action: 'leave' | 'remove';
  group: Pick<GroupListItem, 'id' | 'name' | 'serverId'>;
  onSuccess?: () => void;
};

export const GroupExitModal = ({ group, action, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { leaveGroup, removeGroup, isLeavingGroup, isPending } = useGroupActions();
  const leaving = action === 'leave';
  const confirm = leaving ? leaveGroup : removeGroup;
  const title = t(leaving ? 'groups.details.leaveGroup' : 'groups.details.removeGroup');

  return (
    <ConfirmModal
      title={title}
      message={t(leaving ? 'groups.leaveModal.description' : 'groups.removeModal.description')}
      confirmLabel={leaving ? title : t('remove')}
      destructive
      loading={leaving ? isLeavingGroup : isPending}
      closeOnConfirm={false}
      onConfirm={() => confirm({ id: group.id, serverId: group.serverId }, { onSuccess })}
    >
      <Text>{group.name}</Text>
      <Text.S color={theme.colors.text.secondary}>#{group.id}</Text.S>
    </ConfirmModal>
  );
};
