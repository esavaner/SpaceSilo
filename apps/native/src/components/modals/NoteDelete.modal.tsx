import { notePreview } from '@/utils/common';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { Text } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { FormModal } from './Confirm.modal';

type NoteDeleteModalProps = {
  note: Pick<NoteListItem, 'id' | 'serverId' | 'title' | 'content'>;
};

export const NoteDeleteModal = ({ note }: NoteDeleteModalProps) => {
  const { t } = useTranslation();
  const { removeNote, isPending } = useNoteActions();

  return (
    <FormModal
      title={t('notes.trash')}
      message={t('trashActions.moveHelp')}
      confirmLabel={t('trashActions.move')}
      destructive
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => removeNote({ id: note.id, serverId: note.serverId })}
    >
      <Text>{note.title?.trim() || notePreview(note.content, 48) || t('notes.untitled')}</Text>
    </FormModal>
  );
};
