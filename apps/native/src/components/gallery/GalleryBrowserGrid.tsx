import { type DeviceMediaStatus, type GalleryImageResponse } from '@repo/shared/common';
import { Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { Image } from 'expo-image';
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Platform, TVFocusGuideView, View, type ScrollView } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import styled, { css } from 'styled-components/native';
import { ServerBadge } from '@/components/ServerBadge';
import { type DeviceMediaItem } from '@/lib/device-media-library';
import { getGalleryRowWindow } from '@/utils/gallery-window';
import { getDeviceMediaGalleryStatusTone } from '@/utils/device-media-status';

const TileCell = styled.View`
  padding: ${theme.spacing[50]};
`;

const TileFrame = styled.View`
  position: relative;
`;

const ServerBadgeOverlay = styled.View`
  position: absolute;
  top: ${theme.spacing[100]};
  left: ${theme.spacing[100]};
  z-index: ${theme.zIndex.base};
  align-items: center;
`;

const Tile = styled.Pressable<{ $album: boolean; $selected: boolean; $focused: boolean }>`
  overflow: hidden;
  aspect-ratio: 1;
  border-radius: ${theme.radius[100]};
  background-color: ${theme.colors.surface.medium};
  border-width: ${({ $album, $selected, $focused }) =>
    $selected || $focused ? theme.borderWeight[50] : $album ? theme.borderWeight[25] : '0px'};
  border-color: ${({ $album, $selected, $focused }) =>
    $selected || $focused
      ? theme.colors.border.primary.default
      : $album
        ? theme.colors.border.default
        : theme.colors.border.primary.default};
`;

const EmptyTile = styled.View`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  align-items: center;
  justify-content: center;
  background-color: ${theme.colors.surface.stronger};
`;

const ImagePlaceholder = styled.View`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background-color: ${theme.colors.surface.medium};
`;

const AttachmentBadge = styled.View`
  position: absolute;
  top: ${theme.spacing[200]};
  right: ${theme.spacing[200]};
  border-radius: ${theme.radius.full};
  padding: ${theme.spacing[100]};
  background-color: ${theme.colors.surface.darker};
`;

const SyncBadge = styled.View`
  position: absolute;
  top: ${theme.spacing[200]};
  right: ${theme.spacing[200]};
  z-index: ${theme.zIndex.raised};
  align-items: center;
  justify-content: center;
  width: ${theme.spacing[600]};
  height: ${theme.spacing[600]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.darker};
`;

const DurationBadge = styled.View`
  position: absolute;
  bottom: ${theme.spacing[200]};
  left: ${theme.spacing[200]};
  border-radius: ${theme.radius.full};
  padding: ${theme.spacing[50]} ${theme.spacing[200]};
  background-color: ${theme.colors.surface.darker};
`;

const SelectionButton = styled.Pressable<{ $selected: boolean; $visible: boolean }>`
  position: absolute;
  top: ${theme.spacing[200]};
  left: ${theme.spacing[200]};
  z-index: ${theme.zIndex.raised};
  width: ${theme.spacing[800]};
  height: ${theme.spacing[800]};
  align-items: center;
  justify-content: center;
  border-radius: ${theme.radius.full};
  border-width: ${theme.borderWeight[25]};
  opacity: ${({ $visible }) => ($visible ? 1 : 0)};
  background-color: ${({ $selected }) => ($selected ? theme.colors.primary.default : theme.colors.surface.darker)};
  border-color: ${({ $selected }) => ($selected ? theme.colors.border.primary.default : theme.colors.text.inverted)};
  ${
    Platform.OS === 'web' &&
    css`
      transition: opacity 150ms;
    `
  }
`;

const SelectionCircle = styled.View`
  width: ${theme.spacing[300]};
  height: ${theme.spacing[300]};
  border-radius: ${theme.radius.full};
  border-width: ${theme.borderWeight[25]};
  border-color: ${theme.colors.border.default};
`;

const AlbumCaption = styled.View`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  background-color: ${theme.colors.overlay};
`;

