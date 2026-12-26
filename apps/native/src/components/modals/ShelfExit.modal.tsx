import { useShelfActions } from '@/hooks/useShelfActions';
import { type ShelfDetail } from '@/hooks/useShelfList';
import { useTranslation } from 'react-i18next';
import { ShelfIdentity } from '../ShelfIdentity';
import { Row } from '../layout';
import { FormModal } from './Confirm.modal';

type Props = {
  action: 'leave' | 'remove';
  shelf: Pick<ShelfDetail, 'id' | 'serverId' | 'name' | 'color' | 'personal'>;
  onSuccess?: () => void;
};

export const ShelfExitModal = ({ shelf, action, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { leaveShelf, removeShelf, isPending } = useShelfActions();
  const leaving = action === 'leave';
  const confirm = leaving ? leaveShelf : removeShelf;
  const title = leaving ? t('shelves.leave', { name: shelf.name }) : t('shelves.remove');

  return (
    <FormModal
      title={title}
      message={t(leaving ? 'shelves.leaveHelp' : 'shelves.removeHelp')}
      confirmLabel={leaving ? title : t('remove')}
      destructive
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => confirm({ id: shelf.id, serverId: shelf.serverId }, { onSuccess })}
    >
      <Row>
        <ShelfIdentity shelf={shelf} subtitle={`#${shelf.id}`} />
      </Row>
    </FormModal>
  );
};
