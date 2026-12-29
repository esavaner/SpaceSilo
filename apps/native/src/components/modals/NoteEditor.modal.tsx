import { CompactStack, SecondaryText, WrappingRow } from '../layout';
import type { ShelfListItem } from '@/hooks/useShelfList';
import { useShelfDestination } from '@/hooks/useShelfDestination';
import { ShelfDestinationFields, ShelfDestinationStatus } from '../ShelfDestinationFields';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import { formInputActions } from '../FormInput';
import { useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, ColorPicker, Input, Switch, Textarea, randomHexColor, useThemeColors } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
type NoteEditorModalProps = {
  shelves: ShelfListItem[];
  note?: NoteListItem;
};

export const NoteEditorModal = ({ shelves, note }: NoteEditorModalProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const isEditing = Boolean(note);
  const destination = useShelfDestination({ current: note, shelves });
  const { targetShelf: selectedShelf } = destination;
  const [title, setTitle] = useState(note?.title ?? '');
  const [content, setContent] = useState(note?.content ?? '');
  const trimmedContent = content.trim();
  const [submitted, setSubmitted] = useState(false);
  const contentRef = useRef<TextInputInstance>(null);
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [color, setColor] = useState(() => (note ? note.color : randomHexColor()));
  const { mutate, isPending } = useNoteActions();

  const handleSubmit = () => {
    if (isPending) return;
    setSubmitted(true);
    if (!trimmedContent) contentRef.current?.focus();
    if (!selectedShelf || !trimmedContent) return;

    const { serverId } = selectedShelf;
    const data = {
      shelfId: selectedShelf.id,
      title,
      content: trimmedContent,
      pinned,
      color,
    };
    if (note) mutate({ action: 'update', serverId, id: note.id, data: { ...data, updatedAt: note.updatedAt } });
    else mutate({ action: 'create', serverId, data });
  };

  return (
    <FormModal
      size="wide"
      title={isEditing ? t('notes.edit') : t('notes.create')}
      confirmLabel={isEditing ? t('save') : t('create')}
      loading={isPending}
      confirmDisabled={!selectedShelf}
      onConfirm={handleSubmit}
    >
      <Input
        disabled={isPending}
        label={t('title')}
        value={title}
        onChangeText={setTitle}
        placeholder={t('notes.title')}
        autoFocus={!isEditing}
        {...formInputActions(handleSubmit, () => contentRef.current?.focus())}
      />
      <Textarea
        disabled={isPending}
        ref={contentRef}
        label={t('content')}
        required
        error={submitted && !trimmedContent ? t('api.note.empty') : undefined}
        value={content}
        onChangeText={setContent}
        placeholder={t('notes.body')}
        numberOfLines={6}
      />

      <CompactStack>
        <ShelfDestinationFields destination={destination} disabled={isPending} />
        {selectedShelf ? (
          <SecondaryText>{isEditing ? t('notes.editHelp') : t('notes.createHelp')}</SecondaryText>
        ) : (
          <ShelfDestinationStatus
            destination={destination}
            submitted={submitted}
            shelfRequired={t('notes.noShelves')}
          />
        )}
      </CompactStack>

      <Switch reverse disabled={isPending} checked={pinned} onValueChange={setPinned} label={t('notes.pin')} />

      <WrappingRow style={{ alignItems: 'flex-end' }}>
        <ColorPicker
          disabled={isPending}
          label={t('notes.color')}
          closeLabel={t('close')}
          randomizeLabel={t('randomizeColor')}
          value={color || colors.surface.brandPrimary}
          onValueChange={setColor}
        />
        <Button variant="tertiary" onPress={() => setColor(null)} disabled={isPending || !color}>
          {t('notes.clearColor')}
        </Button>
      </WrappingRow>
    </FormModal>
  );
};
