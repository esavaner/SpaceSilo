import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { Text } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { ConfirmModal } from './Confirm.modal';

type NoteDeleteModalProps = {
  note: Pick<NoteListItem, 'id' | 'serverId' | 'title' | 'content'>;
};

const getNoteLabel = (note: Pick<NoteListItem, 'title' | 'content'>, untitledLabel: string) => {
  const title = note.title?.trim();
  if (title) return title;
  const preview = note.content.replace(/\s+/g, ' ').trim();
  return preview.length > 48 ? `${preview.slice(0, 48).trimEnd()}...` : preview || untitledLabel;
};

export const NoteDeleteModal = ({ note }: NoteDeleteModalProps) => {
  const { t } = useTranslation();
  const { removeNote, isPending } = useNoteActions();

  return (
    <ConfirmModal
      title={t('notes.trash')}
      message={t('trashActions.moveHelp')}
      confirmLabel={t('trashActions.move')}
      destructive
      loading={isPending}
      closeOnConfirm={false}
      onConfirm={() => removeNote({ id: note.id, serverId: note.serverId })}
    >
      <Text>{getNoteLabel(note, t('notes.untitled'))}</Text>
    </ConfirmModal>
  );
};
