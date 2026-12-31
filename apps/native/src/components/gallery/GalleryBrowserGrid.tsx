import { isTV } from '@/tv';
import { GALLERY_PAGE_SIZE, type DeviceMediaStatus, type GalleryImageResponse } from '@repo/shared/common';
import { Badge, Button, Icon, preferredTVFocus, Text, theme, useThemeColors } from '@repo/shared/native';
import { PhoneImage, phoneImageKey, RemoteThumbnail, useThumbnailSource } from './GalleryImage';
import {
  createContext,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, I18nManager, Platform, View, type ViewInstance, type ScrollViewInstance } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import styled, { css } from 'styled-components/native';
import { ServerBadge } from '@/components/ServerBadge';
import { getShelfKey } from '@/hooks/useShelfList';
import { createSelectionScrollDelta, guardWebDrag, HOLD_MS } from '@/hooks/selection-drag';
import type { GallerySource } from './gallery-sources';
import { SourceMark } from './SourceMark';
import { type DeviceMediaItem } from '@/lib/device-media-library';
import { formatAlbumCounts } from '@/utils/gallery-actions';
import { formatDuration } from '@/utils/common';
import { galleryTileKey, sameGalleryTileProps } from '@/utils/gallery-feed-merge';
import type { GalleryTimeline, TimelinePosition } from '@/utils/gallery-timeline';
import type { GalleryScrubberHandle } from './GalleryScrubber';
import {
  galleryDatePosition,
  galleryGroupAt,
  galleryPositionAt,
  galleryTileLocation,
  getAnchoredGalleryOffset,
  getGalleryAnchor,
  getGalleryRowWindow,
  getGalleryTilePosition,
  getVisibleDeviceIds,
  layoutGalleryGroups,
  type GalleryLayout,
} from '@/utils/gallery-window';
import type { DeviceMediaGalleryBadgeStatus } from '@/utils/device-media-status';

const IMAGE_RADIUS = theme.radius[100];
const SPACING = '1px';
const SelectionMode = createContext(false);

const ServerBadgeOverlay = styled.View`
  position: absolute;
  top: ${theme.spacing[100]};
  left: ${theme.spacing[100]};
  z-index: ${theme.zIndex.base};
  align-items: center;
`;

const PhotoFooter = styled.View`
  position: absolute;
  bottom: ${theme.spacing[100]};
  right: ${theme.spacing[100]};
  left: ${theme.spacing[100]};
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: ${theme.spacing[50]};
`;

const CaptionLine = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

const TileFrame = styled.View`
  position: relative;
  aspect-ratio: 1;
`;

const Tile = styled.Pressable<{
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}>`
  overflow: hidden;
  flex: 1;
  border-radius: ${IMAGE_RADIUS};
  background-color: ${theme.colors.surface.medium};
  margin: ${SPACING};

  &:focus-visible {
    outline: none;
  }
`;

// Draw outside the Pressable's content box so neither state affects the crop.
const TileOutline = styled.View`
  position: absolute;
  inset: ${SPACING};
  border-radius: ${IMAGE_RADIUS};
  border-width: 3px;
  border-color: ${theme.colors.primary.default};
`;

const FocusRing = styled(TileOutline)`
  border-width: ${theme.borderWeight[50]};
  border-color: ${theme.colors.overlay};
`;

const FocusBand = styled.View`
  flex: 1;
  border-width: 3px;
  border-color: ${theme.colors.text.light};
`;

const FocusInner = styled.View`
  flex: 1;
  border-width: ${theme.borderWeight[50]};
  border-color: ${theme.colors.overlay};
`;

const TileCenter = styled.View`
  position: absolute;
  inset: 0;
  align-items: center;
  justify-content: center;
`;

const EmptyTile = styled(TileCenter)`
  background-color: ${theme.colors.surface.stronger};
`;

const TileStatus = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[50]};
  padding: ${theme.spacing[100]};
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.weak};
  position: absolute;
  top: ${theme.spacing[50]};
  right: ${theme.spacing[50]};
  z-index: ${theme.zIndex.raised};
`;

const circle = css`
  position: absolute;
  top: ${theme.spacing[200]};
  left: ${theme.spacing[200]};
  z-index: ${theme.zIndex.raised};
  width: ${theme.spacing[800]};
  height: ${theme.spacing[800]};
  align-items: center;
  justify-content: center;
  border-radius: ${theme.radius.full};
  border-width: 2px;
  background-color: rgba(0, 0, 0, 0.4);
  border-color: ${theme.colors.text.light};
`;

const EmptyCircle = styled.View`
  ${circle}
`;

const SelectionButton = styled.Pressable<{ $selected: boolean }>`
  ${circle}
  ${({ $selected }) =>
    $selected &&
    css`
      background-color: ${theme.colors.primary.default};
      border-color: ${theme.colors.primary.default};
    `}
`;

const AlbumCaption = styled.View`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[200]};
  background-color: ${theme.colors.overlay};
`;

const Groups = styled.View`
  gap: ${theme.spacing[400]};
`;

const GroupHeading = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
`;

