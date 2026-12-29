import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, InputInfo, Select } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { ShelfSummary } from '../ShelfIdentity';

export const ShelfTransferOwnershipModal = ({ shelf }: { shelf: ShelfDetail }) => {
  const { t } = useTranslation();
  const { transferOwnership, isPending } = useShelfActions();
  const [submitted, setSubmitted] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');

  if (shelf.personal) return null;
  const options = shelf.members
    .filter(({ userId }) => userId !== shelf.ownerId)
    .map(({ user, userId }) => ({ label: user.name ? `${user.name} (${user.email})` : user.email, value: userId }));

  const valid = options.some(({ value }) => value === selectedUserId);
  return (
    <FormModal
      title={t('shelves.transfer')}
      message={t('shelves.transferHelp')}
      confirmLabel={t('shelves.transfer')}
      destructive
      loading={isPending}
      onConfirm={() => {
        setSubmitted(true);
        if (valid) transferOwnership({ id: shelf.id, serverId: shelf.serverId, userId: selectedUserId });
      }}
    >
      <ShelfSummary shelf={shelf} />
      {options.length === 0 ? (
        submitted ? (
          <InputInfo error>{t('shelves.noCandidates')}</InputInfo>
        ) : (
          <EmptyState description={t('shelves.noCandidates')} />
        )
      ) : (
        <Select
          required
          label={t('shelves.newOwner')}
          placeholder={t('shelves.chooseOwner')}
          error={submitted && !valid ? t('shelves.chooseOwner') : undefined}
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
