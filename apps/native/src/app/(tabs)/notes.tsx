import { notePreview, noteTitle } from '@/utils/common';
import notesIllustration from '@repo/shared/illustrations/notes.png';
import searchIllustration from '@repo/shared/illustrations/search.png';
import { CardTarget, ItemDetails, Row, useCardGrid, WrappingGrid, WrappingRow } from '@/components/layout';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import styled from 'styled-components/native';
import { AddButton } from '@/components/page-header';
import { BaseLayout } from '@/components/base-layout';
import { PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { ShelfBadge } from '@/components/ShelfBadge';
import { NoteDetailsModal } from '@/components/modals/NoteDetails.modal';
import { NoteDeleteModal } from '@/components/modals/NoteDelete.modal';
import { NoteEditorModal } from '@/components/modals/NoteEditor.modal';
import { ServerErrors } from '@/components/ServerErrors';
import { ServerBadge } from '@/components/ServerBadge';
import { canEditShelf, isOwnPersonalShelf, useShelfList } from '@/hooks/useShelfList';
import { useNoteList } from '@/hooks/useNoteList';
import { useServerContext } from '@/providers/ServerProvider';
import { getListState, mergeServerErrors } from '@/utils/list-state';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  LoadingState,
  ColorSwatch,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';

const NoteCard = styled.View`
  max-width: 100%;
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
`;

const NoteContent = styled(CardTarget)`
  flex-grow: 1;
`;

const NoteFooter = styled(Row)`
  margin: 0 ${theme.spacing[300]};
  padding: ${theme.spacing[150]} 0 ${theme.spacing[150]} ${theme.spacing[100]};
  gap: ${theme.spacing[100]};
`;

export default function NotesPage() {
  const { i18n, t } = useTranslation();
  const { cardWidth, onLayout } = useCardGrid(300);
  const { openModal } = useModal();
  const { allServers, servers } = useServerContext();
  const isFocused = useIsFocused();
  const shelfList = useShelfList({ enabled: isFocused });
  const { shelves, findShelf, shelfErrors, includedShelves, isShelvesFetching, resetShelfFilter } = shelfList;
  const [query, setQuery] = useState('');
  const { notes: visibleNotes, isNotesFetching, noteErrors, loadMore } = useNoteList(isFocused, includedShelves, query);
  const serverErrors = mergeServerErrors(shelfErrors, noteErrors);

  const serverLookup = new Map(allServers.map((server) => [server.id, server]));
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const filtered = Boolean(query.trim()) || includedShelves.length < shelves.length;

  const listState = getListState(visibleNotes.length, isNotesFetching || isShelvesFetching);

  const openCreateModal = () => openModal(<NoteEditorModal shelves={shelves} />);

  const resetFilters = () => {
    setQuery('');
    resetShelfFilter();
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
      options={<PageOptionsDropdown label={t('nav.filters')} shelfFilter={shelfList} />}
      action={<AddButton onPress={openCreateModal} label={t('notes.new')} disabled={!servers.length} />}
    >
      <ServerErrors
        disconnected="visible"
        errors={serverErrors}
        fallback={
          listState === 'empty' && (
            <EmptyState
              illustration={filtered ? searchIllustration : notesIllustration}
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
            const shelf = findShelf(note);
            const canEdit = canEditShelf(shelf);
            const server = serverLookup.get(note.serverId);
            const title = noteTitle(note, t('notes.untitled'), 72);
            const hasTitle = Boolean(note.title?.trim());
            const showShelf = !isOwnPersonalShelf(shelf, server?.client.account?.id);

            return (
              <NoteCard key={`${note.serverId}:${note.id}`} style={{ width: cardWidth }}>
                <NoteContent
                  accessibilityRole="button"
                  onPress={() =>
                    openModal(
                      <NoteDetailsModal
                        note={note}
                        shelves={shelves}
                        shelf={shelf}
                        serverLabel={server?.label ?? t('connections.current')}
                        canEdit={canEdit}
                      />
                    )
                  }
                >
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
                  {(showShelf || servers.length > 1) && (
                    <WrappingRow>
                      {showShelf && <ShelfBadge shelf={shelf} label={shelf?.name ?? t('shelves.unknown')} />}
                      <ServerBadge serverId={note.serverId} />
                    </WrappingRow>
                  )}
                </NoteContent>
                <NoteFooter>
                  {note.color && <ColorSwatch style={{ backgroundColor: note.color }} aria-hidden />}
                  <ItemDetails>
                    <Text.Caption color={theme.colors.text.secondary}>
                      {t('notes.updatedAt', { value: date.format(new Date(note.updatedAt)) })}
                    </Text.Caption>
                  </ItemDetails>
                  {canEdit && (
                    <>
                      <IconButton
                        icon={Icon.Pencil}
                        accessibilityLabel={`${t('notes.edit')} · ${title}`}
                        onPress={() => openModal(<NoteEditorModal note={note} shelves={shelves} />)}
                      />
                      <IconButton
                        icon={Icon.Trash}
                        tone="error"
                        accessibilityLabel={`${t('notes.trash')} · ${title}`}
                        onPress={() => openModal(<NoteDeleteModal note={note} />)}
                      />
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