const Grid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
`;

// The recorded Android reversal spanned 20 rows. Keep four more in reserve
// without mounting images, badges or gestures outside the normal window.
const ANDROID_PLACEHOLDER_ROWS = 24;
type RowWindow = ReturnType<typeof getGalleryRowWindow>;

function useAndroidPlaceholders(enabled: boolean, columns: number, size: number) {
  const backgroundColor = useThemeColors().surface.medium;
  return useMemo(() => {
    if (!enabled || Platform.OS !== 'android' || !size) return null;
    const gap = parseFloat(SPACING);
    const side = size - 2 * gap;
    // Reuse the same cells above and below the window, including across dates.
    const cells = Array.from({ length: ANDROID_PLACEHOLDER_ROWS * columns }, (_, index) => (
      <View
        key={index}
        style={{
          position: 'absolute',
          start: (index % columns) * size + gap,
          top: Math.floor(index / columns) * size + gap,
          width: side,
          height: side,
          borderRadius: parseFloat(IMAGE_RADIUS),
          backgroundColor,
        }}
      />
    ));
    const block = (top: number, height: number, first: number, end: number) =>
      height > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            start: 0,
            top,
            width: '100%',
            height,
            overflow: 'hidden',
          }}
        >
          {cells.slice(first, end)}
        </View>
      ) : null;
    return function renderPlaceholders(
      tiles: RowWindow,
      bounds: RowWindow,
      itemCount: number,
      previous: RowWindow | null,
      tail: number
    ) {
      const rows = (start: number, end: number) =>
        block(start * size, (end - start) * size, 0, Math.min(end * columns, itemCount) - start * columns);
      // Complete a partial last row before filling the reserved height below it.
      const tailTop = Math.floor(itemCount / columns) * size;
      const tailHeight = tiles.height - tailTop + tail;
      return (
        <>
          {rows(bounds.start, tiles.start)}
          {rows(tiles.end, bounds.end)}
          {/* A cross-day move can exceed the fling buffer before Android applies scrollTo. */}
          {previous && rows(previous.start, Math.min(previous.end, bounds.start))}
          {previous && rows(Math.max(previous.start, bounds.end), previous.end)}
          {tail > 0 && block(tailTop, tailHeight, itemCount % columns, Math.ceil(tailHeight / size) * columns)}
        </>
      );
    };
  }, [backgroundColor, columns, enabled, size]);
}

type HydratedGalleryBase = GalleryImageResponse & {
  selectable?: boolean;
  serverId: string;
  accountId?: string;
  baseUrl: string;
  label: string;
  headers?: Record<string, string>;
};

export type GalleryPhotoItem = HydratedGalleryBase & {
  type: 'photo';
  expiryLabel?: string;
  imagePath: string;
  previewPath: string;
  badgeStatus?: DeviceMediaGalleryBadgeStatus;
  deviceId?: string;
  personalStatus?: DeviceMediaStatus;
  deviceItem?: DeviceMediaItem;
};

export type GalleryDevicePhotoItem = {
  type: 'device-photo';
  id: string;
  serverId: 'device';
  label: string;
  capturedAt: Date | null;
  createdAt: Date;
  badgeStatus?: DeviceMediaGalleryBadgeStatus;
  previous?: DeviceMediaStatus;
  deviceItem: DeviceMediaItem;
  backupThumbnail?: { serverId: string; accountId: string; uri: string; authorization: string };
};

export type GalleryAlbumItem = HydratedGalleryBase & {
  type: 'album';
  name: string;
  syncMapped?: boolean;
};

export type GalleryItem = GalleryPhotoItem | GalleryDevicePhotoItem | GalleryAlbumItem;

type GalleryGroup = {
  key: string;
  label: string;
  items: GalleryItem[];
};

export type GalleryScrollMetrics = {
  contentHeight: number;
  offsetY: number;
  beforeScrollY?: number;
  viewportHeight: number;
};

export type GalleryGridHandle = {
  updateViewport: (scrolling?: boolean) => void;
  setScrubbing: (active: boolean) => void;
  revealPhoto: (photo: GalleryPhotoItem | GalleryDevicePhotoItem) => void;
};

type DragPoint = {
  x: number;
  y: number;
};

type SelectionDrag = {
  sourceKey: string;
  source: GalleryItem;
  cursor: GalleryItem | TimelinePosition;
  pending: Set<string>;
  startPoint: DragPoint;
  lastPoint?: DragPoint;
  targetScrollY: number;
  root?: DragPoint & { offsetY: number };
  viewport?: { top: number; bottom: number };
  visitedKeys: Set<string>;
  frameId?: number;
  restoreWebSelection?: () => void;
};

function guardGalleryDrag(cancel: () => void) {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  const controller = new AbortController();
  const { signal } = controller;
  const previous = document.body.style.userSelect;
  document.body.style.userSelect = 'none';
  window.getSelection()?.removeAllRanges();
  guardWebDrag(signal, cancel);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState !== 'visible') cancel();
    },
    { signal }
  );
  return () => {
    controller.abort();
    document.body.style.userSelect = previous;
  };
}

function useSupportsHoverSelection() {
  const [query] = useState(() =>
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? window.matchMedia('(hover: hover) and (pointer: fine)')
      : null
  );
  const [matches, setMatches] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const update = () => setMatches(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function backupBadge(status: DeviceMediaGalleryBadgeStatus | undefined, colors: ReturnType<typeof useThemeColors>) {
  if (!status) return [] as const;
  if (status === 'on-server') return [Icon.Cloud, colors.text.success] as const;
  if (status === 'moved') return [Icon.Users, colors.text.default] as const;
  if (status === 'local-only') return [Icon.Smartphone, colors.text.muted] as const;
  if (status === 'stale') return [Icon.CloudOff, colors.text.warning] as const;
  return [Icon.CloudAlert, colors.error.default] as const;
}

export function useGalleryThumbnail(item: GalleryItem, compact = false) {
  const device = item.type === 'album' ? undefined : item.deviceItem;
  const server = item.type === 'device-photo' ? undefined : item;
  const backup = item.type === 'device-photo' ? item.backupThumbnail : undefined;
  const remote = useThumbnailSource(server, backup);
  const local = device?.uri ? phoneImageKey(device) : undefined;
  // A late error only applies to its request. Never pass server headers to the device provider.
  const [failedThumbnail, setFailedThumbnail] = useState<typeof remote>();
  const [failedLocal, setFailedLocal] = useState<typeof local>();
  const showLocal = local && local !== failedLocal;
  const showRemote = remote && remote !== failedThumbnail;
  const failed = !showLocal && !showRemote && (remote || local);
  const retry =
    failed && Platform.OS !== 'web' && !Platform.isTV && item.type !== 'album'
      ? () => {
          setFailedLocal(undefined);
          setFailedThumbnail(undefined);
        }
      : undefined;
  const image =
    showLocal && device ? (
      <PhoneImage key={local} item={device} onError={() => setFailedLocal(local)} />
    ) : showRemote ? (
      <RemoteThumbnail
        key={remote.cacheKey}
        source={remote}
        thumbHash={server?.thumbHash}
        versioned={Boolean(server?.thumbnailVersion ?? server?.contentVersion)}
        onError={() => setFailedThumbnail(remote)}
      />
    ) : server?.thumbnailPending ? null : (
      <EmptyTile style={item.type === 'album' && !compact ? { paddingBottom: 52 } : undefined}>
        {item.type === 'album' ? <Icon.Folder size={36} aria-hidden /> : <Icon.FileText size={36} aria-hidden />}
      </EmptyTile>
    );
  return { image, retry };
}

function GalleryTileContent({
  item,
  itemKey,
  sourceLabel,
  sourceMark,
  supportsHoverSelection,
  sourceColor,
  columnCount,
  pinned,
  isSelected: selected,
  selectionModeRef,
  onOpenAlbum,
  onSelectPhoto,
  onToggleItemSelection,
  onRegisterTile,
  onSelectionDragStart,
  onSelectionDragMove,
  onSelectionDragEnd,
  onItemFocus,
  preferred,
}: {
  item: GalleryItem;
  itemKey: string;
  sourceLabel?: string;
  sourceMark?: string;
  supportsHoverSelection: boolean;
  sourceColor?: string | null;
  columnCount: number;
  pinned?: { top: number; start: number };
  isSelected: boolean;
  selectionModeRef: RefObject<boolean>;
  onOpenAlbum: (item: GalleryAlbumItem) => void;
  onSelectPhoto: (key: string) => void;
  onToggleItemSelection: (item: GalleryItem) => void;
  onRegisterTile: (itemKey: string, tile: ViewInstance | null) => void;
  onSelectionDragStart: (item: GalleryItem, itemKey: string, point: DragPoint) => void;
  onSelectionDragMove: (itemKey: string, point: DragPoint) => void;
  onSelectionDragEnd: (itemKey: string) => void;
  onItemFocus: (itemKey: string) => void;
  preferred: boolean;
}) {
  const isDevicePhoto = item.type === 'device-photo';
  const expiryLabel = item.type === 'photo' ? item.expiryLabel : undefined;
  const [isSelected, showSelection] = useOptimistic(selected);
  const { image, retry } = useGalleryThumbnail(item);
  const isSelectable = !isTV() && (isDevicePhoto || item.selectable !== false);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const backupStatus = item.type === 'album' ? undefined : item.badgeStatus;

  const { t } = useTranslation();
  const colors = useThemeColors();
  const photoLabel = isDevicePhoto ? item.deviceItem.filename : item.name;
  const origin = isDevicePhoto ? item.label : (sourceLabel ?? [item.label, item.shelfName].join(' / '));
  const showOrigin = sourceMark && (hovered || (focused && (isTV() || supportsHoverSelection)));
  const mark = sourceMark && <SourceMark mark={sourceMark} color={sourceColor} />;
  const badgeLabel =
    backupStatus === 'stale' && isDevicePhoto && item.previous
      ? t('phone.staleStatus', { status: t(`phone.status.${item.previous}`) })
      : backupStatus
        ? t(`phone.status.${backupStatus}`)
        : undefined;
  const [BadgeIcon, badgeColor] = backupBadge(backupStatus, colors);
  const hasSidecar = item.type === 'photo' && (item.sidecarCount ?? 0) > 0;
  const mappedAlbum = item.type === 'album' && item.syncMapped;
  const itemRef = useRef(item);
  const suppressPressRef = useRef(false);
  itemRef.current = item;

  useEffect(() => () => onSelectionDragEnd(itemKey), [itemKey, onSelectionDragEnd]);
  const register = useCallback((tile: ViewInstance | null) => onRegisterTile(itemKey, tile), [itemKey, onRegisterTile]);

  const selectionGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(isSelectable)
        .runOnJS(true)
        .maxPointers(1)
        .activateAfterLongPress(HOLD_MS)
        .onStart((event) => {
          suppressPressRef.current = true;
          const point = { x: event.absoluteX, y: event.absoluteY };
          if (Platform.OS === 'web' || selectionModeRef.current) {
            onSelectionDragStart(itemRef.current, itemKey, point);
            return;
          }
          // Give the pressed tile its own urgent paint while the screen
          // prepares the selection toolbar and the other tiles' controls.
          startTransition(() => {
            showSelection(true);
            onSelectionDragStart(itemRef.current, itemKey, point);
          });
        })
        .onUpdate((event) => {
          onSelectionDragMove(itemKey, { x: event.absoluteX, y: event.absoluteY });
        })
        .onFinalize(() => {
          onSelectionDragEnd(itemKey);
        }),
    [
      isSelectable,
      itemKey,
      onSelectionDragEnd,
      onSelectionDragMove,
      onSelectionDragStart,
      selectionModeRef,
      showSelection,
    ]
  );

  const handlePress = () => {
    if (suppressPressRef.current) {
      suppressPressRef.current = false;
      return;
    }

    if ((selectionModeRef.current || isSelected) && isSelectable) {
      onToggleItemSelection(item);
    } else if (item.type === 'album') {
      onOpenAlbum(item);
    } else if (!isDevicePhoto || item.deviceItem.uri) {
      // A verified pair can shift every later index while a press is in flight.
      onSelectPhoto(itemKey);
    }
  };

  const selectionAccessibilityLabel =
    item.type === 'album'
      ? t(isSelected ? 'gallery.deselectAlbum' : 'gallery.selectAlbum', { name: item.name })
      : t(isSelected ? 'gallery.deselectPhoto' : 'gallery.selectPhoto');
  const footerLabel = (label: string) => (
    <Text.Caption
      color={theme.colors.text.light}
      numberOfLines={2}
      style={{ backgroundColor: colors.overlay, paddingHorizontal: 6 }}
    >
      {label}
    </Text.Caption>
  );

  return (
    <GestureDetector gesture={selectionGesture} touchAction="pan-y" userSelect="auto">
      <TileFrame
        style={{
          width: `${100 / columnCount}%` as `${number}%`,
          ...(pinned && { position: 'absolute' as const, ...pinned }),
        }}
        onPointerEnter={supportsHoverSelection ? () => setHovered(true) : undefined}
        onPointerLeave={supportsHoverSelection ? () => setHovered(false) : undefined}
        // The web pan handler reports the first sample outside the tile as
        // a leave, so a single move to a neighbour can miss onUpdate entirely.
        onPointerMove={
          Platform.OS === 'web' && isSelectable
            ? ({ nativeEvent }) => {
                if (nativeEvent.isPrimary && (nativeEvent.buttons & 1) !== 0) {
                  onSelectionDragMove(itemKey, { x: nativeEvent.clientX, y: nativeEvent.clientY });
                }
              }
            : undefined
        }
      >
        <Tile
          ref={Platform.OS === 'web' ? register : undefined}
          accessibilityRole="button"
          accessibilityLabel={[photoLabel, origin, badgeLabel, expiryLabel].filter(Boolean).join(', ')}
          accessibilityState={{ selected: isSelected }}
          focusable
          {...preferredTVFocus(preferred)}
          onFocus={() => {
            setFocused(isTV() || Platform.OS !== 'web' || !!document.activeElement?.matches(':focus-visible'));
            if (isTV()) onItemFocus(itemKey);
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={
            Platform.OS === 'web' && isSelectable
              ? (event) => {
                  if (event.key === ' ' || event.key === 'Spacebar') {
                    event.preventDefault();
                    suppressPressRef.current = true;
                    if (!event.repeat) {
                      onToggleItemSelection(item);
                    }
                  }
                }
              : undefined
          }
          onPressIn={() => {
            suppressPressRef.current = false;
          }}
          onPress={handlePress}
        >
          {retry ? <SelectionMode.Consumer>{(selecting) => selecting && image}</SelectionMode.Consumer> : image}

          {!isDevicePhoto && !sourceLabel ? (
            <ServerBadgeOverlay pointerEvents="none">
              <ServerBadge serverId={item.serverId} />
            </ServerBadgeOverlay>
          ) : null}

          {hasSidecar || BadgeIcon || mappedAlbum ? (
            <TileStatus pointerEvents="none">
              {hasSidecar && <Icon.Paperclip size={16} color={colors.text.secondary} aria-hidden />}
              {BadgeIcon && <BadgeIcon color={badgeColor} size={18} aria-hidden />}
              {mappedAlbum && (
                <Icon.RefreshCw color={colors.text.warning} size={18} accessibilityLabel={t('sync.mapped')} />
              )}
            </TileStatus>
          ) : null}

          {item.type === 'photo' && (mark || item.duration !== undefined || expiryLabel) ? (
            <PhotoFooter pointerEvents="none">
              {item.duration !== undefined && (
                <Badge
                  size="sm"
                  textColor={theme.colors.text.default}
                  backgroundColor={theme.colors.surface.darker}
                  style={{ marginRight: 'auto', borderColor: 'transparent' }}
                >
                  {formatDuration(item.duration)}
                </Badge>
              )}
              {showOrigin ? footerLabel(origin) : mark}
              {expiryLabel && footerLabel(expiryLabel)}
            </PhotoFooter>
          ) : null}

          {item.type === 'album' ? (
            <AlbumCaption>
              <Text.S color={theme.colors.text.light} weight={600} numberOfLines={1}>
                {item.name}
              </Text.S>
              <CaptionLine>
                <Text.Caption color={theme.colors.text.light} numberOfLines={showOrigin ? 2 : 1} style={{ flex: 1 }}>
                  {showOrigin ? origin : formatAlbumCounts(t, item) || t('albums.emptyLabel')}
                </Text.Caption>
                {!showOrigin && mark}
              </CaptionLine>
            </AlbumCaption>
          ) : null}
        </Tile>

        {isSelected && <TileOutline pointerEvents="none" />}
        {focused && (
          <FocusRing pointerEvents="none">
            <FocusBand>
              <FocusInner />
            </FocusBand>
          </FocusRing>
        )}

        {retry && (
          <SelectionMode.Consumer>
            {(selecting) =>
              !selecting && (
                <TileCenter pointerEvents="box-none">
                  <Button size="small" variant="secondary" onPress={retry}>
                    {t('retry')}
                  </Button>
                </TileCenter>
              )
            }
          </SelectionMode.Consumer>
        )}

        {isSelectable &&
          (isSelected || hovered ? (
            <SelectionButton
              $selected={isSelected}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={[selectionAccessibilityLabel, item.type !== 'album' && photoLabel, origin]
                .filter(Boolean)
                .join(', ')}
              focusable={false}
              tabIndex={-1}
              onPressIn={() => {
                suppressPressRef.current = false;
              }}
              onPress={(event) => {
                event.stopPropagation();
                if (suppressPressRef.current) {
                  suppressPressRef.current = false;
                  return;
                }
                onToggleItemSelection(item);
              }}
            >
              {isSelected ? <Icon.Check color={colors.text.light} size={24} aria-hidden /> : null}
            </SelectionButton>
          ) : (
            // In selection mode the entire tile already toggles. Empty circles need no responder.
            <SelectionMode.Consumer>
              {(selecting) => selecting && <EmptyCircle pointerEvents="none" />}
            </SelectionMode.Consumer>
          ))}
      </TileFrame>
    </GestureDetector>
  );
}

const GalleryTile = memo(GalleryTileContent, sameGalleryTileProps);

export const GalleryGrid = memo(function GalleryGrid({
  onTouchStart,
  onTouchEnd,
  ref,
  virtualize = false,
  onFillViewport,
  onVisibleDeviceIds,
  galleryGroups: loadedGroups,
  timeline,
  loadedTiles,
  onPosition,
  scrubberRef,
  sources,
  showSourceMarks,
  columnCount,
  isSelectionMode,
  selectedItemKeys,
  scrollViewRef,
  scrollMetricsRef,
  onOpenAlbum,
  onSelectPhoto,
  onToggleItemSelection,
  onSelectRange,
  onScrollToOffset,
  onItemFocus,
  preferredItemKey,
}: {
  onTouchStart?: () => void;
  onTouchEnd?: () => void;
  ref?: Ref<GalleryGridHandle>;
  virtualize?: boolean;
  onFillViewport?: () => void;
  onVisibleDeviceIds?: (ids: string[]) => void;
  galleryGroups: GalleryGroup[];
  timeline?: GalleryTimeline;
  loadedTiles?: Map<string, GalleryItem>;
  onPosition?: (index: number, last?: number) => void;
  scrubberRef?: RefObject<GalleryScrubberHandle | null>;
  sources?: Map<string, GallerySource>;
  showSourceMarks?: boolean;
  columnCount: number;
  isSelectionMode: boolean;
  selectedItemKeys: Pick<ReadonlySet<string>, 'has'>;
  scrollViewRef: RefObject<ScrollViewInstance | null>;
  scrollMetricsRef: RefObject<GalleryScrollMetrics>;
  onOpenAlbum: (item: GalleryAlbumItem) => void;
  onSelectPhoto: (key: string) => void;
  onToggleItemSelection: (item: GalleryItem) => void;
  onSelectRange: (items: GalleryItem[]) => void;
  onScrollToOffset: (offsetY: number) => void;
  onItemFocus: (itemKey: string) => void;
  preferredItemKey?: string | null;
}) {
  const supportsHoverSelection = useSupportsHoverSelection();
  const galleryGroups = timeline?.groups ?? loadedGroups;
  const resolveTile = (item: GalleryItem | TimelinePosition) =>
    'time' in item ? loadedTiles?.get(galleryTileKey(item)) : item;
  const scrubbing = useRef(false);
  const placeholderColor = useThemeColors().surface.medium;
  const [seeking, setSeeking] = useState(false);
  const groupsRef = useRef<ViewInstance>(null);
  const webTiles = useRef(new Map<string, ViewInstance>());
  const pendingFocus = useRef<string | null>(null);
  const [originY, setOriginY] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [headings, setHeadings] = useState<Record<string, number>>({});
  const { layouts: groupLayouts, height } = useMemo(
    () => layoutGalleryGroups(galleryGroups, width, columnCount, headings, parseFloat(theme.spacing[400])),
    [galleryGroups, width, columnCount, headings]
  );
  const [viewport, setViewport] = useState(() => ({ ...scrollMetricsRef.current }));
  const windowed = virtualize && !isTV();
  const flingBuffer = useAndroidPlaceholders(windowed, columnCount, width / columnCount);
  const placeholders = seeking ? null : flingBuffer;
  const viewportStep = width / columnCount || 1;
  const previousLayout = useRef<{
    layout: GalleryLayout;
    offset: number;
    height: number;
    minHeight: number;
    anchor: ReturnType<typeof getGalleryAnchor>;
  } | null>(null);
  const before = virtualize ? previousLayout.current : null;
  const after = useMemo(
    () => ({ groups: galleryGroups, timeline, layouts: groupLayouts, columns: columnCount, origin: originY }),
    [galleryGroups, timeline, groupLayouts, columnCount, originY]
  );
  const dragLayout = useRef({ ...after, resolveTile });
  const offset = scrollMetricsRef.current.offsetY;
  // Keep the original photo across successive batches, even when it changes columns.
  const anchor =
    before && (Math.abs(before.offset - offset) < 0.5 ? before.anchor : getGalleryAnchor(before.layout, offset));
  // Ordinary scroll events move the window without changing the layout.
  const reflow = before && (before.layout.layouts !== groupLayouts || before.layout.origin !== originY);
  const restored = reflow && anchor ? getAnchoredGalleryOffset(before.layout, after, offset, anchor) : undefined;
  const maxOffset = Math.max(0, (originY ?? 0) + height - viewport.viewportHeight);
  const anchoredOffset =
    timeline && reflow && width && viewport.viewportHeight
      ? Math.min(restored ?? offset, maxOffset)
      : (restored ?? offset);
  // A match can move to the last few rows of an older day. Make the target
  // reachable in this commit, before native scrolling clamps it to a different row.
  const bottom = anchoredOffset + viewport.viewportHeight - (originY ?? 0);
  let minHeight = 0;
  if (!timeline && windowed && before && bottom > height && (!reflow || restored !== undefined)) {
    // Scrolling can release space, but only a layout change can add it.
    const moved = Math.abs(anchoredOffset - offset) >= 0.5;
    minHeight = moved || height < before.height ? bottom : Math.min(bottom, before.minHeight);
  }
  // Android can clamp the previous viewport to the shorter grid before applying the move.
  const lastOffset = Math.max(0, (originY ?? 0) + Math.max(height, minHeight) - viewport.viewportHeight);
  const nativeOffset = Math.min(scrollMetricsRef.current.beforeScrollY ?? offset, lastOffset);

  useLayoutEffect(() => {
    dragLayout.current = { ...after, resolveTile };
    previousLayout.current = virtualize
      ? {
          layout: after,
          offset: anchoredOffset,
          height,
          minHeight,
          anchor: anchor ?? getGalleryAnchor(after, anchoredOffset),
        }
      : null;
    const metrics = scrollMetricsRef.current;
    if (seeking && metrics.offsetY === offset) {
      // Commit the new window before moving the native viewport into it.
      onScrollToOffset(anchoredOffset);
    }
    if (!virtualize || metrics.offsetY !== offset || Math.abs(anchoredOffset - offset) < 0.5) return;
    // Keep the last observed position across batches until a native scroll replaces the metrics.
    if (placeholders) metrics.beforeScrollY ??= offset;
    metrics.offsetY = anchoredOffset;
    setViewport({ ...metrics });
    onScrollToOffset(anchoredOffset);
  });

  // A shorter page can leave space below the anchor without another scroll event.
  const tail = placeholders && onFillViewport ? Math.max(0, minHeight - height) : 0;
  useEffect(() => {
    if (tail > 0) onFillViewport?.();
  }, [onFillViewport, tail]);

  const reportVisible = useCallback(
    (scrolling = false) => {
      const metrics = scrollMetricsRef.current;
      const at = galleryPositionAt(after, metrics.offsetY);
      if (at && scrubberRef) {
        const group = galleryGroups[at.index];
        const date = galleryDatePosition(after, metrics.offsetY, metrics.contentHeight, metrics.viewportHeight) ?? at;
        const item = galleryGroups[date.index].items[date.tile];
        const time = 'time' in item ? item.time : +new Date(item.capturedAt ?? item.createdAt);
        scrubberRef.current?.update(
          { ...metrics, time, heading: at.sticky ? group.label : undefined, push: at.push },
          scrolling
        );
      }
      if (!at) scrubberRef?.current?.update({ ...metrics, time: 0, push: 0, contentHeight: 0 }, false);
      if (scrubbing.current) return;
      const visible =
        windowed && at
          ? galleryGroups.slice(at.index, galleryGroupAt(after, metrics.offsetY + metrics.viewportHeight) + 1)
          : galleryGroups;
      onVisibleDeviceIds?.(virtualize ? getVisibleDeviceIds(visible, groupLayouts, columnCount, originY, metrics) : []);
    },
    [
      after,
      columnCount,
      galleryGroups,
      groupLayouts,
      onVisibleDeviceIds,
      originY,
      scrollMetricsRef,
      scrubberRef,
      virtualize,
      windowed,
    ]
  );

  useLayoutEffect(reportVisible, [reportVisible, seeking]);
  const position = timeline && galleryPositionAt(after, anchoredOffset);
  const firstTile = position && timeline ? timeline.groups[position.index].start + position.tile : undefined;
  const end = timeline?.pending.length ? galleryPositionAt(after, anchoredOffset + viewport.viewportHeight) : undefined;
  const last = end && timeline ? timeline.groups[end.index].start + end.tile + columnCount : undefined;
  const start =
    firstTile === undefined || last !== undefined
      ? firstTile
      : Math.floor(firstTile / GALLERY_PAGE_SIZE) * GALLERY_PAGE_SIZE;
  useEffect(() => {
    if (start === undefined || !onPosition) return;
    if (!seeking) {
      onPosition(start, last);
      return;
    }
    // Keep motion independent of provider latency. A pause while still
    // holding the handle may load the neighborhood before release.
    const timer = setTimeout(() => onPosition(start, last), 120);
    return () => clearTimeout(timer);
  }, [start, last, onPosition, seeking]);

  useEffect(() => {
    if (windowed) setViewport({ ...scrollMetricsRef.current });
  }, [scrollMetricsRef, windowed]);

  useImperativeHandle(
    ref,
    () => ({
      revealPhoto(photo) {
        const row = getGalleryTilePosition(after, photo);
        if (Platform.OS === 'web' && row) {
          const key = galleryTileKey(photo);
          const tile = webTiles.current.get(key);
          pendingFocus.current = tile ? null : key;
          tile?.focus();
        }
        const metrics = scrollMetricsRef.current;
        const { offsetY, viewportHeight, contentHeight } = metrics;
        if (!row || !viewportHeight || (row.top >= offsetY && row.top + row.height <= offsetY + viewportHeight)) return;
        const center = row.top + (row.height - viewportHeight) / 2;
        const target = Math.max(0, Math.min(center, contentHeight - viewportHeight));
        if (windowed) {
          metrics.offsetY = target;
          setViewport({ ...metrics });
        }
        onScrollToOffset(target);
      },
      setScrubbing(active) {
        scrubbing.current = active;
        setSeeking(active);
        if (!active) setViewport({ ...scrollMetricsRef.current });
      },
      updateViewport(scrolling) {
        // A partial row can enter demand before the overscanned render window moves.
        reportVisible(scrolling);
        if (!windowed) return;
        const next = scrollMetricsRef.current;
        setViewport((current) =>
          current.viewportHeight === next.viewportHeight &&
          current.beforeScrollY === next.beforeScrollY &&
          (scrubbing.current
            ? current.offsetY === next.offsetY
            : Math.floor(current.offsetY / viewportStep) === Math.floor(next.offsetY / viewportStep))
            ? current
            : { ...next }
        );
      },
    }),
    [after, onScrollToOffset, reportVisible, scrollMetricsRef, viewportStep, windowed]
  );

  // Press handlers need the latest mode. Only the controls, not every thumbnail,
  // subscribe to mode changes when the first or last item is toggled.
  const selectionModeRef = useRef(isSelectionMode);
  selectionModeRef.current = isSelectionMode;
  const callbacks = { onTouchStart, onTouchEnd, selectedItemKeys, onSelectRange, onScrollToOffset };
  const latest = useRef(callbacks);
  latest.current = callbacks;
  const dragStateRef = useRef<SelectionDrag | null>(null);

  const addRange = useCallback((items: GalleryItem[]) => {
    const { selectedItemKeys, onSelectRange } = latest.current;
    const added = items.filter(
      (item) =>
        (item.type === 'device-photo' || item.selectable !== false) && !selectedItemKeys.has(galleryTileKey(item))
    );
    if (added.length) onSelectRange(added);
  }, []);

  // A page may arrive after the finger has moved past its placeholders.
  useLayoutEffect(() => {
    const pending = dragStateRef.current?.pending;
    if (!pending?.size || !loadedTiles || !timeline) return;
    const ready: GalleryItem[] = [];
    for (const key of pending) {
      const item = loadedTiles.get(key);
      if (item && timeline.index.has(key)) {
        pending.delete(key);
        ready.push(item);
      }
    }
    addRange(ready);
  }, [addRange, loadedTiles, timeline]);

  const endSelectionDrag = useCallback(
    (sourceKey?: string) => {
      const state = dragStateRef.current;
      if (!state || (sourceKey && state.sourceKey !== sourceKey)) return;
      dragStateRef.current = null;
      latest.current.onTouchEnd?.();
      // Drop the pinned gesture owner even when no more scroll events arrive.
      if (windowed && state.lastPoint) setViewport({ ...scrollMetricsRef.current });
      if (state.frameId !== undefined) cancelAnimationFrame(state.frameId);
      state.restoreWebSelection?.();
    },
    [scrollMetricsRef, windowed]
  );

  const processSelectionPoint = useCallback(
    (state: SelectionDrag) => {
      const { lastPoint: point, root, viewport } = state;
      if (!point || !root || !viewport) return;
      // The raw finger position drives speed. Project the selection onto the
      // last visible pixel, even over the toolbar or the tab bar.
      const edge = point.y <= viewport.top || point.y >= viewport.bottom;
      const screenY = Math.max(viewport.top, Math.min(viewport.bottom - 1, point.y));
      const y = screenY - root.y + (scrollMetricsRef.current.offsetY - root.offsetY);

      // A date above the finger can disappear without a layout event on any
      // of its siblings' tiles. Use the same coordinates as the row window.
      const { groups, layouts, columns, resolveTile } = dragLayout.current;
      const groupIndex = galleryGroupAt({ groups, layouts, origin: 0 }, y);
      const group = groups[groupIndex];
      if (!group) return;
      const { width, gridY, y: top = 0 } = layouts[group.key];
      const size = width / columns;
      const dy = y - top - gridY;
      const x = point.x - root.x;
      if (!size || (!edge && (dy < 0 || x < 0 || x >= width))) return;
      const column = Math.max(0, Math.min(columns - 1, Math.floor((I18nManager.isRTL ? width - x : x) / size)));
      const index = Math.floor(dy / size) * columns + column;
      const target = edge ? Math.max(0, Math.min(group.items.length - 1, index)) : index;
      const slot = group.items[target];
      if (!slot || galleryTileKey(state.cursor) === galleryTileKey(slot)) return;

      // Walk only newly crossed slots, even if a single event spans dates.
      const from =
        galleryTileLocation(dragLayout.current, state.cursor) ?? galleryTileLocation(dragLayout.current, state.source);
      if (!from) return;
      const to = { group: groupIndex, index: target };
      const backwards = to.group < from.group || (to.group === from.group && to.index < from.index);
      const [first, last] = backwards ? [to, from] : [from, to];
      const ready: GalleryItem[] = [];
      for (let g = first.group; g <= last.group; g++) {
        const items = groups[g].items;
        const start = g === first.group ? first.index : 0;
        const end = g === last.group ? last.index : items.length - 1;
        for (let i = start; i <= end; i++) {
          const key = galleryTileKey(items[i]);
          if (state.visitedKeys.has(key)) continue;
          state.visitedKeys.add(key);
          const item = resolveTile(items[i]);
          if (item) ready.push(item);
          else state.pending.add(key);
        }
      }
      state.cursor = slot;
      addRange(ready);
    },
    [addRange, scrollMetricsRef]
  );

  const measureSelectionDrag = useCallback(
    (state: SelectionDrag) => {
      groupsRef.current?.measureInWindow((x, y) => {
        if (dragStateRef.current !== state) return;
        state.root = { x, y, offsetY: scrollMetricsRef.current.offsetY };
        processSelectionPoint(state);
      });
      scrollViewRef.current?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
        if (dragStateRef.current !== state) return;
        state.viewport = { top: y, bottom: y + height };
        processSelectionPoint(state);
      });
    },
    [processSelectionPoint, scrollMetricsRef, scrollViewRef]
  );

  const startSelectionDrag = useCallback(
    (item: GalleryItem, itemKey: string, point: DragPoint) => {
      if (dragStateRef.current) return;
      // Android cancels the original React Native touch when the gesture
      // handler takes over. Keep the same grid until the pan finalizes.
      latest.current.onTouchStart?.();
      const state: SelectionDrag = {
        sourceKey: itemKey,
        source: item,
        cursor: item,
        pending: new Set(),
        startPoint: point,
        targetScrollY: scrollMetricsRef.current.offsetY,
        visitedKeys: new Set([itemKey]),
      };
      dragStateRef.current = state;
      addRange([item]);
      state.restoreWebSelection = guardGalleryDrag(() => endSelectionDrag(itemKey));
      measureSelectionDrag(state);

      const selectionScrollDelta = createSelectionScrollDelta();
      let previous: number | undefined;
      const frame = (now: number) => {
        if (dragStateRef.current !== state) return;
        const elapsed = previous === undefined ? 1000 / 60 : now - previous;
        previous = now;
        const { viewport, lastPoint, targetScrollY } = state;
        if (viewport && lastPoint) {
          const delta = selectionScrollDelta(lastPoint.y, viewport.top, viewport.bottom, elapsed);
          if (delta) {
            const { contentHeight, viewportHeight } = scrollMetricsRef.current;
            const next = Math.max(0, Math.min(contentHeight - viewportHeight, targetScrollY + delta));
            if (next !== targetScrollY) {
              state.targetScrollY = next;
              latest.current.onScrollToOffset(next);
            }
          }
        }
        processSelectionPoint(state);
        state.frameId = requestAnimationFrame(frame);
      };
      state.frameId = requestAnimationFrame(frame);
    },
    [addRange, endSelectionDrag, measureSelectionDrag, processSelectionPoint, scrollMetricsRef]
  );

  const moveSelectionDrag = useCallback(
    (itemKey: string, point: DragPoint) => {
      const state = dragStateRef.current;
      if (!state || state.sourceKey !== itemKey) return;
      // A stationary hold near an edge should only select the pressed tile.
      if (!state.lastPoint && state.startPoint.x === point.x && state.startPoint.y === point.y) return;
      state.lastPoint = point;
      processSelectionPoint(state);
    },
    [processSelectionPoint]
  );

  const registerTile = useCallback((key: string, tile: ViewInstance | null) => {
    if (!tile) {
      webTiles.current.delete(key);
      return;
    }
    webTiles.current.set(key, tile);
    if (pendingFocus.current === key) {
      pendingFocus.current = null;
      tile.focus();
    }
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') endSelectionDrag();
    });
    return () => {
      endSelectionDrag();
      subscription.remove();
    };
  }, [endSelectionDrag]);

  useEffect(() => {
    if (dragStateRef.current) measureSelectionDrag(dragStateRef.current);
  }, [columnCount, width, originY, viewport.viewportHeight, isSelectionMode, measureSelectionDrag]);

  const itemKeys =
    isTV() && preferredItemKey !== undefined ? loadedGroups.flatMap((group) => group.items.map(galleryTileKey)) : [];
  const effectivePreferredItemKey =
    preferredItemKey && itemKeys.includes(preferredItemKey) ? preferredItemKey : (itemKeys[0] ?? null);
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && effectivePreferredItemKey) {
      webTiles.current.get(effectivePreferredItemKey)?.focus();
    }
  }, [effectivePreferredItemKey]);

  const endTouch = () => {
    if (!dragStateRef.current) onTouchEnd?.();
  };

  const buffer = (seeking ? 1 : placeholders ? ANDROID_PLACEHOLDER_ROWS : 5) * viewportStep;
  const drag = dragStateRef.current;
  const owner = windowed && drag ? galleryTileLocation(after, drag.source) : undefined;
  const limitGroups = windowed && width && galleryGroups.length;
  const startGroup = limitGroups ? galleryGroupAt(after, Math.min(anchoredOffset, nativeOffset) - buffer) : 0;
  const endGroup = limitGroups
    ? galleryGroupAt(after, Math.max(anchoredOffset, nativeOffset) + viewport.viewportHeight + buffer) + 1
    : galleryGroups.length;
  const groupIndices = Array.from({ length: endGroup - startGroup }, (_, i) => startGroup + i);
  if (owner && owner.group < startGroup) groupIndices.unshift(owner.group);
  if (owner && owner.group >= endGroup) groupIndices.push(owner.group);
  const content = (
    <Groups
      ref={groupsRef}
      collapsable={false}
      onTouchStart={onTouchStart}
      onTouchEnd={endTouch}
      onTouchCancel={endTouch}
      style={windowed && width ? { height, minHeight } : undefined}
      onLayout={({ nativeEvent: { layout } }) => {
        setWidth(layout.width);
        setOriginY(layout.y);
      }}
    >
      {groupIndices.map((index) => {
        const group = galleryGroups[index];
        const layout = groupLayouts[group.key];
        const rowHeight = layout ? layout.width / columnCount : 0;
        const extraHeight = index === galleryGroups.length - 1 ? tail : 0;
        const rowWindow = (overscan?: number, offsetY = anchoredOffset) =>
          getGalleryRowWindow(
            group.items.length,
            columnCount,
            rowHeight,
            (originY ?? 0) + (layout?.y ?? 0) + (layout?.gridY ?? 0),
            offsetY,
            viewport.viewportHeight,
            overscan
          );
        const window = windowed ? rowWindow(seeking ? 1 : undefined) : null;
        const visibleItems: (GalleryItem | TimelinePosition)[] = window
          ? group.items.slice(window.start * columnCount, window.end * columnCount)
          : group.items;
        // Auto-scroll may take the pan's original tile outside overscan.
        // Keep only that gesture owner mounted alongside the current window.
        const pin = owner?.group === index ? owner.index : -1;
        const pinned = window && pin >= 0 && (pin < window.start * columnCount || pin >= window.end * columnCount);
        // Moving the captured DOM node to the other end loses pointer capture.
        if (pinned && pin < window.start * columnCount) visibleItems.unshift(group.items[pin]);
        else if (pinned) visibleItems.push(group.items[pin]);
        // A sparse library can have one heading per photo. Mount only the dates
        // needed for visible rows, Android's fling buffer or the active gesture.
        const bounds = window && placeholders ? rowWindow(ANDROID_PLACEHOLDER_ROWS) : null;
        const previous = bounds && nativeOffset !== anchoredOffset ? rowWindow(0, nativeOffset) : null;
        if (
          window &&
          !visibleItems.length &&
          !extraHeight &&
          (!bounds || bounds.start === bounds.end) &&
          (!previous || previous.start === previous.end) &&
          (width || index !== 0)
        )
          return null;
        return (
          <View
            key={group.key}
            style={window && width ? { position: 'absolute', top: layout.y, width: '100%' } : undefined}
          >
            {group.label ? (
              <GroupHeading>
                <Text weight={700} numberOfLines={1}>
                  {group.label}
                </Text>
              </GroupHeading>
            ) : null}
            <Grid
              onLayout={
                group.label && !Object.keys(headings).length
                  ? ({ nativeEvent: { layout } }) =>
                      setHeadings((current) =>
                        Object.keys(current).length || !layout.y ? current : { [group.key]: layout.y }
                      )
                  : undefined
              }
              style={window ? { height: window.height + extraHeight, alignContent: 'flex-start' } : undefined}
            >
              {window && bounds && placeholders?.(window, bounds, group.items.length, previous, extraHeight)}
              {window && window.start > 0 ? <View style={{ width: '100%', height: window.start * rowHeight }} /> : null}
              {visibleItems.map((slot) => {
                // The data window can evict the original page during a hold.
                const item = resolveTile(slot) ?? (drag?.sourceKey === galleryTileKey(slot) ? drag.source : undefined);
                // Shrink the window while scrubbing, but keep loaded tiles mounted.
                // Remounting a web image restarts its authenticated thumbnail fetch.
                if (!item)
                  return (
                    <View
                      key={galleryTileKey(slot)}
                      pointerEvents="none"
                      style={{ width: `${100 / columnCount}%`, height: rowHeight, padding: 1 }}
                    >
                      <View
                        style={{
                          flex: 1,
                          overflow: 'hidden',
                          backgroundColor: placeholderColor,
                          borderRadius: parseFloat(IMAGE_RADIUS),
                        }}
                      />
                    </View>
                  );
                const itemKey = galleryTileKey(item);
                const source = item.type !== 'device-photo' ? sources?.get(getShelfKey(item)) : undefined;
                return (
                  <GalleryTile
                    key={itemKey}
                    item={item}
                    itemKey={itemKey}
                    supportsHoverSelection={supportsHoverSelection}
                    sourceLabel={source?.label}
                    sourceMark={showSourceMarks ? source?.mark : undefined}
                    sourceColor={source?.shelf?.personal ? undefined : source?.shelf?.color}
                    columnCount={columnCount}
                    pinned={
                      pinned && itemKey === drag?.sourceKey
                        ? {
                            top: Math.floor(pin / columnCount) * rowHeight,
                            start: (pin % columnCount) * rowHeight,
                          }
                        : undefined
                    }
                    isSelected={selectedItemKeys.has(itemKey)}
                    selectionModeRef={selectionModeRef}
                    onOpenAlbum={onOpenAlbum}
                    onSelectPhoto={onSelectPhoto}
                    onToggleItemSelection={onToggleItemSelection}
                    onRegisterTile={registerTile}
                    onSelectionDragStart={startSelectionDrag}
                    onSelectionDragMove={moveSelectionDrag}
                    onSelectionDragEnd={endSelectionDrag}
                    onItemFocus={onItemFocus}
                    preferred={itemKey === effectivePreferredItemKey}
                  />
                );
              })}
            </Grid>
          </View>
        );
      })}
    </Groups>
  );

  return <SelectionMode value={isSelectionMode}>{content}</SelectionMode>;
});
