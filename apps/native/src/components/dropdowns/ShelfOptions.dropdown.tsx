import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  Icon,
  LoadingState,
  Modal,
  ModalButtons,
  ErrorMessage,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { useServerClient } from '@/hooks/useServerQueries';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { ShelfAddMembersModal } from '../modals/ShelfAddMembers.modal';
import { ShelfFormModal } from '../modals/ShelfForm.modal';
import { ShelfExitModal } from '../modals/ShelfExit.modal';
import { ShelfTransferOwnershipModal } from '../modals/ShelfTransferOwnership.modal';
import type { ShelfDetail, ShelfListItem } from '@/hooks/useShelfList';

type Props = {
  shelf: ShelfDetail | ShelfListItem;
  onOpenChange?: (open: boolean) => void;
  onExit?: () => void;
};

function MemberAction({ shelf, transfer = false }: Pick<Props, 'shelf'> & { transfer?: boolean }) {
  const { t } = useTranslation();
  const getClient = useServerClient();
  const { id, serverId } = shelf;
  const { data, isError, refetch } = useQuery({
    queryKey: ['shelves', serverId, 'detail', id],
    enabled: !('members' in shelf),
    queryFn: async () => ({ ...(await getClient(serverId).shelves.findOne(id)), serverId }),
  });
  const detail = 'members' in shelf ? shelf : data;
  if (detail)
    return transfer ? <ShelfTransferOwnershipModal shelf={detail} /> : <ShelfAddMembersModal shelf={detail} />;
  return (
    <Modal title={t(transfer ? 'shelves.transfer' : 'invites.add')} closeLabel={t('close')}>
      {isError ? <ErrorMessage>{t('genericError')}</ErrorMessage> : <LoadingState label={t('shelves.loading')} />}
      {isError && (
        <ModalButtons>
          <Button onPress={() => void refetch()}>{t('retry')}</Button>
        </ModalButtons>
      )}
    </Modal>
  );
}

export const ShelfOptionsDropdown = ({ shelf, onOpenChange, onExit }: Props) => {
  const { openModal } = useModal();
  const { t } = useTranslation();
  const colors = useThemeColors();
  const items = [
    {
      label: t('shelves.edit'),
      icon: <Icon.PenLine size={18} aria-hidden />,
      onPress: () => openModal(<ShelfFormModal shelf={shelf} />),
    },
  ];

  if (!shelf.personal) {
    items.push({
      label: t('invites.add'),
      icon: <Icon.Plus size={18} aria-hidden />,
      onPress: () => openModal(<MemberAction shelf={shelf} />),
    });
  }
  const hasMembers =
    'members' in shelf ? shelf.members.some((member) => member.userId !== shelf.ownerId) : shelf.memberCount > 0;
  if (!shelf.personal && hasMembers) {
    items.push({
      label: t('shelves.transfer'),
      icon: <Icon.Users size={18} aria-hidden />,
      onPress: () => openModal(<MemberAction shelf={shelf} transfer />),
    });
  }

  return (
    <ItemActionsDropdown
      label={t('actionsFor', { name: shelf.name })}
      items={[
        ...items,
        {
          label: t('shelves.remove'),
          icon: <Icon.Trash size={18} color={colors.error.default} aria-hidden />,
          color: colors.error.default,
          onPress: () => openModal(<ShelfExitModal action="remove" shelf={shelf} onSuccess={onExit} />),
        },
      ]}
      onOpenChange={onOpenChange}
    />
  );
};
