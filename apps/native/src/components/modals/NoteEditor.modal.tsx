import { CompactStack, SecondaryText } from '../layout';
import type { GroupListItem } from '@/hooks/useGroupList';
import { useGroupDestination } from '@/hooks/useGroupDestination';
import { GroupDestinationFields, GroupDestinationStatus } from '../GroupDestinationFields';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { formInputActions } from '../FormInput';
import { useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, ColorPicker, Input, Switch, Textarea, theme, useThemeColors } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import styled from 'styled-components/native';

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
  const { targetGroup: selectedGroup } = destination;
  const [title, setTitle] = useState(note?.title ?? '');
  const [content, setContent] = useState(note?.content ?? '');
  const [submitted, setSubmitted] = useState(false);
  const contentRef = useRef<TextInputInstance>(null);
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [color, setColor] = useState(note?.color ?? '');
  const { createNote, updateNote, isPending } = useNoteActions();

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
    <FormModal
      size="wide"
      title={isEditing ? t('notes.edit') : t('notes.create')}
      confirmLabel={isEditing ? t('save') : t('create')}
      loading={isPending}
      confirmDisabled={!selectedGroup}
      disableClickOutside={isPending}
      onConfirm={handleSubmit}
    >
      <Input
        label={t('title')}
        value={title}
        onChangeText={setTitle}
        placeholder={t('notes.title')}
        autoFocus={!isEditing}
        {...formInputActions(handleSubmit, () => contentRef.current?.focus())}
      />
      <Textarea
        ref={contentRef}
        label={t('content')}
        required
        error={submitted && !content.trim() ? t('api.note.empty') : undefined}
        value={content}
        onChangeText={setContent}
        placeholder={t('notes.body')}
        numberOfLines={6}
      />

      <CompactStack>
        <GroupDestinationFields destination={destination} />
        {selectedGroup ? (
          <SecondaryText>{isEditing ? t('notes.editHelp') : t('notes.createHelp')}</SecondaryText>
        ) : (
          <GroupDestinationStatus destination={destination} submitted={submitted} groupRequired={t('notes.noGroups')} />
        )}
      </CompactStack>

      <Switch reverse checked={pinned} onValueChange={setPinned} label={t('notes.pin')} />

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
    </FormModal>
  );
};
