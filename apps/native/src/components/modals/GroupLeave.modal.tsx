import { useTranslation } from 'react-i18next';
import { Button, Modal, ModalButtons, ModalTitle, Text, theme, useModal } from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';

type Props = {
  group: Pick<GroupListItem, 'id' | 'name' | 'serverId'>;
  onLeft?: () => void;
};

export const GroupLeaveModal = ({ group, onLeft }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { leaveGroup, isLeavingGroup } = useGroupActions();

  const handleLeave = () => {
    leaveGroup(
      { id: group.id, serverId: group.serverId },
      {
        onSuccess: () => onLeft?.(),
      }
    );
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('groups.details.leaveGroup')}>
      <ModalTitle>{t('groups.details.leaveGroup')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('groups.leaveModal.description')}</Text.S>
      <Text>{group.name}</Text>
      <Text.S color={theme.colors.text.secondary}>#{group.id}</Text.S>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isLeavingGroup}>
          {t('common.actions.cancel')}
        </Button>
        <Button variant="destructive" onPress={handleLeave} loading={isLeavingGroup}>
          {t('groups.details.leaveGroup')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
