import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, Select } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { ShelfIdentity } from '../ShelfIdentity';
import { Row } from '../layout';

type Props = { shelf: ShelfDetail };

export const ShelfTransferOwnershipModal = ({ shelf }: Props) => {
  const { t } = useTranslation();
  const { transferOwnership, isPending } = useShelfActions();
  const candidates = shelf.members.filter((member) => member.userId !== shelf.ownerId);
  const [selectedUserId, setSelectedUserId] = useState('');

  if (shelf.personal) {
    return null;
  }

  const options = candidates.map((member) => ({
    label: member.user.name ? `${member.user.name} (${member.user.email})` : member.user.email,
    value: member.userId,
  }));

  const handleTransfer = () => {
    if (!selectedUserId) return;
    transferOwnership({
      id: shelf.id,
      serverId: shelf.serverId,
      userId: selectedUserId,
    });
  };

  return (
    <FormModal
      title={t('shelves.transfer')}
      message={t('shelves.transferHelp')}
      confirmLabel={t('shelves.transfer')}
      destructive
      disableClickOutside={false}
      loading={isPending}
      confirmDisabled={isPending || !selectedUserId}
      onConfirm={handleTransfer}
    >
      <Row>
        <ShelfIdentity shelf={shelf} subtitle={`#${shelf.id}`} />
      </Row>
      {candidates.length === 0 ? (
        <EmptyState description={t('shelves.noCandidates')} />
      ) : (
        <Select
          label={t('shelves.newOwner')}
          placeholder={t('shelves.chooseOwner')}
          value={selectedUserId}
          options={options}
          closeLabel={t('close')}
          disabled={isPending}
          onValueChange={setSelectedUserId}
          noOptionsLabel={t('shelves.noCandidates')}
        />
      )}
    </FormModal>
  );
};
