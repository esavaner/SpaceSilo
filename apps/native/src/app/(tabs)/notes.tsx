import { WrappingRow, CompactStack, SearchField } from '@/components/layout';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { GroupBadge } from '@/components/GroupBadge';
import { NoteDetailsModal } from '@/components/modals/NoteDetails.modal';
import { NoteDeleteModal } from '@/components/modals/NoteDelete.modal';
import { NoteEditorModal } from '@/components/modals/NoteEditor.modal';
import { ServerErrors } from '@/components/ServerErrors';
import { ServerBadge } from '@/components/ServerBadge';
import { canEditGroup, getGroupKey, isOwnPersonalGroup, useGroupList } from '@/hooks/useGroupList';
import { type NoteListItem, useNoteList } from '@/hooks/useNoteList';
import { useServerContext } from '@/providers/ServerProvider';
import { getListState, mergeServerErrors } from '@/utils/list-state';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  Input,
  LoadingState,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';

const NotesGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${theme.spacing[300]};
`;

const NoteCard = styled.View<{ $width: number }>`
  width: ${({ $width }) => $width}px;
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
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

export default function NotesPage() {
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const { openModal } = useModal();
  const { allServers } = useServerContext();
  const isFocused = useIsFocused();
  const { groups, groupErrors, includedGroups, isGroupIncluded, isGroupsFetching, handleToggleIncludedGroup } =
    useGroupList({
      enabled: isFocused,
    });
  const [query, setQuery] = useState('');
  const { notes: visibleNotes, isNotesFetching, noteErrors, loadMore } = useNoteList(isFocused, includedGroups, query);
  const serverErrors = mergeServerErrors(groupErrors, noteErrors);

  const groupLookup = new Map(groups.map((group) => [getGroupKey(group), group]));
  const serverLookup = new Map(allServers.map((server) => [server.id, server]));
  const columnCount = width > 1480 ? 4 : width > 1120 ? 3 : width > 720 ? 2 : 1;
  const availableWidth = Math.min(Math.max(width - 32, 280), theme.breakpointNumbers.lg);
  const columnGap = 12;
  const cardWidth = columnCount === 1 ? availableWidth : (availableWidth - columnGap * (columnCount - 1)) / columnCount;

  const listState = getListState(visibleNotes.length, isNotesFetching || isGroupsFetching);

  const openCreateModal = () => {
    openModal(<NoteEditorModal groups={groups} />);
  };

  const openDetailsModal = (note: NoteListItem) => {
    const group = groupLookup.get(getGroupKey(note));
    const serverLabel = serverLookup.get(note.serverId)?.label ?? t('connections.current');

    openModal(
      <NoteDetailsModal
        note={note}
        groups={groups}
        group={group}
        serverLabel={serverLabel}
        canEdit={Boolean(group && canEditGroup(group))}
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
      scrollEventThrottle={100}
      onScroll={({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
        if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 300) loadMore?.();
      }}
      refresh={{ page: 'notes' }}
      refreshing={listState === 'refreshing'}
      header={(refreshButton) => (
        <>
          <SearchField>
            <Input
              value={query}
              onChangeText={setQuery}
              placeholder={t('notes.search')}
              leftIcon={<Icon.Search size={16} color={colors.text.secondary} />}
              hideLabel
            />
          </SearchField>
          <PageOptionsDropdown
            groupFilter={{ groups, servers: allServers, isGroupIncluded, handleToggleIncludedGroup }}
          />
          <BaseLayoutHeaderActions>
            {refreshButton}
            <Button onPress={openCreateModal}>
              <Icon.Plus size={18} />
              <Text.S>{t('notes.new')}</Text.S>
            </Button>
          </BaseLayoutHeaderActions>
          <ServerErrors disconnected="visible" errors={serverErrors} />
        </>
      )}
    >
      {listState === 'loading' ? (
        <LoadingState label={t('notes.loading')} />
      ) : listState === 'empty' ? (
        <EmptyState
          title={query.trim() ? t('notes.noMatches') : t('notes.empty')}
          description={query.trim() ? t('notes.searchHelp') : t('notes.emptyHelp')}
          action={
            !query.trim() ? (
              <Button onPress={openCreateModal} style={{ alignSelf: 'flex-start' }}>
                <Icon.Plus size={18} />
                <Text.S>{t('notes.first')}</Text.S>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <NotesGrid>
          {visibleNotes.map((note) => {
            const group = groupLookup.get(getGroupKey(note));
            const canEdit = Boolean(group && canEditGroup(group));

            return (
              <NoteCard
                key={`${note.serverId}:${note.id}`}
                $width={cardWidth}
                style={note.color ? { borderLeftColor: note.color, borderLeftWidth: 4 } : undefined}
              >
                <NoteRow>
                  <NoteContent onPress={() => openDetailsModal(note)}>
                    <CompactStack>
                      <WrappingRow>
                        <Text.L weight={700}>{getNoteTitle(note, t('notes.untitled'))}</Text.L>
                        {!isOwnPersonalGroup(group, serverLookup.get(note.serverId)?.client.account?.id) && (
                          <GroupBadge group={group} label={group?.name ?? t('groups.unknown')} />
                        )}
                        <ServerBadge serverId={note.serverId} />
                        {note.pinned ? <Badge>{t('notes.pinned')}</Badge> : null}
                      </WrappingRow>

                      <Text.S color={colors.text.secondary} numberOfLines={3}>
                        {getNotePreview(note.content)}
                      </Text.S>
                    </CompactStack>

                    <Text.Caption color={colors.text.secondary}>
                      {t('notes.updatedAt', { value: formatUpdatedAt(note.updatedAt, i18n.language) })}
                    </Text.Caption>
                  </NoteContent>

                  <CompactStack>
                    <Button
                      isIcon
                      variant="tertiary"
                      accessibilityLabel={t('details')}
                      onPress={() => openDetailsModal(note)}
                    >
                      <Icon.FileText size={18} />
                    </Button>
                    {canEdit ? (
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={t('notes.edit')}
                        onPress={() => openEditModal(note)}
                      >
                        <Icon.Pencil size={18} />
                      </Button>
                    ) : null}
                    {canEdit ? (
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={t('notes.trash')}
                        onPress={() => openDeleteModal(note)}
                      >
                        <Icon.Trash size={18} color={colors.error.default} />
                      </Button>
                    ) : null}
                  </CompactStack>
                </NoteRow>
              </NoteCard>
            );
          })}
        </NotesGrid>
      )}
      {loadMore && (
        <Button variant="secondary" onPress={loadMore}>
          {t('notes.loadMore')}
        </Button>
      )}
    </BaseLayout>
  );
}
