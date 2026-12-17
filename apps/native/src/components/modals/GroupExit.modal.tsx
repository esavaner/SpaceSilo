import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupDetail } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { GroupIdentity } from '../GroupIdentity';
import { Row } from '../layout';
import { ConfirmModal } from './Confirm.modal';

type Props = {
  action: 'leave' | 'remove';
  group: GroupDetail;
  onSuccess?: () => void;
};

export const GroupExitModal = ({ group, action, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { leaveGroup, removeGroup, isPending } = useGroupActions();
  const leaving = action === 'leave';
  const confirm = leaving ? leaveGroup : removeGroup;
  const title = t(leaving ? 'groups.leave' : 'groups.remove');

  return (
    <ConfirmModal
      title={title}
      message={t(leaving ? 'groups.leaveHelp' : 'groups.removeHelp')}
      confirmLabel={leaving ? title : t('remove')}
      destructive
      loading={isPending}
      closeOnConfirm={false}
      onConfirm={() => confirm({ id: group.id, serverId: group.serverId }, { onSuccess })}
    >
      <Row>
        <GroupIdentity group={group} subtitle={`#${group.id}`} />
      </Row>
    </ConfirmModal>
  );
};
