import { CompactStack, SecondaryText } from '../layout';
import type { GroupListItem } from '@/hooks/useGroupList';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields } from '../GroupDestinationFields';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { formInputActions } from '../FormInput';
import { useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ColorPicker,
  EmptyState,
  Input,
  InputInfo,
  Modal,
  ModalButtons,
  ModalTitle,
  Switch,
  Textarea,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import styled from 'styled-components/native';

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
  const [submitted, setSubmitted] = useState(false);
  const contentRef = useRef<TextInputInstance>(null);
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [color, setColor] = useState(note?.color ?? '');
  const { createNote, updateNote, isPending } = useNoteActions();
  const { closeModal } = useModal();

  const handleSubmit = () => {
    if (isPending) return;
    setSubmitted(true);
    const trimmedContent = content.trim();
    if (!trimmedContent) contentRef.current?.focus();
    if (!selectedGroup || !trimmedContent) return;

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
    <Modal closeLabel={t('close')} accessibilityLabel={isEditing ? t('notes.edit') : t('notes.create')}>
      <ModalTitle>{isEditing ? t('notes.edit') : t('notes.create')}</ModalTitle>
      <SecondaryText>{isEditing ? t('notes.editHelp') : t('notes.createHelp')}</SecondaryText>

      <CompactStack>
        <Input
          label={t('title')}
          value={title}
          onChangeText={setTitle}
          placeholder={t('notes.title')}
          autoFocus={!isEditing}
          {...formInputActions(handleSubmit, () => contentRef.current?.focus())}
        />
      </CompactStack>

      <CompactStack>
        <GroupDestinationFields destination={destination} groupPlaceholder={t('groups.select')} />
        {!selectedGroup && (
          <NoGroups>
            {!isEditing && isGroupsLoading ? (
              <SecondaryText>{t('loading')}</SecondaryText>
            ) : submitted ? (
              <InputInfo error>{t('notes.noGroups')}</InputInfo>
            ) : (
              <EmptyState description={t('notes.noGroups')} />
            )}
          </NoGroups>
        )}
      </CompactStack>

      <CompactStack>
        <Switch checked={pinned} onValueChange={setPinned} label={t('notes.pin')} />
      </CompactStack>

      <ColorRow>
        <ColorPicker
          label={t('notes.color')}
          closeLabel={t('close')}
          value={color || colors.surface.brandPrimary}
          onValueChange={setColor}
        />
        <Button variant="tertiary" onPress={() => setColor('')} disabled={!color} style={{ alignSelf: 'flex-end' }}>
          {t('notes.clearColor')}
        </Button>
      </ColorRow>

      <CompactStack>
        <NoteTextarea
          ref={contentRef}
          label={t('content')}
          error={submitted && !content.trim() ? t('api.note.empty') : undefined}
          value={content}
          onChangeText={setContent}
          placeholder={t('notes.body')}
          numberOfLines={10}
        />
      </CompactStack>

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
