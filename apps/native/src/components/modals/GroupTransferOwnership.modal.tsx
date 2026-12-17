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
import type { GroupDetail } from '@/hooks/useGroupList';
import { GroupIdentity } from '../GroupIdentity';
import { Row } from '../layout';

type Props = { group: GroupDetail };

export const GroupTransferOwnershipModal = ({ group }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { transferOwnership, isPending } = useGroupActions();
  const candidates = group.members.filter((member) => member.userId !== group.ownerId);
  const [selectedUserId, setSelectedUserId] = useState('');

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
    <Modal closeLabel={t('close')} accessibilityLabel={t('groups.transfer')}>
      <ModalTitle>{t('groups.transfer')}</ModalTitle>
      <Row>
        <GroupIdentity group={group} subtitle={`#${group.id}`} />
      </Row>
      <Text.S color={theme.colors.text.secondary}>{t('groups.transferHelp')}</Text.S>
      {candidates.length === 0 ? (
        <EmptyState description={t('groups.noCandidates')} />
      ) : (
        <Select
          label={t('groups.newOwner')}
          placeholder={t('groups.chooseOwner')}
          value={selectedUserId}
          options={options}
          closeLabel={t('close')}
          disabled={isPending}
          onOptionChange={(option) => setSelectedUserId(option.value)}
          noOptionsLabel={t('groups.noCandidates')}
        />
      )}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          variant="destructive"
          onPress={handleTransfer}
          loading={isPending}
          disabled={isPending || !selectedUserId}
        >
          {t('groups.transfer')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
