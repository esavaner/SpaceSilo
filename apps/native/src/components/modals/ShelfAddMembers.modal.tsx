import { InputInfo } from '@repo/shared/native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { ShelfSummary } from '../ShelfIdentity';
import { ShelfInviteFields, inviteMembers, type Invitee } from '../ShelfInviteFields';

export function ShelfAddMembersModal({ shelf }: { shelf: ShelfDetail }) {
  const { t } = useTranslation();
  const { addMembers, isPending } = useShelfActions();
  const [submitted, setSubmitted] = useState(false);
  const [selected, setSelected] = useState<Invitee[]>([]);

  if (shelf.personal) return null;

  return (
    <FormModal
      size="wide"
      title={t('invites.add')}
      confirmLabel={t('invites.send')}
      loading={isPending}
      onConfirm={() => {
        setSubmitted(true);
        if (!selected.length) return;
        addMembers({ id: shelf.id, serverId: shelf.serverId, members: inviteMembers(selected) });
      }}
    >
      <ShelfSummary shelf={shelf} />
      <ShelfInviteFields
        serverId={shelf.serverId}
        excluded={[shelf.ownerId, ...shelf.members.map((member) => member.userId)]}
        selected={selected}
        onChange={setSelected}
        disabled={isPending}
      />
      {submitted && !selected.length && <InputInfo error>{t('invites.required')}</InputInfo>}
    </FormModal>
  );
}
