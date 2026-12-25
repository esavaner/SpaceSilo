import { Button, EmptyState, Icon, LoadingState, Pagination, Text, theme, useModal } from '@repo/shared/native';
import trashIllustration from '@/assets/images/trash.png';
import searchIllustration from '@/assets/images/search.png';
import { toast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, type ScrollViewInstance, useWindowDimensions, View } from 'react-native';
import styled from 'styled-components/native';
import { BaseLayout } from '@/components/base-layout';
import { MenuAction, PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { FileRow, FileRows } from '@/components/FileList';
import { Section, WrappingRow } from '@/components/layout';
import { createGalleryItemResolver, galleryColumnCount } from '@/components/gallery/gallery-items';
import { gallerySources } from '@/components/gallery/gallery-sources';
import { GalleryGrid, type GalleryItem, type GalleryScrollMetrics } from '@/components/gallery/GalleryBrowserGrid';
import { GallerySourceBar } from '@/components/gallery/GallerySources';
import { galleryTileKey, groupGalleryItems } from '@/utils/gallery-feed-merge';
import { galleryDateFormatter, shortDateFormatter } from '@/utils/dates';
import { groupLabel } from '@/utils/group-transfers';
import { galleryPhotoSource, type MediaViewerSource } from '@/components/media/MediaViewer.types';
import { MediaViewer } from '@/components/media/MediaViewer';
import { TrashedNoteDetailsModal } from '@/components/modals/NoteDetails.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { ServerErrors } from '@/components/ServerErrors';
import { hasGroupAccess, requiredTrashAccess, type TrashAction } from '@repo/shared/common';
import { getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { useTrashSection } from '@/hooks/useTrashSection';
import { useTrashRowSelection } from '@/hooks/useFileSelection';
import { tApiErr } from '@/i18n/translate';
import { refreshDeviceMatches } from '@/lib/refresh-device-matches';
import { useServerContext } from '@/providers/ServerProvider';
import { invalidateTrash, mergeServerErrors, sortedGroupIds } from '@/utils/list-state';
import { trashKey, trashRequests, type TrashCount, type TrashEntry } from '@/utils/trash';

const TrashSection = styled(Section)`
  gap: ${theme.spacing[100]};
`;

const SectionHeading = styled(WrappingRow)`
  padding-bottom: ${theme.spacing[200]};
`;

export default function TrashPage() {
  const enabled = useIsFocused();
  const groups = useGroupList({ enabled });
  const { filteredServers } = useServerContext();
  const scope = JSON.stringify([
    filteredServers.map((server) => [server.id, server.client.account?.id]),
    groups.includedGroups.map(getGroupKey).sort(),
  ]);
  return <TrashContent key={scope} enabled={enabled} groupList={groups} />;
}

function TrashContent({ enabled, groupList }: { enabled: boolean; groupList: ReturnType<typeof useGroupList> }) {
  const { t, i18n } = useTranslation();
  const { openModal } = useModal();
  const client = useQueryClient();
  const { filteredServers, servers: allServers } = useServerContext();
  const {
    groups,
    includedGroups,
    findGroup,
    groupErrors,
    isGroupsFetching,
    isGroupIncluded,
    handleToggleIncludedGroup,
  } = groupList;
  const filtered = includedGroups.length < groups.length;
  const columns = galleryColumnCount(useWindowDimensions().width);
  const groupIds = sortedGroupIds(includedGroups);
  const photos = useTrashSection('photos', groupIds, enabled, columns * 2);
  const files = useTrashSection('files', groupIds, enabled);
  const notes = useTrashSection('notes', groupIds, enabled);
  const sections = [photos, files, notes];
  const titles = { photos: t('trash.photos'), files: t('nav.files'), notes: t('nav.notes') };
  const servers = new Map(filteredServers.map((server) => [server.id, server]));
  const [selected, setSelected] = useState(() => new Map<string, TrashEntry>());
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ items: MediaViewerSource[]; index: number } | null>(null);
  const [focusedTile, setFocusedTile] = useState<string | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const scrollMetrics = useRef<GalleryScrollMetrics>({ contentHeight: 0, offsetY: 0, viewportHeight: 0 });
  const counts = sections.flatMap((section) => section.counts);
  const loading = isGroupsFetching || sections.some((section) => section.isLoading);
  const refreshing = isGroupsFetching || sections.some((section) => section.isFetching);
  const errors = mergeServerErrors(groupErrors, ...sections.map((section) => section.errors));
  const canAct = (entry: TrashCount | TrashEntry, action: TrashAction = 'restore') => {
    const group = findGroup(entry);
    return (
      !Platform.isTV &&
      !!group &&
      isGroupIncluded(group) &&
      hasGroupAccess(group.access, requiredTrashAccess(entry.kind, action))
    );
  };

  const run = async (action: TrashAction, targets: TrashEntry[] | TrashCount[] | TrashEntry) => {
    setPending(true);
    try {
      const tasks = trashRequests(action, Array.isArray(targets) ? targets : [targets]);
      const results = await Promise.all(
        tasks.map(async ({ serverId, ...request }) => {
          const server = servers.get(serverId)!;
          const accountId = server.client.account?.id;
          try {
            const result = await server.client.trash.change(request);
            if (result.renamed) toast.info('restoredWithNewName', t('trash.renamed', { server: server.label }));
            return result.count;
          } catch (error) {
            toast.error('trashFailed', t('trash.failed', { server: server.label, reason: tApiErr(t, error) }));
            return 0;
          } finally {
            if (request.kind === 'photo')
              refreshDeviceMatches(t, serverId, accountId, request.ids === 'all' ? 'trash' : request.ids);
          }
        })
      );
      const count = results.reduce((sum, result) => sum + result, 0);
      if (count)
        toast.success(
          action === 'restore' ? 'restoredFromTrash' : 'permanentlyDeleted',
          t(action === 'restore' ? 'trash.restored' : 'trash.purged', { count })
        );
      if (Array.isArray(targets)) setSelected(new Map());
      else if (count)
        setSelected((current) => {
          const next = new Map(current);
          next.delete(trashKey(targets));
          return next;
        });

      // A response can be lost after a change, so refresh all attempted scopes.
      await invalidateTrash(client, ...tasks);
    } finally {
      setPending(false);
    }
  };

  const confirmPurge = (targets: TrashEntry[] | TrashCount[], message: string) =>
    openModal(
      <ConfirmModal
        title={t('trash.delete')}
        message={message}
        confirmLabel={t('trash.delete')}
        destructive
        onConfirm={() => run('purge', targets)}
      />
    );
  const entries = new Map(
    sections.flatMap(({ items, isLoading }) => (isLoading ? [] : items.map((item) => [trashKey(item), item] as const)))
  );
  const select = (keys: string[], intent?: 'add') => {
    if (pending) return;
    setSelected((current) => {
      // Keep items from other pages, even if a sweep doubles back over an existing selection.
      const next = new Map(current);
      for (const key of keys) {
        const item = entries.get(key);
        if (!item || !canAct(item)) continue;
        if (intent === 'add' || !next.delete(key)) next.set(key, item);
      }
      return next;
    });
  };
  const fileSelection = useTrashRowSelection(scroller, files, pending, select);
  const noteSelection = useTrashRowSelection(scroller, notes, pending, select);
  const hydrate = createGalleryItemResolver(filteredServers);
  const formatGroup = useMemo(() => galleryDateFormatter('day', i18n.language), [i18n.language]);
  const date = useMemo(() => shortDateFormatter(i18n.language), [i18n.language]);
  const galleryItems = photos.items.flatMap((entry) => {
    const tile = entry.gallery && hydrate(entry.gallery, entry.serverId);
    if (!tile) return [];
    return [
      {
        ...tile,
        deletedAt: entry.deletedAt,
        expiryLabel: entry.expiresAt ? t('expires', { date: date.format(new Date(entry.expiresAt)) }) : undefined,
        selectable: canAct(entry) && !photos.isLoading && !pending,
      },
    ];
  });
  const galleryGroups = groupGalleryItems(galleryItems, formatGroup, (item) => item.deletedAt);
  const { sources, visible, showSources, showSourceMarks } = gallerySources(filteredServers, groups, galleryItems);
  const toggleTile = (tile: GalleryItem, intent?: 'add') => select([galleryTileKey(tile)], intent);
  const open = (key: string) => {
    const item = entries.get(key);
    if (!item) return;
    if (item.kind === 'note') {
      const server = servers.get(item.serverId);
      if (server)
        openModal(<TrashedNoteDetailsModal server={server} noteId={item.id} groups={groups} group={findGroup(item)} />);
    } else if (item.kind === 'file') {
      const rows = files.items.filter((file) => !file.isDirectory);
      const index = rows.indexOf(item);
      const items = rows.map(({ serverId, groupId, name, id }) => ({
        kind: 'file' as const,
        serverId,
        groupId,
        fileUri: name,
        trashId: id,
      }));
      if (index >= 0) setPreview({ items, index });
    } else {
      const rows = galleryItems.filter((tile) => tile.type === 'photo');
      const index = rows.findIndex((tile) => galleryTileKey(tile) === key);
      if (index >= 0) setPreview({ items: rows.map(galleryPhotoSource), index });
    }
  };
  const actions = (selection?: TrashEntry[]) => {
    const restore = selection ?? counts.filter((entry) => canAct(entry));
    const purge = selection ?? counts.filter((entry) => canAct(entry, 'purge'));
    if (!restore.length && !purge.length) return null;
    return (
      <PageOptionsDropdown kind="actions" label={t('actions')} disabled={pending || (!selection && loading)}>
        {({ closeAndRun }) => (
          <>
            {restore.length > 0 && (
              <MenuAction
                icon={Icon.Undo2}
                label={t(selection ? 'trash.restoreSelected' : 'trash.restoreAll')}
                disabled={selection?.some((entry) => !canAct(entry))}
                onPress={() => closeAndRun(() => void run('restore', restore))}
              />
            )}
            {purge.length > 0 && (
              <MenuAction
                icon={Icon.Trash}
                destructive
                label={t(selection ? 'trash.delete' : 'trash.deleteAll')}
                disabled={selection?.some((entry) => !canAct(entry, 'purge'))}
                onPress={() =>
                  closeAndRun(() => confirmPurge(purge, t(selection ? 'trash.confirmSelection' : 'trash.confirmAll')))
                }
              />
            )}
          </>
        )}
      </PageOptionsDropdown>
    );
  };

  return (
    <BaseLayout
      scrollerRef={scroller}
      onLayout={({ nativeEvent }) => {
        scrollMetrics.current.viewportHeight = nativeEvent.layout.height;
      }}
      onContentSizeChange={(_, height) => {
        scrollMetrics.current.contentHeight = height;
      }}
      onScroll={({ nativeEvent }) => {
        scrollMetrics.current.offsetY = nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={16}
      refresh={{ page: 'trash' }}
      refreshing={refreshing}
      title={t('nav.trash')}
      active={!preview}
      options={
        <PageOptionsDropdown
          label={t('nav.filters')}
          groupFilter={{ groups, servers: filteredServers, isGroupIncluded, handleToggleIncludedGroup }}
        />
      }
      action={actions()}
      selection={
        selected.size
          ? {
              label: t('selected', { itemCount: selected.size }),
              onClear: () => setSelected(new Map()),
              actions: actions([...selected.values()]),
            }
          : undefined
      }
    >
      <ServerErrors
        disconnected="visible"
        errors={errors}
        fallback={
          !counts.length &&
          !refreshing && (
            <EmptyState
              illustration={filtered ? searchIllustration : trashIllustration}
              title={t(filtered ? 'trash.noMatches' : 'trash.empty')}
              action={
                filtered && (
                  <Button variant="tertiary" onPress={groupList.resetGroupFilter}>
                    {t('reset')}
                  </Button>
                )
              }
            />
          )
        }
      />
      {sections.map(({ section, items, counts, pagination, total, isLoading }) => {
        if (!total) return null;
        const selection = section === 'files' ? fileSelection : noteSelection;
        const restoreScope = counts.filter((entry) => canAct(entry));
        const purgeScope = counts.filter((entry) => canAct(entry, 'purge'));
        return (
          <TrashSection key={section}>
            <SectionHeading>
              <Text.H3>
                {titles[section]} ({total})
              </Text.H3>
              <WrappingRow style={{ marginLeft: 'auto', maxWidth: '100%' }}>
                <Pagination
                  {...pagination}
                  variant="simple"
                  jumper
                  labels={{
                    previous: t('pagination.previous'),
                    next: t('pagination.next'),
                    jump: t('pagination.jump'),
                  }}
                />
                {!selected.size && restoreScope.length > 0 && (
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={pending || isLoading}
                    onPress={() => run('restore', restoreScope)}
                  >
                    {t('trash.restoreSection')}
                  </Button>
                )}
                {!selected.size && purgeScope.length > 0 && (
                  <Button
                    variant="destructive"
                    size="small"
                    disabled={pending || isLoading}
                    onPress={() => confirmPurge(purgeScope, t('trash.confirmSection', { section: titles[section] }))}
                  >
                    {t('trash.deleteSection')}
                  </Button>
                )}
              </WrappingRow>
            </SectionHeading>
            {section === 'photos' && showSources && <GallerySourceBar visible={visible} />}
            {section === 'photos' ? (
              <GalleryGrid
                galleryGroups={galleryGroups}
                sources={sources}
                showSourceMarks={showSourceMarks}
                columnCount={columns}
                selectedItemKeys={selected}
                isSelectionMode={selected.size > 0}
                scrollViewRef={scroller}
                scrollMetricsRef={scrollMetrics}
                onScrollToOffset={(y) => scroller.current?.scrollTo({ y, animated: false })}
                onOpenAlbum={toggleTile}
                onSelectPhoto={open}
                onToggleItemSelection={toggleTile}
                onItemFocus={setFocusedTile}
                preferredItemKey={preview ? null : focusedTile}
              />
            ) : (
              <FileRows selection={selection}>
                <View>
                  {items.map((item, index) => {
                    const key = trashKey(item);
                    const group = findGroup(item);
                    const editable = canAct(item);
                    return (
                      <FileRow
                        key={key}
                        item={item}
                        index={index}
                        group={group}
                        source={group ? groupLabel(group, groups, allServers) : t('groups.unknown')}
                        dateFormatter={date}
                        selection={selection}
                        selected={selected.has(key)}
                        disabled={pending || isLoading}
                        onRestore={editable ? () => void run('restore', item) : undefined}
                        onOpen={!item.isDirectory && (!selected.size || !editable) ? () => open(key) : undefined}
                      />
                    );
                  })}
                </View>
              </FileRows>
            )}
          </TrashSection>
        );
      })}
      {loading && <LoadingState label={t('loading')} />}
      {preview && (
        <MediaViewer
          presentation="modal"
          items={preview.items}
          index={preview.index}
          onClose={() => setPreview(null)}
          onIndexChange={(index) => setPreview((current) => current && { ...current, index })}
        />
      )}
    </BaseLayout>
  );
}