const AlbumName = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const SelectedBadge = styled.View`
  position: absolute;
  bottom: ${theme.spacing[200]};
  right: ${theme.spacing[200]};
  border-radius: ${theme.radius.full};
  padding: ${theme.spacing[100]} ${theme.spacing[200]};
  background-color: ${theme.colors.primary.default};
`;

const Groups = styled.View`
  gap: ${theme.spacing[600]};
`;

const GroupHeading = styled.View`
  margin-bottom: ${theme.spacing[300]};
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
`;

const GroupDivider = styled.View`
  height: ${theme.borderWeight[25]};
  flex: 1;
  background-color: ${theme.colors.border.default};
`;

const Grid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  margin: 0 -${theme.spacing[100]};
`;

type HydratedGalleryBase = GalleryImageResponse & {
  serverId: string;
  baseUrl: string;
  label: string;
  headers?: Record<string, string>;
};

export type GalleryPhotoItem = HydratedGalleryBase & {
  type: 'photo';
  imagePath: string;
  previewPath: string;
  thumbnailPath: string;
  deviceStatus?: DeviceMediaStatus;
};

export type GalleryDevicePhotoItem = {
  type: 'device-photo';
  id: string;
  serverId: 'device';
  label: string;
  localUri: string | null;
  filename: string;
  mimeType: string;
  size: number | null;
  capturedAt: Date | null;
  createdAt: Date;
  modifiedAt: Date | null;
  status: DeviceMediaStatus;
  displayable: boolean;
  deviceItem: DeviceMediaItem;
};

export type GalleryAlbumItem = HydratedGalleryBase & {
  type: 'album';
  name: string;
  syncMapped?: boolean;
};

export type GalleryItem = GalleryPhotoItem | GalleryDevicePhotoItem | GalleryAlbumItem;

export type GalleryGroup = {
  key: string;
  label: string;
  items: GalleryItem[];
};

export type GalleryScrollMetrics = {
  contentHeight: number;
  offsetY: number;
  viewportHeight: number;
};

export type GalleryGridHandle = {
  updateViewport: () => void;
};

type TileBounds = {
  height: number;
  width: number;
  x: number;
  y: number;
};

type TileRegistration = {
  bounds: TileBounds;
  item: GalleryItem;
};

type DragPoint = {
  x: number;
  y: number;
};

const LONG_PRESS_DELAY_MS = 320;
const AUTO_SCROLL_EDGE_PX = 72;
const AUTO_SCROLL_MAX_PX_PER_SECOND = 720;
const AUTO_SCROLL_FRAME_DELTA_MS = 32;

const formatDuration = (duration: number) => {
  const totalSeconds = Math.max(0, Math.round(duration));
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
};

const getSupportsHoverSelection = () => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return false;
  }

  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
};

function useSupportsHoverSelection() {
  const [supportsHoverSelection, setSupportsHoverSelection] = useState(getSupportsHoverSelection);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }

    const mediaQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
    const update = () => setSupportsHoverSelection(mediaQuery.matches);

    update();
    mediaQuery.addEventListener('change', update);

    return () => {
      mediaQuery.removeEventListener('change', update);
    };
  }, []);

  return supportsHoverSelection;
}

const GalleryTile = memo(function GalleryTile({
  item,
  itemKey,
  columnCount,
  isSelected,
  isSelectionMode,
  photoIndex,
  rootRef,
  onOpenAlbum,
  onSelectPhoto,
  onToggleItemSelection,
  onRegisterTile,
  onUnregisterTile,
  onSelectionDragStart,
  onSelectionDragMove,
  onSelectionDragEnd,
  onItemFocus,
  preferred,
}: {
  item: GalleryItem;
  itemKey: string;
  columnCount: number;
  isSelected: boolean;
  isSelectionMode: boolean;
  photoIndex: number | null;
  rootRef: RefObject<View | null>;
  onOpenAlbum: (item: GalleryAlbumItem) => void;
  onSelectPhoto: (index: number | null) => void;
  onToggleItemSelection: (item: GalleryItem) => void;
  onRegisterTile: (itemKey: string, item: GalleryItem, bounds: TileBounds) => void;
  onUnregisterTile: (itemKey: string) => void;
  onSelectionDragStart: (item: GalleryItem, itemKey: string, point: DragPoint) => void;
  onSelectionDragMove: (itemKey: string, point: DragPoint) => void;
  onSelectionDragEnd: (itemKey: string) => void;
  onItemFocus: (itemKey: string) => void;
  preferred: boolean;
}) {
  const isDevicePhoto = item.type === 'device-photo';
  const isSelectable = !Platform.isTV;
  const imageUri = isDevicePhoto
    ? item.localUri
    : item.thumbnailPath && item.displayable !== false
      ? `${item.baseUrl}${item.thumbnailPath}`
      : null;
  const supportsHoverSelection = useSupportsHoverSelection();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const backupStatus = isDevicePhoto ? item.status : item.type === 'photo' ? item.deviceStatus : undefined;
  const backupStatusTone = backupStatus ? getDeviceMediaGalleryStatusTone(backupStatus) : null;
  const isEmptyBox = item.type !== 'album' && (!imageUri || imageFailed);

  useEffect(() => {
    setImageFailed(false);
    setImageLoaded(false);
  }, [imageUri]);

  const { t } = useTranslation();
  const colors = useThemeColors();
  const tileCellRef = useRef<View>(null);
  const itemRef = useRef(item);
  const suppressPressRef = useRef(false);
  const authorization = item.type === 'device-photo' ? undefined : item.headers?.Authorization;
  const imageSource = useMemo(
    () =>
      imageUri
        ? {
            uri: imageUri,
            headers: authorization ? { Authorization: authorization } : undefined,
          }
        : undefined,
    [authorization, imageUri]
  );
  itemRef.current = item;

  useEffect(
    () => () => {
      onSelectionDragEnd(itemKey);
      onUnregisterTile(itemKey);
    },
    [itemKey, onSelectionDragEnd, onUnregisterTile]
  );

  const measureTile = useCallback(() => {
    const tile = tileCellRef.current;
    const root = rootRef.current;

    if (!tile || !root) {
      return;
    }

    tile.measureLayout(
      root,
      (x, y, width, height) => onRegisterTile(itemKey, itemRef.current, { x, y, width, height }),
      () => onUnregisterTile(itemKey)
    );
  }, [itemKey, onRegisterTile, onUnregisterTile, rootRef]);

  const selectionGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(isSelectable)
        .runOnJS(true)
        .maxPointers(1)
        .activateAfterLongPress(LONG_PRESS_DELAY_MS)
        .onStart((event) => {
          suppressPressRef.current = true;
          onSelectionDragStart(itemRef.current, itemKey, { x: event.absoluteX, y: event.absoluteY });
        })
        .onUpdate((event) => {
          onSelectionDragMove(itemKey, { x: event.absoluteX, y: event.absoluteY });
        })
        .onFinalize(() => {
          onSelectionDragEnd(itemKey);
        }),
    [isSelectable, itemKey, onSelectionDragEnd, onSelectionDragMove, onSelectionDragStart]
  );

  const handlePress = () => {
    if (suppressPressRef.current) {
      suppressPressRef.current = false;
      return;
    }

    if (isSelectionMode) {
      onToggleItemSelection(item);
    } else if (isDevicePhoto) {
      if (photoIndex !== null) {
        onSelectPhoto(photoIndex);
      }
    } else if (item.type === 'album') {
      onOpenAlbum(item);
    } else if (photoIndex !== null) {
      onSelectPhoto(photoIndex);
    }
  };

  const selectionAccessibilityLabel = isSelected
    ? item.type === 'album'
      ? t('gallery.a11y.deselectAlbum', { name: item.name })
      : t('gallery.a11y.deselectPhoto')
    : item.type === 'album'
      ? t('gallery.a11y.selectAlbum', { name: item.name })
      : t('gallery.a11y.selectPhoto');

  return (
    <TileCell
      ref={tileCellRef}
      collapsable={false}
      onLayout={isSelectable ? measureTile : undefined}
      style={{ width: `${100 / columnCount}%` as `${number}%` }}
    >
      <GestureDetector gesture={selectionGesture} touchAction="pan-y" userSelect="auto">
        <TileFrame>
          <Tile
            $album={item.type === 'album'}
            $selected={isSelected}
            $focused={focused}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelected }}
            focusable
            hasTVPreferredFocus={Platform.isTV && preferred}
            onFocus={() => {
              setFocused(true);
              onItemFocus(itemKey);
            }}
            onBlur={() => setFocused(false)}
            onHoverIn={() => setHovered(true)}
            onHoverOut={() => setHovered(false)}
            onPressIn={() => {
              suppressPressRef.current = false;
            }}
            onPress={handlePress}
          >
            {imageSource && !imageFailed ? (
              <Image
                source={imageSource}
                onError={() => setImageFailed(true)}
                onLoad={() => setImageLoaded(true)}
                cachePolicy={isDevicePhoto ? 'memory' : 'memory-disk'}
                allowDownscaling
                enforceEarlyResizing={isDevicePhoto}
                recyclingKey={item.id}
                contentFit="cover"
                transition={0}
                style={{ width: '100%', height: '100%' }}
              />
            ) : (
              <EmptyTile>
                {isEmptyBox ? (
                  <Icon.FileText color={colors.text.secondary} size={36} aria-hidden />
                ) : item.type === 'album' ? (
                  <Icon.Folder color={colors.text.default} size={36} aria-hidden />
                ) : null}
              </EmptyTile>
            )}
            {imageSource && !imageFailed && !imageLoaded ? <ImagePlaceholder pointerEvents="none" /> : null}

            {!isDevicePhoto ? (
              <ServerBadgeOverlay pointerEvents="none">
                <ServerBadge serverId={item.serverId} label={item.label} />
              </ServerBadgeOverlay>
            ) : null}

            {item.type === 'photo' && (item.sidecarCount ?? 0) > 0 ? (
              <AttachmentBadge>
                <Icon.Paperclip color={colors.text.inverted} size={14} aria-hidden />
              </AttachmentBadge>
            ) : null}

            {backupStatus ? (
              <SyncBadge>
                {backupStatusTone === 'healthy' ? (
                  <Icon.Cloud
                    color={colors.success.default}
                    size={16}
                    accessibilityLabel={t('deviceMedia.statuses.on-server')}
                  />
                ) : backupStatusTone === 'pending' ? (
                  <Icon.CloudUpload
                    color={colors.warning.default}
                    size={16}
                    accessibilityLabel={t('deviceMedia.statuses.checking')}
                  />
                ) : backupStatusTone === 'disabled' ? (
                  <Icon.CloudOff
                    color={colors.text.inverted}
                    size={16}
                    accessibilityLabel={t('deviceMedia.statuses.unchecked')}
                  />
                ) : (
                  <Icon.CloudAlert
                    color={colors.error.default}
                    size={16}
                    accessibilityLabel={t(`deviceMedia.statuses.${backupStatus}`)}
                  />
                )}
              </SyncBadge>
            ) : null}

            {item.type === 'album' && item.syncMapped ? (
              <SyncBadge>
                <Icon.RefreshCw
                  color={colors.warning.default}
                  size={16}
                  accessibilityLabel={t('deviceMedia.sync.mappedAlbum')}
                />
              </SyncBadge>
            ) : null}

            {item.type === 'photo' && item.duration !== undefined ? (
              <DurationBadge>
                <Text.Caption color={theme.colors.text.inverted}>{formatDuration(item.duration)}</Text.Caption>
              </DurationBadge>
            ) : null}

            {item.type === 'album' ? (
              <AlbumCaption>
                <AlbumName>
                  <Icon.Folder color={colors.text.inverted} size={16} aria-hidden />
                  <Text color={theme.colors.text.inverted} style={{ flex: 1 }}>
                    {item.name}
                  </Text>
                </AlbumName>
                <Text.Caption color={theme.colors.text.inverted}>
                  {[
                    item.subalbumCount ? `${item.subalbumCount} ${t('common.nouns.albums')}` : '',
                    item.photoCount ? `${item.photoCount} ${t('common.nouns.photos')}` : '',
                  ]
                    .filter(Boolean)
                    .join(' / ') || t('gallery.albumModal.emptyAlbum')}
                </Text.Caption>
              </AlbumCaption>
            ) : null}

            {isSelected ? (
              <SelectedBadge>
                <Text.Caption color={theme.colors.text.inverted}>{t('gallery.selected')}</Text.Caption>
              </SelectedBadge>
            ) : null}
          </Tile>

          {isSelectable && (isSelected || isSelectionMode || supportsHoverSelection) ? (
            <SelectionButton
              $selected={isSelected}
              $visible={isSelected || isSelectionMode || !supportsHoverSelection || hovered}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={selectionAccessibilityLabel}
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
              {isSelected ? <Icon.Check color={colors.text.inverted} size={16} aria-hidden /> : <SelectionCircle />}
            </SelectionButton>
          ) : null}
        </TileFrame>
      </GestureDetector>
    </TileCell>
  );
});

export const GalleryGrid = memo(function GalleryGrid({
  ref,
  virtualize = false,
  galleryGroups,
  columnCount,
  isSelectionMode,
  photoIndexByKey,
  selectedItemKeys,
  scrollViewRef,
  scrollMetricsRef,
  onOpenAlbum,
  onSelectPhoto,
  onToggleItemSelection,
  onScrollToOffset,
  onItemFocus,
  preferredItemKey,
}: {
  ref?: Ref<GalleryGridHandle>;
  virtualize?: boolean;
  galleryGroups: GalleryGroup[];
  columnCount: number;
  isSelectionMode: boolean;
  photoIndexByKey: Map<string, number>;
  selectedItemKeys: Set<string>;
  scrollViewRef: RefObject<ScrollView | null>;
  scrollMetricsRef: RefObject<GalleryScrollMetrics>;
  onOpenAlbum: (item: GalleryAlbumItem) => void;
  onSelectPhoto: (index: number | null) => void;
  onToggleItemSelection: (item: GalleryItem) => void;
  onScrollToOffset: (offsetY: number) => void;
  onItemFocus: (itemKey: string) => void;
  preferredItemKey: string | null;
}) {
  const groupsRef = useRef<View>(null);
  const [originY, setOriginY] = useState(0);
  const [groupLayouts, setGroupLayouts] = useState<Record<string, { y: number; gridY: number; width: number }>>({});
  const [viewport, setViewport] = useState(() => ({ ...scrollMetricsRef.current }));
  const windowed = virtualize && !isSelectionMode && Platform.OS !== 'web' && !Platform.isTV;
  const viewportStep = (groupLayouts[galleryGroups[0]?.key ?? '']?.width ?? 0) / columnCount || 1;

  useEffect(() => {
    if (windowed) setViewport({ ...scrollMetricsRef.current });
  }, [scrollMetricsRef, windowed]);

  useImperativeHandle(
    ref,
    () => ({
      updateViewport() {
        if (!windowed) return;
        const next = scrollMetricsRef.current;
        setViewport((current) =>
          current.viewportHeight === next.viewportHeight &&
          Math.floor(current.offsetY / viewportStep) === Math.floor(next.offsetY / viewportStep)
            ? current
            : { ...next }
        );
      },
    }),
    [scrollMetricsRef, viewportStep, windowed]
  );

  const updateGroupLayout = (key: string, update: Partial<{ y: number; gridY: number; width: number }>) => {
    if (!virtualize || Platform.OS === 'web' || Platform.isTV) return;
    setGroupLayouts((current) => {
      const previous = current[key] ?? { y: 0, gridY: 0, width: 0 };
      const next = { ...previous, ...update };
      return previous.y === next.y && previous.gridY === next.gridY && previous.width === next.width
        ? current
        : { ...current, [key]: next };
    });
  };
  const tileRegistryRef = useRef(new Map<string, TileRegistration>());
  const selectedItemKeysRef = useRef(selectedItemKeys);
  const toggleItemSelectionRef = useRef(onToggleItemSelection);
  const scrollToOffsetRef = useRef(onScrollToOffset);
  const savedBodyUserSelectRef = useRef<string | null>(null);
  const dragStateRef = useRef({
    active: false,
    frameId: null as number | null,
    hasRootMeasurement: false,
    hasViewportMeasurement: false,
    lastPoint: null as DragPoint | null,
    previousFrameAt: null as number | null,
    rootX: 0,
    rootY: 0,
    selectionIntent: true,
    sourceKey: null as string | null,
    startScrollY: 0,
    targetScrollY: 0,
    viewportHeight: 0,
    viewportTop: 0,
    visitedKeys: new Set<string>(),
  });

  selectedItemKeysRef.current = selectedItemKeys;
  toggleItemSelectionRef.current = onToggleItemSelection;
  scrollToOffsetRef.current = onScrollToOffset;

  const setWebSelectionProtection = useCallback((enabled: boolean) => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
      return;
    }

    if (enabled) {
      if (savedBodyUserSelectRef.current === null) {
        savedBodyUserSelectRef.current = document.body.style.userSelect;
        document.body.style.userSelect = 'none';
        window.getSelection()?.removeAllRanges();
      }
      return;
    }

    if (savedBodyUserSelectRef.current !== null) {
      document.body.style.userSelect = savedBodyUserSelectRef.current;
      savedBodyUserSelectRef.current = null;
    }
  }, []);

  const endSelectionDrag = useCallback(
    (sourceKey?: string) => {
      const state = dragStateRef.current;
      if (!state.active || (sourceKey && state.sourceKey !== sourceKey)) {
        return;
      }

      state.active = false;
      state.sourceKey = null;
      state.lastPoint = null;
      state.previousFrameAt = null;
      state.hasRootMeasurement = false;
      state.hasViewportMeasurement = false;
      state.visitedKeys.clear();

      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }

      setWebSelectionProtection(false);
    },
    [setWebSelectionProtection]
  );

  const processSelectionPoint = useCallback(() => {
    const state = dragStateRef.current;
    const point = state.lastPoint;
    if (
      !state.active ||
      !point ||
      !state.hasRootMeasurement ||
      !state.hasViewportMeasurement ||
      point.y < state.viewportTop ||
      point.y > state.viewportTop + state.viewportHeight
    ) {
      return;
    }

    const rootY = state.rootY - (scrollMetricsRef.current.offsetY - state.startScrollY);
    const x = point.x - state.rootX;
    const y = point.y - rootY;

    for (const [key, registration] of tileRegistryRef.current) {
      const { bounds, item } = registration;
      if (
        x < bounds.x ||
        x > bounds.x + bounds.width ||
        y < bounds.y ||
        y > bounds.y + bounds.height ||
        state.visitedKeys.has(key)
      ) {
        continue;
      }

      state.visitedKeys.add(key);
      if (selectedItemKeysRef.current.has(key) !== state.selectionIntent) {
        toggleItemSelectionRef.current(item);
      }
      return;
    }
  }, [scrollMetricsRef]);

  const measureSelectionDrag = useCallback(
    (itemKey: string) => {
      const state = dragStateRef.current;
      if (!state.active || state.sourceKey !== itemKey) {
        return;
      }

      groupsRef.current?.measureInWindow((x, y) => {
        if (!state.active || state.sourceKey !== itemKey) {
          return;
        }
        state.rootX = x;
        state.rootY = y;
        state.startScrollY = scrollMetricsRef.current.offsetY;
        state.hasRootMeasurement = true;
        processSelectionPoint();
      });
      scrollViewRef.current?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
        if (!state.active || state.sourceKey !== itemKey) {
          return;
        }
        state.viewportTop = y;
        state.viewportHeight = height;
        state.hasViewportMeasurement = true;
        processSelectionPoint();
      });
    },
    [processSelectionPoint, scrollMetricsRef, scrollViewRef]
  );

  const startSelectionDrag = useCallback(
    (item: GalleryItem, itemKey: string, point: DragPoint) => {
      const state = dragStateRef.current;
      if (state.active) {
        return;
      }

      const metrics = scrollMetricsRef.current;
      state.active = true;
      state.frameId = null;
      state.hasRootMeasurement = false;
      state.hasViewportMeasurement = false;
      state.lastPoint = point;
      state.previousFrameAt = null;
      state.rootX = 0;
      state.rootY = 0;
      state.selectionIntent = !selectedItemKeysRef.current.has(itemKey);
      state.sourceKey = itemKey;
      state.startScrollY = metrics.offsetY;
      state.targetScrollY = metrics.offsetY;
      state.viewportHeight = 0;
      state.viewportTop = 0;
      state.visitedKeys = new Set([itemKey]);

      if (selectedItemKeysRef.current.has(itemKey) !== state.selectionIntent) {
        toggleItemSelectionRef.current(item);
      }
      setWebSelectionProtection(true);

      measureSelectionDrag(itemKey);

      const frame = (frameAt: number) => {
        const current = dragStateRef.current;
        if (!current.active || current.sourceKey !== itemKey) {
          current.frameId = null;
          return;
        }

        const elapsedMs =
          current.previousFrameAt === null
            ? 1000 / 60
            : Math.min(frameAt - current.previousFrameAt, AUTO_SCROLL_FRAME_DELTA_MS);
        current.previousFrameAt = frameAt;

        if (current.hasViewportMeasurement && current.lastPoint) {
          const viewportBottom = current.viewportTop + current.viewportHeight;
          let speed = 0;

          if (current.lastPoint.y <= current.viewportTop + AUTO_SCROLL_EDGE_PX) {
            const distance = Math.max(0, current.lastPoint.y - current.viewportTop);
            speed = -AUTO_SCROLL_MAX_PX_PER_SECOND * (1 - distance / AUTO_SCROLL_EDGE_PX);
          } else if (current.lastPoint.y >= viewportBottom - AUTO_SCROLL_EDGE_PX) {
            const distance = Math.max(0, viewportBottom - current.lastPoint.y);
            speed = AUTO_SCROLL_MAX_PX_PER_SECOND * (1 - distance / AUTO_SCROLL_EDGE_PX);
          }

          if (speed !== 0) {
            const latestMetrics = scrollMetricsRef.current;
            const maxScrollY = Math.max(0, latestMetrics.contentHeight - latestMetrics.viewportHeight);
            const nextScrollY = Math.max(0, Math.min(maxScrollY, current.targetScrollY + (speed * elapsedMs) / 1000));

            if (nextScrollY !== current.targetScrollY) {
              current.targetScrollY = nextScrollY;
              scrollToOffsetRef.current(nextScrollY);
            }
          }
        }

        processSelectionPoint();
        current.frameId = requestAnimationFrame(frame);
      };

      state.frameId = requestAnimationFrame(frame);
    },
    [measureSelectionDrag, processSelectionPoint, scrollMetricsRef, setWebSelectionProtection]
  );

  const moveSelectionDrag = useCallback(
    (itemKey: string, point: DragPoint) => {
      const state = dragStateRef.current;
      if (!state.active || state.sourceKey !== itemKey) {
        return;
      }
      state.lastPoint = point;
      processSelectionPoint();
    },
    [processSelectionPoint]
  );

  const registerTile = useCallback((itemKey: string, item: GalleryItem, bounds: TileBounds) => {
    tileRegistryRef.current.set(itemKey, { item, bounds });
  }, []);

  const unregisterTile = useCallback((itemKey: string) => {
    tileRegistryRef.current.delete(itemKey);
  }, []);

  useEffect(() => {
    const cancel = () => endSelectionDrag();
    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        cancel();
      }
    });

    if (Platform.OS !== 'web') {
      return () => {
        cancel();
        appStateSubscription.remove();
      };
    }

    const preventActiveDrag = (event: DragEvent) => {
      if (dragStateRef.current.active) {
        event.preventDefault();
      }
    };
    const preventActiveTouchMove = (event: TouchEvent) => {
      if (dragStateRef.current.active && event.cancelable) {
        event.preventDefault();
      }
    };
    const preventActiveContextMenu = (event: MouseEvent) => {
      if (dragStateRef.current.active) {
        event.preventDefault();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        cancel();
      }
    };

    document.addEventListener('dragstart', preventActiveDrag, true);
    document.addEventListener('touchmove', preventActiveTouchMove, { capture: true, passive: false });
    document.addEventListener('contextmenu', preventActiveContextMenu, true);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', cancel);

    return () => {
      cancel();
      appStateSubscription.remove();
      document.removeEventListener('dragstart', preventActiveDrag, true);
      document.removeEventListener('touchmove', preventActiveTouchMove, true);
      document.removeEventListener('contextmenu', preventActiveContextMenu, true);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', cancel);
    };
  }, [endSelectionDrag]);

  useEffect(() => {
    const sourceKey = dragStateRef.current.sourceKey;
    if (dragStateRef.current.active && sourceKey) {
      measureSelectionDrag(sourceKey);
    }
  }, [columnCount, galleryGroups, isSelectionMode, measureSelectionDrag]);

  const itemKeys = galleryGroups.flatMap((group) => group.items.map((item) => `${item.serverId}:${item.id}`));
  const effectivePreferredItemKey =
    preferredItemKey && itemKeys.includes(preferredItemKey) ? preferredItemKey : (itemKeys[0] ?? null);

  const content = (
    <Groups
      ref={groupsRef}
      collapsable={false}
      onLayout={virtualize ? (event) => setOriginY(event.nativeEvent.layout.y) : undefined}
    >
      {galleryGroups.map((group) => {
        const layout = groupLayouts[group.key];
        const rowHeight = layout ? layout.width / columnCount : 0;
        const window = windowed
          ? getGalleryRowWindow(
              group.items.length,
              columnCount,
              rowHeight,
              originY + (layout?.y ?? 0) + (layout?.gridY ?? 0),
              viewport.offsetY,
              viewport.viewportHeight
            )
          : null;
        const visibleItems = window
          ? group.items.slice(window.start * columnCount, window.end * columnCount)
          : group.items;
        return (
          <View
            key={group.key}
            onLayout={
              virtualize ? (event) => updateGroupLayout(group.key, { y: event.nativeEvent.layout.y }) : undefined
            }
          >
            {group.label ? (
              <GroupHeading>
                <Text.H3>{group.label}</Text.H3>
                <GroupDivider />
              </GroupHeading>
            ) : null}
            <Grid
              onLayout={
                virtualize
                  ? (event) =>
                      updateGroupLayout(group.key, {
                        gridY: event.nativeEvent.layout.y,
                        width: event.nativeEvent.layout.width,
                      })
                  : undefined
              }
              style={window ? { height: window.height, alignContent: 'flex-start' } : undefined}
            >
              {window && window.start > 0 ? <View style={{ width: '100%', height: window.start * rowHeight }} /> : null}
              {visibleItems.map((item) => {
                const itemKey = `${item.serverId}:${item.id}`;
                return (
                  <GalleryTile
                    key={itemKey}
                    item={item}
                    itemKey={itemKey}
                    columnCount={columnCount}
                    isSelected={selectedItemKeys.has(itemKey)}
                    isSelectionMode={isSelectionMode}
                    photoIndex={
                      item.type === 'photo' || item.type === 'device-photo'
                        ? (photoIndexByKey.get(itemKey) ?? null)
                        : null
                    }
                    rootRef={groupsRef}
                    onOpenAlbum={onOpenAlbum}
                    onSelectPhoto={onSelectPhoto}
                    onToggleItemSelection={onToggleItemSelection}
                    onRegisterTile={registerTile}
                    onUnregisterTile={unregisterTile}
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

  return Platform.isTV ? <TVFocusGuideView autoFocus>{content}</TVFocusGuideView> : content;
});
