import { noteTitle } from '@/utils/common';
import { CompactStack, SecondaryText, WrappingRow } from '../layout';
import { ShelfBadge } from '../ShelfBadge';
import { MarkdownContent } from '@/components/MarkdownContent';
import { type ShelfListItem } from '@/hooks/useShelfList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { type NoteListItem } from '@/hooks/useNoteList';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { setMarkdownTaskChecked } from '@/utils/markdown';
import {
  Badge,
  Button,
  Icon,
  LoadingState,
  Modal,
  ModalButtons,
  ModalError,
  theme,
  useModal,
} from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { type TaskListItemPressEvent } from 'react-native-enriched-markdown';
import { useState } from 'react';
import styled from 'styled-components/native';
import { useTranslation } from 'react-i18next';
import { NoteDeleteModal } from './NoteDelete.modal';
import { NoteEditorModal } from './NoteEditor.modal';

type NoteDetailsModalProps = {
  note: NoteListItem;
  shelves: ShelfListItem[];
  shelf?: ShelfListItem;
  serverLabel: string;
  canEdit?: boolean;
};

type TrashedNoteDetailsProps = Pick<NoteDetailsModalProps, 'shelves' | 'shelf'> & {
  server: ServerConnectionWithClient;
  noteId: string;
};

export function TrashedNoteDetailsModal({ server, noteId, shelves, shelf }: TrashedNoteDetailsProps) {
  const { t } = useTranslation();
  const { data, error } = useQuery({
    queryKey: ['trash', server.id, 'notes', server.client.account?.id, noteId],
    queryFn: () => server.client.notes.findTrashed(noteId),
    gcTime: 0,
    retry: false,
  });
  if (!data) {
    return (
      <Modal closeLabel={t('close')} title={t('nav.notes')} size="wide">
        {error ? <ModalError>{tApiErr(t, error)}</ModalError> : <LoadingState label={t('loading')} />}
      </Modal>
    );
  }
  return (
    <NoteDetailsModal
      note={{ ...data, serverId: server.id }}
      shelves={shelves}
      shelf={shelf}
      serverLabel={server.label}
    />
  );
}

const ColorSwatch = styled.View`
  width: 12px;
  height: 12px;
  border-radius: ${theme.radius.full};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
`;

const formatDate = (value: Date | string, language: string) => new Date(value).toLocaleString(language);

export const NoteDetailsModal = ({ note, shelves, shelf, serverLabel, canEdit = false }: NoteDetailsModalProps) => {
  const { t, i18n } = useTranslation();
  const shelfName = shelf?.name ?? t('shelves.unknown');
  const { openModal } = useModal();
  const { mutate, isPending } = useNoteActions();
  const [currentNote, setCurrentNote] = useState(note);
  const title = noteTitle(currentNote, t('notes.untitled'), 64);

  const handleTaskPress = ({ index, checked }: TaskListItemPressEvent) => {
    if (!canEdit || isPending) return;

    const content = setMarkdownTaskChecked(currentNote.content, index, checked);
    if (content === currentNote.content) return;

    const previous = currentNote;
    const optimistic = { ...currentNote, content };
    setCurrentNote(optimistic);
    mutate(
      {
        action: 'update',
        id: currentNote.id,
        serverId: currentNote.serverId,
        data: { updatedAt: currentNote.updatedAt, content },
        quiet: true,
      },
      {
        onSuccess: (updated) => setCurrentNote({ ...updated, serverId: currentNote.serverId }),
        onError: () => setCurrentNote(previous),
      }
    );
  };

  return (
    <Modal closeLabel={t('close')} title={title} size="wide">
      <WrappingRow>
        <WrappingRow
          accessible
          accessibilityLabel={t('notes.sharedVia', { shelf: shelfName, server: serverLabel })}
          style={{ maxWidth: '100%' }}
        >
          <ShelfBadge shelf={shelf} label={shelfName} wrap />
          <SecondaryText style={{ flexShrink: 1 }}>{serverLabel}</SecondaryText>
        </WrappingRow>
        {currentNote.pinned ? <Badge>{t('notes.pinned')}</Badge> : null}
        {currentNote.color ? (
          <ColorSwatch
            accessible
            accessibilityLabel={t('notes.colorLabel', { value: currentNote.color })}
            style={{ backgroundColor: currentNote.color }}
          />
        ) : null}
      </WrappingRow>
      <MarkdownContent
        markdown={currentNote.content}
        enableTaskListItemToggle={canEdit && !isPending}
        onTaskListItemPress={canEdit ? handleTaskPress : undefined}
      />
      <CompactStack>
        <SecondaryText>
          {t('notes.updatedAt', { value: formatDate(currentNote.updatedAt, i18n.language) })}
        </SecondaryText>
        <SecondaryText>
          {t('notes.createdAt', { value: formatDate(currentNote.createdAt, i18n.language) })}
        </SecondaryText>
      </CompactStack>
      {canEdit ? (
        <ModalButtons>
          <Button variant="secondary" onPress={() => openModal(<NoteDeleteModal note={currentNote} />)}>
            <Icon.Trash size={18} aria-hidden />
            {t('trash.move')}
          </Button>
          <Button onPress={() => openModal(<NoteEditorModal note={currentNote} shelves={shelves} />)}>
            <Icon.Pencil size={18} aria-hidden />
            {t('edit')}
          </Button>
        </ModalButtons>
      ) : null}
    </Modal>
  );
};
