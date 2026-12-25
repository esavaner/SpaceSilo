import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  LoadingState,
  Pagination,
  Text,
  theme,
  useModal,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, type ScrollViewInstance, useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { BaseLayout } from '@/components/base-layout';
import { MenuAction, PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { GroupBadge } from '@/components/GroupBadge';
import { ItemDetails, Row, Section, WrappingRow } from '@/components/layout';
import { createGalleryItemResolver, galleryColumnCount } from '@/components/gallery/gallery-items';
import { gallerySources } from '@/components/gallery/gallery-sources';
import { GalleryGrid, type GalleryItem, type GalleryScrollMetrics } from '@/components/gallery/GalleryBrowserGrid';
import { GallerySourceBar } from '@/components/gallery/GallerySources';
import { groupGalleryItems } from '@/utils/gallery-feed-merge';
import { galleryDateFormatter, shortDateFormatter } from '@/utils/dates';
import { groupLabel } from '@/utils/group-transfers';
import type { MediaViewerSource } from '@/components/media/MediaViewer.types';
import { MediaViewer } from '@/components/media/MediaViewer';
import { TrashedNoteDetailsModal } from '@/components/modals/NoteDetails.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { ServerBadge } from '@/components/ServerBadge';
import { ServerErrors } from '@/components/ServerErrors';
import { hasGroupAccess, requiredTrashAccess, type TrashActionRequest } from '@repo/shared/common';
import { getGroupKey, useGroupList } from '@/hooks/useGroupList';
import { useTrashSection } from '@/hooks/useTrashSection';
import { tApiErr } from '@/i18n/translate';
import { publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { invalidateDeviceMediaMatches } from '@/lib/device-media-store';
import { useServerContext } from '@/providers/ServerProvider';
import { mergeServerErrors } from '@/utils/list-state';
import {
  trashKey,
  trashRefreshKeys,
  trashRequests,
  trashViewer,
  type TrashCount,
  type TrashEntry,
} from '@/utils/trash';

const tileKey = (tile: GalleryItem) => {
  if (tile.type === 'device-photo') return tile.id;
  return trashKey({ serverId: tile.serverId, kind: tile.type, id: tile.id });
};

const TrashSection = styled(Section)`
  gap: ${theme.spacing[100]};
`;

const SectionHeading = styled(WrappingRow)`
  padding-bottom: ${theme.spacing[200]};
`;

const ItemRow = styled(Row)<{ $selected: boolean }>`
  padding: ${theme.spacing[200]} 0;
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.stronger : 'transparent')};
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
  const { filteredServers } = useServerContext();
  const { groups, includedGroups, groupErrors, isGroupsFetching, isGroupIncluded, handleToggleIncludedGroup } =
    groupList;
  const filtered = includedGroups.length < groups.length;
  const columns = galleryColumnCount(useWindowDimensions().width);
  const photos = useTrashSection('photos', includedGroups, enabled, columns * 2);
  const files = useTrashSection('files', includedGroups, enabled);
  const notes = useTrashSection('notes', includedGroups, enabled);
  const sections = [photos, files, notes];
  const titles = { photos: t('trash.photos'), files: t('nav.files'), notes: t('nav.notes') };
  const servers = new Map(filteredServers.map((server) => [server.id, server]));
  const groupMap = new Map(includedGroups.map((group) => [getGroupKey(group), group]));
  const [selected, setSelected] = useState<TrashEntry[]>([]);
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ items: MediaViewerSource[]; index: number } | null>(null);
  const [focusedTile, setFocusedTile] = useState<string | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const scrollMetrics = useRef<GalleryScrollMetrics>({ contentHeight: 0, offsetY: 0, viewportHeight: 0 });
  const counts = sections.flatMap((section) => section.counts);
  const refreshing = isGroupsFetching || sections.some((section) => section.isFetching);
  const errors = mergeServerErrors(groupErrors, ...sections.map((section) => section.errors));
  const canAct = (entry: TrashCount | TrashEntry, action: TrashActionRequest['action'] = 'restore') => {
    const group = groupMap.get(getGroupKey(entry));
    return !Platform.isTV && !!group && hasGroupAccess(group.access, requiredTrashAccess(entry.kind, action));
  };

  const run = async (action: TrashActionRequest['action'], targets: TrashEntry[] | TrashCount[]) => {
    setPending(true);
    try {
      const tasks = trashRequests(action, targets);
      const results = await Promise.all(
        tasks.map(async ({ serverId, ...request }) => {
          const server = servers.get(serverId)!;
          try {
            const result = await server.client.trash.change(request);
            if (result.renamed) toast.info('restoredWithNewName', t('trash.renamed', { server: server.label }));
            return result.count;
          } catch (error) {
            toast.error('trashFailed', t('trash.failed', { server: server.label, reason: tApiErr(t, error) }));
            return 0;
          } finally {
            const accountId = server.client.account?.id;
            if (request.kind === 'photo' && accountId) {
              void invalidateDeviceMediaMatches(serverId, accountId, request.ids === 'all' ? 'trash' : request.ids)
                .then((ids) => publishDeviceMediaStatuses({ serverId, accountId }, ids))
                .catch(() => toast.error('phoneCheckFailed', t('phone.checkFailed')));
            }
          }
        })
      );
      const count = results.reduce((sum, result) => sum + result, 0);
      if (count)
        toast.success(
          action === 'restore' ? 'restoredFromTrash' : 'permanentlyDeleted',
          t(action === 'restore' ? 'trash.restored' : 'trash.purged', { count })
        );
      setSelected([]);

      await Promise.all(trashRefreshKeys(tasks).map((queryKey) => client.invalidateQueries({ queryKey })));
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
  const restorable = counts.filter((entry) => canAct(entry));
  const deletable = counts.filter((entry) => canAct(entry, 'purge'));
  const selectedKeys = new Set(selected.map(trashKey));
  const toggle = (item: TrashEntry) => {
    if (!canAct(item) || pending) return;
    const key = trashKey(item);
    setSelected((current) =>
      current.some((entry) => trashKey(entry) === key)
        ? current.filter((entry) => trashKey(entry) !== key)
        : [...current, item]
    );
  };
  const hydrate = createGalleryItemResolver(filteredServers);
  const galleryItems = photos.items.map((entry) => ({
    ...entry,
    createdAt: entry.deletedAt,
    tile: entry.gallery && hydrate(entry.gallery, entry.serverId),
  }));
  const galleryEntries = new Map(galleryItems.map((item) => [trashKey(item), item]));
  const formatGroup = useMemo(() => galleryDateFormatter('day', i18n.language), [i18n.language]);
  const date = useMemo(() => shortDateFormatter(i18n.language), [i18n.language]);
  const time = useMemo(() => new Intl.DateTimeFormat(i18n.language, { timeStyle: 'medium' }), [i18n.language]);
  const galleryGroups = groupGalleryItems(galleryItems, formatGroup).map((group) => ({
    ...group,
    items: group.items.flatMap((entry) => {
      if (!entry.tile) return [];
      return [
        {
          ...entry.tile,
          expiryLabel: entry.expiresAt ? t('expires', { date: date.format(new Date(entry.expiresAt)) }) : undefined,
          selectable: canAct(entry) && !photos.isLoading && !pending,
        },
      ];
    }),
  }));
  const { sources, visible, showSources, showSourceMarks } = gallerySources(
    filteredServers,
    groups,
    galleryGroups.flatMap((group) => group.items)
  );
  const toggleTile = (tile: GalleryItem) => {
    const entry = galleryEntries.get(tileKey(tile));
    if (entry && !photos.isLoading) toggle(entry);
  };
  const actionsEnabled = !pending && !isGroupsFetching && !sections.some((section) => section.isLoading);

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
      action={
        !!(restorable.length || deletable.length) && (
          <PageOptionsDropdown kind="actions" label={t('actions')} disabled={!actionsEnabled}>
            {({ closeAndRun }) => (
              <>
                {restorable.length > 0 && (
                  <MenuAction
                    icon={Icon.Undo2}
                    label={t('trash.restoreAll')}
                    onPress={() => closeAndRun(() => void run('restore', restorable))}
                  />
                )}
                {deletable.length > 0 && (
                  <MenuAction
                    icon={Icon.Trash}
                    destructive
                    label={t('trash.deleteAll')}
                    onPress={() => closeAndRun(() => confirmPurge(deletable, t('trash.confirmAll')))}
                  />
                )}
              </>
            )}
          </PageOptionsDropdown>
        )
      }
      selection={
        selected.length
          ? {
              label: t('selected', { itemCount: selected.length }),
              onClear: () => setSelected([]),
              actions: (
                <PageOptionsDropdown kind="actions" label={t('actions')} disabled={pending}>
                  {({ closeAndRun }) => (
                    <>
                      <MenuAction
                        icon={Icon.Undo2}
                        label={t('trash.restoreSelected')}
                        disabled={!selected.every((item) => canAct(item))}
                        onPress={() => closeAndRun(() => void run('restore', selected))}
                      />
                      <MenuAction
                        icon={Icon.Trash}
                        destructive
                        label={t('trash.delete')}
                        disabled={!selected.every((item) => canAct(item, 'purge'))}
                        onPress={() => closeAndRun(() => confirmPurge(selected, t('trash.confirmSelection')))}
                      />
                    </>
                  )}
                </PageOptionsDropdown>
              ),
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
                {!selected.length && restoreScope.length > 0 && (
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={pending || isLoading}
                    onPress={() => run('restore', restoreScope)}
                  >
                    {t('trash.restoreSection')}
                  </Button>
                )}
                {!selected.length && purgeScope.length > 0 && (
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
                getItemKey={tileKey}
                selectedItemKeys={selectedKeys}
                isSelectionMode={selected.length > 0}
                scrollViewRef={scroller}
                scrollMetricsRef={scrollMetrics}
                onScrollToOffset={(y) => scroller.current?.scrollTo({ y, animated: false })}
                onOpenAlbum={toggleTile}
                onSelectPhoto={(key) => {
                  const entry = galleryEntries.get(key);
                  if (entry && !isLoading) setPreview(trashViewer(galleryItems, entry));
                }}
                onToggleItemSelection={toggleTile}
                onItemFocus={setFocusedTile}
                preferredItemKey={preview ? null : focusedTile}
              />
            ) : (
              items.map((item) => {
                const key = trashKey(item);
                const checked = selectedKeys.has(key);
                const editable = canAct(item);
                const group = groupMap.get(getGroupKey(item));
                const groupName = group ? groupLabel(group, groups) : t('groups.unknown');
                const separator = item.kind === 'file' ? item.name.lastIndexOf('/') : -1;
                const name = item.name.slice(separator + 1);
                const folder = separator < 0 ? '/' : '/' + item.name.slice(0, separator);
                const deletedAt = new Date(item.deletedAt);
                const deletedDate = date.format(deletedAt);
                const deletedTime = time.format(deletedAt);
                const label = [item.name, groupName, servers.get(item.serverId)?.label, deletedDate, deletedTime].join(
                  ', '
                );
                const previewable = item.kind === 'note' || (item.kind === 'file' && !item.isDirectory);
                const showPreview = previewable && (!selected.length || !editable);
                return (
                  <ItemRow key={key} $selected={checked}>
                    {editable && (
                      <Checkbox
                        label={label}
                        hideLabel
                        checked={checked}
                        disabled={pending || isLoading}
                        onValueChange={() => toggle(item)}
                      />
                    )}
                    {item.isDirectory ? <Icon.Folder size={22} /> : <Icon.FileText size={22} />}
                    <Pressable
                      style={{ flex: 1, minWidth: 0 }}
                      disabled={pending || isLoading || (!editable && !previewable)}
                      accessibilityRole="button"
                      accessibilityLabel={showPreview ? t('trash.preview', { name: label }) : label}
                      onPress={() => {
                        if (!showPreview) return toggle(item);
                        if (item.kind !== 'note') return setPreview(trashViewer(items, item));
                        const server = servers.get(item.serverId);
                        if (!server) return;
                        openModal(
                          <TrashedNoteDetailsModal server={server} noteId={item.id} groups={groups} group={group} />
                        );
                      }}
                    >
                      <Row>
                        <ItemDetails>
                          <Text.M weight={600} numberOfLines={2}>
                            {name}
                          </Text.M>
                          <WrappingRow>
                            <GroupBadge group={group} label={groupName} />
                            <ServerBadge serverId={item.serverId} />
                            {item.kind === 'file' && (
                              <Text.Caption color={theme.colors.text.secondary} style={{ maxWidth: '100%' }}>
                                {folder}
                              </Text.Caption>
                            )}
                          </WrappingRow>
                        </ItemDetails>
                        <Text.Caption
                          color={theme.colors.text.secondary}
                          style={{ textAlign: 'right', maxWidth: '40%' }}
                        >
                          {deletedDate}
                          {'\n'}
                          {deletedTime}
                        </Text.Caption>
                      </Row>
                    </Pressable>
                  </ItemRow>
                );
              })
            )}
          </TrashSection>
        );
      })}
      {(isGroupsFetching || sections.some((section) => section.isLoading)) && <LoadingState label={t('loading')} />}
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
