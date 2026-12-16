import { ActionRow, WrappingRow } from '../layout';
import { GroupBadge } from '../GroupBadge';
import { MarkdownContent } from '@/components/MarkdownContent';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { type NoteListItem } from '@/hooks/useNoteList';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { setMarkdownTaskChecked } from '@repo/shared/common';
import {
  Badge,
  Button,
  Icon,
  LoadingState,
  Modal,
  ModalButtons,
  ModalError,
  ModalTitle,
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
  groups: GroupListItem[];
  group?: GroupListItem;
  serverLabel: string;
  canEdit?: boolean;
};

type TrashedNoteDetailsProps = Pick<NoteDetailsModalProps, 'groups' | 'group'> & {
  server: ServerConnectionWithClient;
  noteId: string;
};

export function TrashedNoteDetailsModal({ server, noteId, groups, group }: TrashedNoteDetailsProps) {
  const { t } = useTranslation();
  const { data, error } = useQuery({
    queryKey: ['trash', server.id, 'note', server.client.account?.id, noteId],
    queryFn: () => server.client.notes.findTrashed(noteId),
    gcTime: 0,
    retry: false,
  });
  if (!data) {
    return (
      <Modal closeLabel={t('close')} accessibilityLabel={t('nav.notes')}>
        {error ? <ModalError>{tApiErr(t, error)}</ModalError> : <LoadingState label={t('loading')} />}
      </Modal>
    );
  }
  return (
    <NoteDetailsModal
      note={{ ...data, serverId: server.id }}
      groups={groups}
      group={group}
      serverLabel={server.label}
    />
  );
}

const NoteContent = styled.ScrollView`
  max-height: 320px;
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.medium};
`;

const ColorSwatch = styled.View`
  width: 12px;
  height: 12px;
  border-radius: ${theme.radius.full};
`;

const formatDate = (value: Date | string, language: string) => new Date(value).toLocaleString(language);

const getTitle = (note: Pick<NoteListItem, 'title' | 'content'>, untitledLabel: string) => {
  const title = note.title?.trim();

  if (title) {
    return title;
  }

  const [firstLine] = note.content.split(/\r?\n/);
  const preview = firstLine?.trim() || untitledLabel;
  return preview.length > 64 ? `${preview.slice(0, 64).trimEnd()}...` : preview;
};

export const NoteDetailsModal = ({ note, groups, group, serverLabel, canEdit = false }: NoteDetailsModalProps) => {
  const { t, i18n } = useTranslation();
  const groupName = group?.name ?? t('groups.unknown');
  const { openModal } = useModal();
  const { updateNote, isPending } = useNoteActions();
  const [currentNote, setCurrentNote] = useState(note);
  const title = getTitle(currentNote, t('notes.untitled'));

  const handleTaskPress = ({ index, checked }: TaskListItemPressEvent) => {
    if (!canEdit || isPending) return;

    const content = setMarkdownTaskChecked(currentNote.content, index, checked);
    if (content === currentNote.content) return;

    const previous = currentNote;
    const optimistic = { ...currentNote, content };
    setCurrentNote(optimistic);
    updateNote(
      {
        id: currentNote.id,
        serverId: currentNote.serverId,
        updatedAt: currentNote.updatedAt,
        content,
        quiet: true,
      },
      {
        onSuccess: (updated) => setCurrentNote({ ...updated, serverId: currentNote.serverId }),
        onError: () => setCurrentNote(previous),
      }
    );
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <WrappingRow accessible accessibilityLabel={t('notes.sharedVia', { group: groupName, server: serverLabel })}>
        <GroupBadge group={group} label={groupName} />
        <Badge>{serverLabel}</Badge>
      </WrappingRow>
      <ActionRow>
        <Badge>{t('notes.updatedAt', { value: formatDate(currentNote.updatedAt, i18n.language) })}</Badge>
        <Badge>{t('notes.createdAt', { value: formatDate(currentNote.createdAt, i18n.language) })}</Badge>
        {currentNote.pinned ? <Badge>{t('notes.pinned')}</Badge> : null}
        {currentNote.color ? (
          <Badge accessibilityLabel={t('notes.colorLabel', { value: currentNote.color })}>
            <ColorSwatch aria-hidden style={{ backgroundColor: currentNote.color }} />
          </Badge>
        ) : null}
      </ActionRow>
      <NoteContent style={currentNote.color ? { borderColor: currentNote.color } : undefined}>
        <MarkdownContent
          markdown={currentNote.content}
          enableTaskListItemToggle={canEdit && !isPending}
          onTaskListItemPress={canEdit ? handleTaskPress : undefined}
        />
      </NoteContent>
      {canEdit ? (
        <ModalButtons style={{ justifyContent: 'flex-end' }}>
          <Button variant="tertiary" onPress={() => openModal(<NoteEditorModal note={currentNote} groups={groups} />)}>
            <Icon.Pencil size={18} />
            {t('edit')}
          </Button>
          <Button variant="destructive" onPress={() => openModal(<NoteDeleteModal note={currentNote} />)}>
            {t('trashActions.move')}
          </Button>
        </ModalButtons>
      ) : null}
    </Modal>
  );
};
