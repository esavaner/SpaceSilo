import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, Select } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { ShelfSummary } from '../ShelfIdentity';

export const ShelfTransferOwnershipModal = ({ shelf }: { shelf: ShelfDetail }) => {
  const { t } = useTranslation();
  const { transferOwnership, isPending } = useShelfActions();
  const [selectedUserId, setSelectedUserId] = useState('');

  if (shelf.personal) return null;
  const options = shelf.members
    .filter(({ userId }) => userId !== shelf.ownerId)
    .map(({ user, userId }) => ({ label: user.name ? `${user.name} (${user.email})` : user.email, value: userId }));

  return (
    <FormModal
      title={t('shelves.transfer')}
      message={t('shelves.transferHelp')}
      confirmLabel={t('shelves.transfer')}
      destructive
      disableClickOutside={false}
      loading={isPending}
      confirmDisabled={isPending || !selectedUserId}
      onConfirm={() => {
        if (selectedUserId) transferOwnership({ id: shelf.id, serverId: shelf.serverId, userId: selectedUserId });
      }}
    >
      <ShelfSummary shelf={shelf} />
      {options.length === 0 ? (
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
