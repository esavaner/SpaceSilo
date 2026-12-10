import { MarkdownContent } from '@/components/MarkdownContent';
import { type GroupListItem } from '@/hooks/useGroupList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { type NoteListItem } from '@/hooks/useNoteList';
import { setMarkdownTaskChecked } from '@repo/shared/common';
import {
  Button,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { type TaskListItemPressEvent } from 'react-native-enriched-markdown';
import { useState } from 'react';
import styled from 'styled-components/native';
import { useTranslation } from 'react-i18next';
import { NoteDeleteModal } from './NoteDelete.modal';
import { NoteEditorModal } from './NoteEditor.modal';

type NoteDetailsModalProps = {
  note: NoteListItem;
  groups: GroupListItem[];
  groupName: string;
  serverLabel: string;
  canEdit?: boolean;
  canDelete?: boolean;
};

const Metadata = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

const MetadataItem = styled.View`
  padding: ${theme.spacing[100]} ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.medium};
`;

const MetadataText = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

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

export const NoteDetailsModal = ({
  note,
  groups,
  groupName,
  serverLabel,
  canEdit = false,
  canDelete = false,
}: NoteDetailsModalProps) => {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const { updateNote, isPending } = useNoteActions();
  const [currentNote, setCurrentNote] = useState(note);
  const title = getTitle(currentNote, t('notes.details.untitled'));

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
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Text.S color={colors.text.secondary}>
        {t('notes.details.sharedVia', { group: groupName, server: serverLabel })}
      </Text.S>
      <Metadata>
        <MetadataItem>
          <MetadataText>
            {t('notes.details.updated', { value: formatDate(currentNote.updatedAt, i18n.language) })}
          </MetadataText>
        </MetadataItem>
        <MetadataItem>
          <MetadataText>
            {t('notes.details.created', { value: formatDate(currentNote.createdAt, i18n.language) })}
          </MetadataText>
        </MetadataItem>
        {currentNote.pinned ? (
          <MetadataItem>
            <MetadataText>{t('notes.badges.pinned')}</MetadataText>
          </MetadataItem>
        ) : null}
        {currentNote.color ? (
          <MetadataItem accessibilityLabel={t('notes.details.color', { value: currentNote.color })}>
            <ColorSwatch aria-hidden style={{ backgroundColor: currentNote.color }} />
          </MetadataItem>
        ) : null}
      </Metadata>
      <NoteContent style={currentNote.color ? { borderColor: currentNote.color } : undefined}>
        <MarkdownContent
          markdown={currentNote.content}
          enableTaskListItemToggle={canEdit && !isPending}
          onTaskListItemPress={canEdit ? handleTaskPress : undefined}
        />
      </NoteContent>
      {canEdit || canDelete ? (
        <ModalButtons style={{ justifyContent: 'flex-end' }}>
          {canEdit ? (
            <Button
              variant="tertiary"
              onPress={() => openModal(<NoteEditorModal note={currentNote} groups={groups} />)}
            >
              <Icon.Pencil size={18} color={colors.primary.default} />
              {t('common.actions.edit')}
            </Button>
          ) : null}
          {canDelete ? (
            <Button variant="destructive" onPress={() => openModal(<NoteDeleteModal note={currentNote} />)}>
              <Icon.Trash size={18} color={colors.text.inverted} />
              {t('common.actions.remove')}
            </Button>
          ) : null}
        </ModalButtons>
      ) : null}
    </Modal>
  );
};
