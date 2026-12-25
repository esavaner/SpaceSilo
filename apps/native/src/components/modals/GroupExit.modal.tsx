import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupDetail } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { GroupIdentity } from '../GroupIdentity';
import { Row } from '../layout';
import { FormModal } from './Confirm.modal';

type Props = {
  action: 'leave' | 'remove';
  group: Pick<GroupDetail, 'id' | 'serverId' | 'name' | 'color' | 'personal'>;
  onSuccess?: () => void;
};

export const GroupExitModal = ({ group, action, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { leaveGroup, removeGroup, isPending } = useGroupActions();
  const leaving = action === 'leave';
  const confirm = leaving ? leaveGroup : removeGroup;
  const title = leaving ? t('groups.leave', { name: group.name }) : t('groups.remove');

  return (
    <FormModal
      title={title}
      message={t(leaving ? 'groups.leaveHelp' : 'groups.removeHelp')}
      confirmLabel={leaving ? title : t('remove')}
      destructive
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => confirm({ id: group.id, serverId: group.serverId }, { onSuccess })}
    >
      <Row>
        <GroupIdentity group={group} subtitle={`#${group.id}`} />
      </Row>
    </FormModal>
  );
};
