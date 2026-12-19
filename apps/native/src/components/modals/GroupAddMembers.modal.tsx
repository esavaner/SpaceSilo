import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormModal } from './Confirm.modal';
import { useGroupActions } from '@/hooks/useGroupActions';
import type { GroupDetail } from '@/hooks/useGroupList';
import { GroupIdentity } from '../GroupIdentity';
import { GroupInviteFields, inviteMembers, type Invitee } from '../GroupInviteFields';
import { Row } from '../layout';

export function GroupAddMembersModal({ group }: { group: GroupDetail }) {
  const { t } = useTranslation();
  const { addMembers, isPending } = useGroupActions();
  const [selected, setSelected] = useState<Invitee[]>([]);

  if (group.personal) return null;

  return (
    <FormModal
      title={t('invites.add')}
      confirmLabel={t('invites.send')}
      loading={isPending}
      confirmDisabled={!selected.length}
      onConfirm={() => addMembers({ id: group.id, serverId: group.serverId, members: inviteMembers(selected) })}
    >
      <Row>
        <GroupIdentity group={group} subtitle={`#${group.id}`} />
      </Row>
      <GroupInviteFields
        serverId={group.serverId}
        excluded={[group.ownerId, ...group.members.map((member) => member.userId)]}
        selected={selected}
        onChange={setSelected}
        disabled={isPending}
      />
    </FormModal>
  );
}
