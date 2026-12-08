import { useState } from 'react';
import { useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { PageOptionsDropdown, type PageOptionsGroupOption } from '@/components/dropdowns/PageOptions.dropdown';
import { NoteDetailsModal } from '@/components/modals/NoteDetails.modal';
import { NoteDeleteModal } from '@/components/modals/NoteDelete.modal';
import { NoteEditorModal } from '@/components/modals/NoteEditor.modal';
import { ServerErrors } from '@/components/ServerErrors';
import { ItemBadge, ServerBadge } from '@/components/ServerBadge';
import { canAdminGroup, canEditGroup, type GroupListItem, useGroupList } from '@/hooks/useGroupList';
import { type NoteListItem, useNoteList } from '@/hooks/useNoteList';
import { useServerContext } from '@/providers/ServerProvider';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, Icon, Input, Skeleton, Text, theme, useModal, useThemeColors } from '@repo/shared/native';

const SearchField = styled.View`
  flex: 1;
  min-width: 200px;
`;

const NotesGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${theme.spacing[300]};
`;

const NoteCard = styled.View<{ $width: number }>`
  width: ${({ $width }) => $width}px;
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;

const NoteRow = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[300]};
`;

const NoteContent = styled.Pressable`
  flex: 1;
  gap: ${theme.spacing[300]};
`;

const NoteDetails = styled.View`
  gap: ${theme.spacing[200]};
`;

const TitleRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const NoteActions = styled.View`
  gap: ${theme.spacing[200]};
