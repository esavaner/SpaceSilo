import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { Text, theme } from '@repo/shared/native';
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
      title="Delete note"
      message="This permanently deletes the note for everyone who can access this group."
      confirmLabel="Delete"
      destructive
      loading={isPending}
      closeOnConfirm={false}
      onConfirm={() => removeNote({ id: note.id, serverId: note.serverId })}
    >
      <Text>{getNoteLabel(note, t('notes.details.untitled'))}</Text>
      <Text.S color={theme.colors.text.secondary}>This action cannot be undone.</Text.S>
    </ConfirmModal>
  );
};
