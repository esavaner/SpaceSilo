import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, Select, Text, theme } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useGroupActions } from '@/hooks/useGroupActions';
import type { GroupDetail } from '@/hooks/useGroupList';
import { GroupIdentity } from '../GroupIdentity';
import { Row } from '../layout';

type Props = { group: GroupDetail };

export const GroupTransferOwnershipModal = ({ group }: Props) => {
  const { t } = useTranslation();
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
    <FormModal
      title={t('groups.transfer')}
      confirmLabel={t('groups.transfer')}
      destructive
      loading={isPending}
      confirmDisabled={isPending || !selectedUserId}
      onConfirm={handleTransfer}
    >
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
          onValueChange={setSelectedUserId}
          noOptionsLabel={t('groups.noCandidates')}
        />
      )}
    </FormModal>
  );
};
