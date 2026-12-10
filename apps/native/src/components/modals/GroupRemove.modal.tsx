import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { Text, theme } from '@repo/shared/native';
import { ConfirmModal } from './Confirm.modal';

type GroupRemoveModalProps = {
  group: Pick<GroupListItem, 'id' | 'name' | 'serverId'>;
  onRemoved?: () => void;
};

export const GroupRemoveModal = ({ group, onRemoved }: GroupRemoveModalProps) => {
  const { t } = useTranslation();
  const { removeGroup, isPending } = useGroupActions();

  return (
    <ConfirmModal
      title={t('groups.details.removeGroup')}
      message={t('groups.removeModal.description')}
      confirmLabel={t('common.actions.remove')}
      destructive
      loading={isPending}
      closeOnConfirm={false}
      onConfirm={() => removeGroup({ id: group.id, serverId: group.serverId }, { onSuccess: () => onRemoved?.() })}
    >
      <Text>{group.name}</Text>
      <Text.S color={theme.colors.text.secondary}>#{group.id}</Text.S>
    </ConfirmModal>
  );
};
