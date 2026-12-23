import { requireNativeView } from 'expo';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Platform, type ViewProps } from 'react-native';
import type { DeviceMediaItem } from '@/lib/device-media-library';
import { galleryThumbnailUri } from '@/utils/gallery-feed-merge';
import type { GalleryAlbumItem, GalleryDevicePhotoItem, GalleryPhotoItem } from './GalleryBrowserGrid';

type PreviewSize = { width: number; height: number };

type CameraRollProps = ViewProps & {
  asset: { id: string; version: string; video: boolean; jpeg: boolean; preview: boolean; detail: boolean };
  onError: () => void;
  onPreviewSize?: (event: { nativeEvent: PreviewSize }) => void;
};

let NativeImage: ComponentType<CameraRollProps> | undefined;
const fill = { width: '100%', height: '100%' } as const;

export const phoneImageKey = (item: DeviceMediaItem) =>
  JSON.stringify([item.id, item.modificationTime, item.changeVersion, item.uri]);

export function PhoneImage({
  item,
  preview = false,
  detail = false,
  onSize,
  onError,
}: {
  item: DeviceMediaItem;
  preview?: boolean;
  detail?: boolean;
  onSize?: (size: PreviewSize) => void;
  onError: () => void;
}) {
  const version = phoneImageKey(item);
  const id = item.platformAssetId;
  const video = item.type === 'video';
  const jpeg = /\.jpe?g$/i.test(item.filename);
  const asset = useMemo(
    () => ({ id, version, video, jpeg, preview, detail }),
    [id, version, video, jpeg, preview, detail]
  );
  const uri = item.uri!;
  const source = useMemo(() => ({ uri, cacheKey: version }), [uri, version]);
  if (Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 29)) {
    // Don't register a native view on web, TV or in Expo Go.
    NativeImage ??= requireNativeView<CameraRollProps>(
      Platform.OS === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync'
    );
    return (
      <NativeImage
        asset={asset}
        accessibilityLabel={preview ? item.filename : undefined}
        style={fill}
        onPreviewSize={onSize && (({ nativeEvent }) => onSize(nativeEvent))}
        onError={onError}
      />
    );
  }
  return (
    <Image
      source={source}
      accessibilityLabel={preview ? item.filename : undefined}
      cachePolicy="memory"
      allowDownscaling
      enforceEarlyResizing
      recyclingKey={version}
      contentFit={preview ? 'contain' : 'cover'}
      onLoad={onSize && (({ source }) => onSize(source))}
      onError={onError}
      transition={0}
      style={fill}
    />
  );
}

export function useThumbnailSource(
  item?: GalleryPhotoItem | GalleryAlbumItem,
  backup?: GalleryDevicePhotoItem['backupThumbnail']
) {
  const uri = item ? galleryThumbnailUri(item) : backup?.uri;
  const authorization = item?.headers?.Authorization ?? backup?.authorization;
  const version = item?.thumbnailVersion ?? item?.contentVersion;
  const cacheKey =
    uri &&
    JSON.stringify([
      'thumbnail',
      item?.serverId ?? backup?.serverId,
      item?.accountId ?? backup?.accountId,
      uri,
      version,
    ]);
  return useMemo(
    () => (uri && cacheKey && authorization ? { uri, cacheKey, headers: { Authorization: authorization } } : null),
    [uri, cacheKey, authorization]
  );
}

export function RemoteThumbnail({
  source,
  thumbHash,
  versioned,
  onError,
  fit = 'cover',
}: {
  source: NonNullable<ReturnType<typeof useThumbnailSource>>;
  thumbHash?: string;
  versioned: boolean;
  onError?: () => void;
  fit?: 'cover' | 'contain';
}) {
  const sharp = useRef(false);
  const [blur, setBlur] = useState(false);
  useEffect(() => {
    if (!thumbHash || sharp.current) return;
    // Start the authenticated image immediately. Give a memory/disk hit the first
    // frame, and never replace the source prop to insert a late placeholder.
    let live = true;
    const timer = setTimeout(async () => {
      if (sharp.current) return;
      const cached = Platform.OS !== 'web' && (await Image.getCachePathAsync(source.cacheKey).catch(() => null));
      if (live && !sharp.current && !cached) setBlur(true);
    }, 60);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source.cacheKey, thumbHash]);

  return (
    <>
      {blur && thumbHash && (
        <Image source={{ thumbhash: thumbHash }} contentFit={fit} style={{ position: 'absolute', ...fill }} />
      )}
      <Image
        source={source}
        cachePolicy={versioned ? 'memory-disk' : 'none'}
        allowDownscaling
        recyclingKey={source.cacheKey}
        contentFit={fit}
        transition={0}
        style={fill}
        onError={onError}
        onDisplay={() => {
          sharp.current = true;
          setBlur(false);
        }}
      />
    </>
  );
}
