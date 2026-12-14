import type { GroupListItem } from '@/hooks/useGroupList';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields } from '../GroupDestinationFields';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { toast } from '@repo/shared/native/toast';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ColorPicker,
  EmptyState,
  Input,
  Modal,
  ModalButtons,
  ModalTitle,
  Switch,
  Text,
  Textarea,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import styled from 'styled-components/native';

const Field = styled.View`
  gap: ${theme.spacing[200]};
`;

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const NoGroups = styled.View`
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} dashed ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
`;

const NoteTextarea = styled(Textarea)`
  min-height: 180px;
  padding-top: ${theme.spacing[300]};
`;

const ColorRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: ${theme.spacing[200]};
`;

type NoteEditorModalProps = {
  groups: GroupListItem[];
  note?: NoteListItem;
};

export const NoteEditorModal = ({ groups, note }: NoteEditorModalProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const isEditing = Boolean(note);
  const destination = useGroupDestination({ current: note, groups });
  const { targetGroup: selectedGroup, isGroupsLoading } = destination;
  const [title, setTitle] = useState(note?.title ?? '');
  const [content, setContent] = useState(note?.content ?? '');
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [color, setColor] = useState(note?.color ?? '');
  const { createNote, updateNote, isPending } = useNoteActions();
  const { closeModal } = useModal();

  const handleSubmit = () => {
    const trimmedContent = content.trim();

    if (!selectedGroup) {
      toast.error(t('errors.notesGroupRequired'));
      return;
    }

    if (!trimmedContent) {
      toast.error(t('api.notesContentRequired'));
      return;
    }

    const data = {
      serverId: selectedGroup.serverId,
      groupId: selectedGroup.id,
      title,
      content: trimmedContent,
      pinned,
      color: color || null,
    };
    if (note) updateNote({ ...data, id: note.id, updatedAt: note.updatedAt });
    else createNote(data);
  };

  return (
    <Modal
      closeLabel={t('close')}
      accessibilityLabel={isEditing ? t('notes.editor.titleEdit') : t('notes.editor.titleCreate')}
    >
      <ModalTitle>{isEditing ? t('notes.editor.titleEdit') : t('notes.editor.titleCreate')}</ModalTitle>
      <Description>{isEditing ? t('notes.editor.descriptionEdit') : t('notes.editor.descriptionCreate')}</Description>

      <Field>
        <Input
          label={t('common.labels.title')}
          value={title}
          onChangeText={setTitle}
          placeholder={t('notes.editor.optionalTitle')}
          autoFocus={!isEditing}
        />
      </Field>

      <Field>
        <GroupDestinationFields destination={destination} groupPlaceholder={t('selectGroup')} />
        {!selectedGroup && (
          <NoGroups>
            {!isEditing && isGroupsLoading ? (
              <Description>{t('common.status.loading')}</Description>
            ) : (
              <EmptyState description={t('notes.editor.noAccessibleGroups')} />
            )}
          </NoGroups>
        )}
      </Field>

      <Field>
        <Switch checked={pinned} onValueChange={setPinned} label={t('notes.editor.pinned')} />
      </Field>

      <ColorRow>
        <ColorPicker
          label={t('notes.editor.color')}
          closeLabel={t('close')}
          value={color || colors.surface.brandPrimary}
          onValueChange={setColor}
        />
        <Button variant="tertiary" onPress={() => setColor('')} disabled={!color} style={{ alignSelf: 'flex-end' }}>
          {t('notes.editor.clearColor')}
        </Button>
      </ColorRow>

      <Field>
        <NoteTextarea
          label={t('common.labels.content')}
          value={content}
          onChangeText={setContent}
          placeholder={t('notes.editor.writeHere')}
          numberOfLines={10}
        />
      </Field>

      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={handleSubmit} loading={isPending}>
          {isEditing ? t('save') : t('create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
