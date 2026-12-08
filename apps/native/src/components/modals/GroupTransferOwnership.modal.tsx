import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  EmptyState,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type UserResponse } from '@repo/shared/common';

type TransferMember = {
  userId: string;
  user: Pick<UserResponse, 'id' | 'email' | 'name' | 'color'>;
};

type Props = {
  group: {
    id: string;
    name: string;
    ownerId: string;
    serverId: string;
    personal?: boolean | null;
    members: TransferMember[];
  };
};

export const GroupTransferOwnershipModal = ({ group }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { transferOwnership, isTransferringOwnership } = useGroupActions();
  const candidates = group.members.filter((member) => member.userId !== group.ownerId);
  const [selectedUserId, setSelectedUserId] = useState(candidates[0]?.userId ?? '');

  if (group.personal) {
    return null;
  }

  const options = candidates.map((member) => ({
    label: member.user.name ? `${member.user.name} (${member.user.email})` : member.user.email,
    value: member.userId,
  }));

  const handleTransfer = () => {
    if (!selectedUserId) return;
    transferOwnership({
      id: group.id,
      serverId: group.serverId,
      userId: selectedUserId,
    });
  };

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('groups.transferModal.title')}
    >
      <ModalTitle>{t('groups.transferModal.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>
        {t('groups.transferModal.description', { name: group.name })}
      </Text.S>
      {candidates.length === 0 ? (
        <EmptyState
          description={t('groups.transferModal.noMembers')}
        />
      ) : (
        <Select
          label={t('groups.transferModal.member')}
          value={selectedUserId}
          options={options}
          closeLabel={t('common.actions.close')}
          disabled={isTransferringOwnership}
          onOptionChange={(option) => setSelectedUserId(option.value)}
          noOptionsLabel={t('groups.transferModal.noMembers')}
        />
      )}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isTransferringOwnership}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={handleTransfer}
          loading={isTransferringOwnership}
          disabled={isTransferringOwnership || !selectedUserId}
        >
          {t('groups.transferModal.confirm')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
