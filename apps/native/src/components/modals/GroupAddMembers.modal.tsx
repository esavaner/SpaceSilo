import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, ModalButtons, ModalTitle, useModal } from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import type { GroupDetail } from '@/hooks/useGroupList';
import { GroupIdentity } from '../GroupIdentity';
import { GroupInviteFields, inviteMembers, type Invitee } from '../GroupInviteFields';
import { Row } from '../layout';

export function GroupAddMembersModal({ group }: { group: GroupDetail }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { addMembers, isPending } = useGroupActions();
  const [selected, setSelected] = useState<Invitee[]>([]);

  if (group.personal) return null;

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('invites.add')}>
      <ModalTitle>{t('invites.add')}</ModalTitle>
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
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          onPress={() => addMembers({ id: group.id, serverId: group.serverId, members: inviteMembers(selected) })}
          disabled={!selected.length}
          loading={isPending}
        >
          {t('invites.send')}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