`;

const LoadingState = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[600]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;

const getNoteTitle = (note: Pick<NoteListItem, 'title' | 'content'>, untitledLabel: string) => {
  const title = note.title?.trim();

  if (title) {
    return title;
  }

  const [firstLine] = note.content.split(/\r?\n/);
  const preview = firstLine?.trim() || untitledLabel;
  return preview.length > 72 ? `${preview.slice(0, 72).trimEnd()}...` : preview;
};

const getNotePreview = (content: string) => {
  const collapsed = content.replace(/\s+/g, ' ').trim();

  if (collapsed.length <= 180) {
    return collapsed;
  }

  return `${collapsed.slice(0, 180).trimEnd()}...`;
};

const formatUpdatedAt = (value: Date | string, language: string) => new Date(value).toLocaleString(language);

const getGroupLookupKey = (
  noteOrGroup: Pick<NoteListItem, 'groupId' | 'serverId'> | Pick<GroupListItem, 'id' | 'serverId'>
) =>
  'groupId' in noteOrGroup
    ? `${noteOrGroup.serverId}:${noteOrGroup.groupId}`
    : `${noteOrGroup.serverId}:${noteOrGroup.id}`;

export default function NotesPage() {
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const { openModal } = useModal();
  const { allServers, servers } = useServerContext();
  const { notes, isNotesLoading, noteErrors } = useNoteList();
  const { groups, groupErrors, includedGroups, isGroupsLoading, handleToggleIncludedGroup } = useGroupList();
  const serverErrors = [
    ...groupErrors,
    ...noteErrors.filter((error) => !groupErrors.some((groupError) => groupError.serverId === error.serverId)),
  ];
  const [query, setQuery] = useState('');

  const groupLookup = new Map(groups.map((group) => [getGroupLookupKey(group), group]));
  const serverLookup = new Map(allServers.map((server) => [server.id, server]));
  const groupFilterOptions: PageOptionsGroupOption[] = groups.map((group) => ({
    key: getGroupLookupKey(group),
    label: group.name,
    serverId: group.serverId,
    serverLabel: serverLookup.get(group.serverId)?.label ?? t('common.messages.connectedServer'),
  }));
  const includedGroupKeys = includedGroups.map((group) => getGroupLookupKey(group));
  const includedGroupKeySet = new Set(includedGroupKeys);
  const normalizedQuery = query.trim().toLowerCase();
  const columnCount = width > 1480 ? 4 : width > 1120 ? 3 : width > 720 ? 2 : 1;
  const availableWidth = Math.min(Math.max(width - 32, 280), 1280);
  const columnGap = 12;
  const cardWidth = columnCount === 1 ? availableWidth : (availableWidth - columnGap * (columnCount - 1)) / columnCount;

  const visibleNotes = notes.filter((note) => {
    if (!includedGroupKeySet.has(getGroupLookupKey(note))) {
      return false;
    }

    if (!normalizedQuery) {
      return true;
    }

    const group = groupLookup.get(getGroupLookupKey(note));
    const serverLabel = serverLookup.get(note.serverId)?.label ?? '';

    return [getNoteTitle(note, t('notes.details.untitled')), note.content, group?.name ?? '', serverLabel].some(
      (value) => value.toLowerCase().includes(normalizedQuery)
    );
  });

  const openCreateModal = () => {
    openModal(<NoteEditorModal groups={groups} />);
  };

  const openDetailsModal = (note: NoteListItem) => {
    const group = groupLookup.get(getGroupLookupKey(note));
    const serverLabel = serverLookup.get(note.serverId)?.label ?? t('common.messages.connectedServer');

    openModal(
      <NoteDetailsModal
        note={note}
        groups={groups}
        groupName={group?.name ?? t('common.messages.unknownGroup')}
        serverLabel={serverLabel}
        canEdit={Boolean(group && canEditGroup(group))}
        canDelete={Boolean(group && canAdminGroup(group))}
      />
    );
  };

  const openEditModal = (note: NoteListItem) => {
    openModal(<NoteEditorModal note={note} groups={groups} />);
  };

  const openDeleteModal = (note: NoteListItem) => {
    openModal(<NoteDeleteModal note={note} />);
  };

  return (
    <BaseLayout
      header={
        <>
          <SearchField>
            <Input
              value={query}
              onChangeText={setQuery}
              placeholder={t('notes.searchPlaceholder')}
              leftIcon={<Icon.Search size={16} color={colors.text.secondary} />}
              hideLabel
            />
          </SearchField>
          <BaseLayoutHeaderActions>
            <Button onPress={openCreateModal} disabled={servers.length === 0}>
              <Icon.Plus size={18} color={colors.text.inverted} />
              <Text.S color={colors.text.inverted}>{t('notes.actions.create')}</Text.S>
            </Button>
            <PageOptionsDropdown
              groupFilter={{
                options: groupFilterOptions,
                includedKeys: includedGroupKeys,
                includeLabel: t('notes.groupFilter.include'),
                emptyLabel: t('notes.groupFilter.empty'),
                onToggleIncluded: (key) => {
                  const group = groups.find((item) => getGroupLookupKey(item) === key);

                  if (group) {
                    handleToggleIncludedGroup(group);
                  }
                },
              }}
            />
          </BaseLayoutHeaderActions>
        </>
      }
    >
      <ServerErrors errors={serverErrors} />

      {servers.length === 0 ? (
        <EmptyState
          center={false}
          title={t('notes.empty.noServersTitle')}
          description={t('notes.empty.noServersDescription')}
        />
      ) : isNotesLoading || isGroupsLoading ? (
        <LoadingState>
          <Text.M color={colors.text.secondary}>{t('notes.loadingAll')}</Text.M>
          <Skeleton height={20} width="72%" />
          <Skeleton height={16} />
          <Skeleton height={16} width="84%" />
        </LoadingState>
      ) : visibleNotes.length === 0 ? (
        <EmptyState
          center={false}
          title={query.trim() ? t('notes.empty.noMatchesTitle') : t('notes.empty.noneTitle')}
          description={query.trim() ? t('notes.empty.noMatchesDescription') : t('notes.empty.noneDescription')}
          action={
            !query.trim() ? (
              <Button onPress={openCreateModal} disabled={servers.length === 0} style={{ alignSelf: 'flex-start' }}>
                <Icon.Plus size={18} color={colors.text.inverted} />
                <Text.S color={colors.text.inverted}>{t('notes.actions.createFirst')}</Text.S>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <NotesGrid>
          {visibleNotes.map((note) => {
            const group = groupLookup.get(getGroupLookupKey(note));
            const canEdit = Boolean(group && canEditGroup(group));
            const canDelete = Boolean(group && canAdminGroup(group));

            return (
              <NoteCard
                key={`${note.serverId}:${note.id}`}
                $width={cardWidth}
                style={note.color ? { borderLeftColor: note.color, borderLeftWidth: 4 } : undefined}
              >
                <NoteRow>
                  <NoteContent onPress={() => openDetailsModal(note)}>
                    <NoteDetails>
                      <TitleRow>
                        <Text.L weight={700}>{getNoteTitle(note, t('notes.details.untitled'))}</Text.L>
                        <ItemBadge label={group?.name ?? t('common.messages.unknownGroup')} />
                        <ServerBadge serverId={note.serverId} />
                        {note.pinned ? <ItemBadge label={t('notes.badges.pinned')} brand /> : null}
                      </TitleRow>

                      <Text.S color={colors.text.secondary} numberOfLines={3}>
                        {getNotePreview(note.content)}
                      </Text.S>
                    </NoteDetails>

                    <Text.Caption color={colors.text.secondary}>
                      {t('notes.details.updated', { value: formatUpdatedAt(note.updatedAt, i18n.language) })}
                    </Text.Caption>
                  </NoteContent>

                  <NoteActions>
                    <Button
                      variant="tertiary"
                      size="small"
                      style={{ width: 40, height: 40, padding: 0 }}
                      onPress={() => openDetailsModal(note)}
                    >
                      <Icon.FileText size={18} color={colors.text.brand} />
                    </Button>
                    {canEdit ? (
                      <Button
                        variant="tertiary"
                        size="small"
                        style={{ width: 40, height: 40, padding: 0 }}
                        onPress={() => openEditModal(note)}
                      >
                        <Icon.Pencil size={18} color={colors.text.brand} />
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button
                        variant="tertiary"
                        size="small"
                        style={{ width: 40, height: 40, padding: 0 }}
                        onPress={() => openDeleteModal(note)}
                      >
                        <Icon.Trash size={18} color={colors.text.brand} />
                      </Button>
                    ) : null}
                  </NoteActions>
                </NoteRow>
              </NoteCard>
            );
          })}
        </NotesGrid>
      )}
    </BaseLayout>
  );
}
