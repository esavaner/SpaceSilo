import { canEditGroup, type GroupListItem, useGroupList } from '@/hooks/useGroupList';
import { type NoteListItem } from '@/hooks/useNoteList';
import { useNoteActions } from '@/hooks/useNoteActions';
import ColorPicker, { HueSlider, Panel1, Preview } from 'reanimated-color-picker';
import { toast } from '@repo/shared/native/toast';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Switch,
  Text,
  Textarea,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import styled from 'styled-components/native';
import { useServerContext } from '@/providers/ServerProvider';
import { ServerErrors } from '@/components/ServerErrors';

const Field = styled.View`
  gap: ${theme.spacing[200]};
`;

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const NoGroups = styled.View`
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} dashed ${theme.colors.border.default};
  border-radius: ${theme.radius[300]};
`;

const NoteTextarea = styled(Textarea)`
  min-height: 180px;
  padding-top: ${theme.spacing[300]};
`;

const ColorHeader = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[200]};
`;

const PickerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

type NoteEditorModalProps = {
  groups: GroupListItem[];
  note?: NoteListItem;
};

const getGroupKey = (group: Pick<GroupListItem, 'id' | 'serverId'>) => `${group.serverId}:${group.id}`;

export const NoteEditorModal = ({ groups, note }: NoteEditorModalProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { servers, defaultServer } = useServerContext();
  const isEditing = Boolean(note);
  const {
    groups: queriedGroups,
    groupErrors,
    isGroupsLoading,
  } = useGroupList({
    serverId: note?.serverId,
    includeAllServers: !note,
  });
  const editorGroups = note ? groups : queriedGroups;
  const availableGroups = [
    ...(note
      ? editorGroups.filter((group) => group.serverId === note.serverId && canEditGroup(group))
      : editorGroups.filter(canEditGroup)),
  ].sort((left, right) => {
    const personalDifference = Number(Boolean(right.personal)) - Number(Boolean(left.personal));

    if (personalDifference !== 0) {
      return personalDifference;
    }

    return left.name.localeCompare(right.name);
  });
  const [requestedServerId, setRequestedServerId] = useState(
    note?.serverId ?? defaultServer?.id ?? servers[0]?.id ?? ''
  );
  const selectedServerId = isEditing
    ? (note?.serverId ?? '')
    : servers.some((server) => server.id === requestedServerId)
      ? requestedServerId
      : (defaultServer?.id ?? servers[0]?.id ?? '');
  const serverGroups = availableGroups.filter((group) => group.serverId === selectedServerId);
  const preferredCreateGroup = serverGroups.find((group) => group.personal) ?? serverGroups[0] ?? null;
  const initialGroupKey = note
    ? getGroupKey({ id: note.groupId, serverId: note.serverId })
    : preferredCreateGroup
      ? getGroupKey(preferredCreateGroup)
      : '';
  const [title, setTitle] = useState(note?.title ?? '');
  const [content, setContent] = useState(note?.content ?? '');
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [color, setColor] = useState(note?.color ?? '');
  const [requestedGroupKey, setRequestedGroupKey] = useState(initialGroupKey);
  const { createNote, updateNote, isPending } = useNoteActions();
  const { closeModal } = useModal();

  const selectedGroup = serverGroups.find((group) => getGroupKey(group) === requestedGroupKey) ?? preferredCreateGroup;

  const getGroupLabel = (group: GroupListItem) => {
    const parts = [group.name];

    if (group.personal) {
      parts.push(t('common.labels.personal'));
    }

    return parts.join(' · ');
  };

  const handleSubmit = () => {
    const trimmedContent = content.trim();

    if (!selectedGroup) {
      toast.error(t('notes.errors.groupRequired'));
      return;
    }

    if (!trimmedContent) {
      toast.error(t('api.notes.contentRequired'));
      return;
    }

    if (note) {
      updateNote({
        id: note.id,
        serverId: note.serverId,
        groupId: selectedGroup.id,
        title,
        content: trimmedContent,
        pinned,
        color: color || null,
        updatedAt: note.updatedAt,
      });
      return;
    }

    createNote({
      serverId: selectedGroup.serverId,
      groupId: selectedGroup.id,
      title,
      content: trimmedContent,
      pinned,
      color: color || null,
    });
  };

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={isEditing ? t('notes.editor.titleEdit') : t('notes.editor.titleCreate')}
    >
      <ModalTitle>{isEditing ? t('notes.editor.titleEdit') : t('notes.editor.titleCreate')}</ModalTitle>
      <Description>{isEditing ? t('notes.editor.descriptionEdit') : t('notes.editor.descriptionCreate')}</Description>
      {!isEditing ? <ServerErrors errors={groupErrors} /> : null}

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
        {!isEditing && servers.length > 1 ? (
          <Select
            label={t('common.labels.server')}
            closeLabel={t('common.actions.close')}
            options={servers.map((server) => ({ value: server.id, label: server.label }))}
            value={selectedServerId}
            onValueChange={setRequestedServerId}
          />
        ) : null}
        {serverGroups.length === 0 ? (
          <NoGroups>
            {!isEditing && isGroupsLoading ? (
              <Description>{t('common.status.loading')}</Description>
            ) : (
              <EmptyState
                description={t('notes.editor.noAccessibleGroups')}
              />
            )}
          </NoGroups>
        ) : (
          <Select
            label={t('common.labels.belongsTo')}
            placeholder={t('notes.editor.selectGroup')}
            closeLabel={t('common.actions.close')}
            options={serverGroups.map((group) => ({ value: getGroupKey(group), label: getGroupLabel(group) }))}
            value={selectedGroup ? getGroupKey(selectedGroup) : ''}
            onValueChange={setRequestedGroupKey}
          />
        )}
      </Field>

      <Field>
        <Switch checked={pinned} onValueChange={setPinned} label={t('notes.editor.pinned')} />
      </Field>

      <Field>
        <ColorHeader>
          <Text.S weight={700}>{t('notes.editor.color')}</Text.S>
          <Button variant="tertiary" size="small" onPress={() => setColor('')} disabled={!color}>
            {t('notes.editor.clearColor')}
          </Button>
        </ColorHeader>
        <ColorPicker
          value={color || colors.surface.brandPrimary}
          style={{ width: '100%', gap: 10 }}
          onComplete={(value) => setColor(value.hex)}
        >
          <Preview />
          <PickerRow>
            <Panel1 style={{ flex: 1 }} />
            <HueSlider vertical />
          </PickerRow>
        </ColorPicker>
      </Field>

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
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={handleSubmit} loading={isPending}>
          {isEditing ? t('notes.editor.save') : t('notes.editor.create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
