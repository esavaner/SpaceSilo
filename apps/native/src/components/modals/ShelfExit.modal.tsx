import { useShelfActions } from '@/hooks/useShelfActions';
import { type ShelfDetail } from '@/hooks/useShelfList';
import { useTranslation } from 'react-i18next';
import { ShelfSummary } from '../ShelfIdentity';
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
      onConfirm={() => confirm(shelf, { onSuccess })}
    >
      <ShelfSummary shelf={shelf} />
    </FormModal>
  );
};
