import { notePreview, noteTitle } from '@/utils/common';
import { ItemDetails, Row, useCardGrid, WrappingGrid, WrappingRow } from '@/components/layout';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import styled from 'styled-components/native';
import { AddButton } from '@/components/page-header';
import { BaseLayout } from '@/components/base-layout';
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
  LoadingState,
  outlineOffset,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';

const NoteCard = styled.View`
  max-width: 100%;
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
`;

const NoteContent = styled.Pressable`
  flex-grow: 1;
  padding: ${theme.spacing[400]};
  gap: ${theme.spacing[200]};
  border-radius: ${theme.radius[400]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.default};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('2px')}
  }
`;

const NoteColor = styled.View`
  width: ${theme.spacing[300]};
  height: ${theme.spacing[300]};
  border-radius: ${theme.radius.full};
`;

const NoteFooter = styled(Row)`
  margin: 0 ${theme.spacing[300]};
  padding: ${theme.spacing[150]} 0 ${theme.spacing[150]} ${theme.spacing[100]};
  gap: ${theme.spacing[100]};
`;

export default function NotesPage() {
  const { i18n, t } = useTranslation();
  const colors = useThemeColors();
  const { cardWidth, onLayout } = useCardGrid(300);
  const { openModal } = useModal();
  const { allServers, servers } = useServerContext();
  const isFocused = useIsFocused();
  const {
    groups,
    groupErrors,
    includedGroups,
    isGroupIncluded,
    isGroupsFetching,
    handleToggleIncludedGroup,
    resetGroupFilter,
  } = useGroupList({ enabled: isFocused });
  const [query, setQuery] = useState('');
  const { notes: visibleNotes, isNotesFetching, noteErrors, loadMore } = useNoteList(isFocused, includedGroups, query);
  const serverErrors = mergeServerErrors(groupErrors, noteErrors);

  const groupLookup = new Map(groups.map((group) => [getGroupKey(group), group]));
  const serverLookup = new Map(allServers.map((server) => [server.id, server]));
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const filtered = Boolean(query.trim()) || includedGroups.length < groups.length;

  const listState = getListState(visibleNotes.length, isNotesFetching || isGroupsFetching);

  const openCreateModal = () => {
    openModal(<NoteEditorModal groups={groups} />);
  };

  const resetFilters = () => {
    setQuery('');
    resetGroupFilter();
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
      title={t('nav.notes')}
      search={{ label: t('notes.search'), value: query, onChangeText: setQuery }}
      options={
        <PageOptionsDropdown
          label={t('nav.filters')}
          groupFilter={{ groups, servers: allServers, isGroupIncluded, handleToggleIncludedGroup }}
        />
      }
      action={<AddButton onPress={openCreateModal} label={t('notes.new')} disabled={!servers.length} />}
    >
      <ServerErrors
        disconnected="visible"
        errors={serverErrors}
        fallback={
          listState === 'empty' && (
            <EmptyState
              title={t(filtered ? 'notes.noMatches' : 'notes.empty')}
              description={query.trim() ? t('notes.searchHelp') : !filtered ? t('notes.emptyHelp') : undefined}
              action={
                filtered ? (
                  <Button variant="tertiary" onPress={resetFilters}>
                    {t('reset')}
                  </Button>
                ) : servers.length ? (
                  <Button onPress={openCreateModal}>
                    <Icon.Plus size={18} aria-hidden />
                    {t('notes.first')}
                  </Button>
                ) : undefined
              }
            />
          )
        }
      />
      {listState === 'loading' && <LoadingState label={t('notes.loading')} />}
      {visibleNotes.length > 0 && (
        <WrappingGrid onLayout={onLayout}>
          {visibleNotes.map((note) => {
            const group = groupLookup.get(getGroupKey(note));
            const canEdit = Boolean(group && canEditGroup(group));
            const title = noteTitle(note, t('notes.untitled'), 72);
            const hasTitle = Boolean(note.title?.trim());
            const showGroup = !isOwnPersonalGroup(group, serverLookup.get(note.serverId)?.client.account?.id);

            return (
              <NoteCard key={`${note.serverId}:${note.id}`} style={{ width: cardWidth }}>
                <NoteContent accessibilityRole="button" onPress={() => openDetailsModal(note)}>
                  {(hasTitle || note.pinned) && (
                    <Row>
                      {hasTitle && (
                        <Text.L weight={700} numberOfLines={2} style={{ flex: 1 }}>
                          {title}
                        </Text.L>
                      )}
                      {note.pinned && <Badge style={{ alignSelf: 'center' }}>{t('notes.pinned')}</Badge>}
                    </Row>
                  )}
                  <Text.M numberOfLines={hasTitle ? 3 : 5}>{notePreview(note.content, 240)}</Text.M>
                  {(showGroup || servers.length > 1) && (
                    <WrappingRow>
                      {showGroup && <GroupBadge group={group} label={group?.name ?? t('groups.unknown')} />}
                      <ServerBadge serverId={note.serverId} />
                    </WrappingRow>
                  )}
                </NoteContent>
                <NoteFooter>
                  {note.color && <NoteColor style={{ backgroundColor: note.color }} />}
                  <ItemDetails>
                    <Text.Caption color={colors.text.secondary}>
                      {t('notes.updatedAt', { value: date.format(new Date(note.updatedAt)) })}
                    </Text.Caption>
                  </ItemDetails>
                  {canEdit && (
                    <>
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={`${t('notes.edit')} · ${title}`}
                        onPress={() => openEditModal(note)}
                      >
                        <Icon.Pencil size={18} />
                      </Button>
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={`${t('notes.trash')} · ${title}`}
                        onPress={() => openDeleteModal(note)}
                      >
                        <Icon.Trash size={18} color={colors.error.default} />
                      </Button>
                    </>
                  )}
                </NoteFooter>
              </NoteCard>
            );
          })}
        </WrappingGrid>
      )}
      {loadMore && (
        <Button variant="secondary" center onPress={loadMore}>
          {t('notes.loadMore')}
        </Button>
      )}
    </BaseLayout>
  );
}
