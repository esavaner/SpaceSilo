import type {
  Asset as LibraryAsset,
  AssetInfo as LibraryAssetInfo,
  AssetsOptions,
  PermissionResponse,
} from 'expo-media-library/legacy';
import { File } from 'expo-file-system';
import {
  compareText,
  DEVICE_MEDIA_COMPONENT_MAX,
  DEVICE_MEDIA_FILENAME,
  DEVICE_MEDIA_FILENAME_MAX,
  DEVICE_MEDIA_ROLE,
  getMediaFileStem,
  RAW_IMAGE_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  SUPPORTED_VIDEO_EXTENSIONS,
} from '@repo/shared/common';
import { Platform } from 'react-native';
import type { DeviceMediaBaseline } from './device-media-baseline';
import { readDeviceMediaHashes, supportsDeviceMediaStore, writeDeviceMediaHashes } from './device-media-store';

type MediaHashModule = {
  contentSize(uri: string, modified: number | null): Promise<number | null>;
  hash(id: number, uri: string, size: number, assetId: string, modified: number | null): Promise<string | null>;
  cancel(id: number): Promise<void>;
};

function mediaHashModule() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireNativeModule } = require('expo') as typeof import('expo');
  return requireNativeModule<MediaHashModule>('SpaceSiloMediaHash');
}

let nextHashId = 0;

const ASSET_NORMALIZATION_CONCURRENCY = 12;
type DeviceMediaLibrary = typeof import('expo-media-library/legacy');
type DeviceMediaLibraryAsset = LibraryAsset & {
  size?: number | null;
  pairedSize?: number;
  changeVersion?: string;
};

const loadDeviceMediaLibrary = async (): Promise<DeviceMediaLibrary> => {
  // Stay lazy for TV/web without invoking Metro's async development-bundle loader.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-media-library/legacy') as DeviceMediaLibrary;
};

export type DeviceMediaPermissionStatus = 'granted' | 'limited' | 'denied' | 'undetermined';

export type DeviceMediaPermissionState = {
  status: DeviceMediaPermissionStatus;
  accessPrivileges: 'all' | 'limited' | 'none' | null;
  canAskAgain: boolean;
  granted: boolean;
};

export type DeviceMediaLibraryChangeSignal = {
  hasIncrementalChanges: boolean;
  requiresPermissionRefresh: boolean;
  insertedAssetIds: string[];
  deletedAssetIds: string[];
  updatedAssetIds: string[];
};

export type DeviceMediaSourceAlbum = {
  id: string;
  title: string;
  assetCount?: number;
};

export type DeviceMediaType = 'photo' | 'video' | 'unknown';
export type DeviceMediaAvailability = 'available' | 'unavailable' | 'unresolvable';
export type DeviceMediaPlatform = 'ios' | 'android' | 'web' | 'other';

type DeviceMediaBase = {
  platformAssetId: string;
  platform: DeviceMediaPlatform;
  uri: string | null;
  filename: string;
  type: DeviceMediaType;
  size: number | null;
  creationTime: number | null;
  modificationTime: number | null;
  // Only provider evidence can distinguish two revisions with identical sizes and dates.
  changeVersion?: string;
  sourceAlbums: DeviceMediaSourceAlbum[];
  availability: DeviceMediaAvailability;
};

export type DeviceMediaAsset = DeviceMediaBase & {
  identity: string;
  inCloud: boolean;
  mediaSubtypes: string[];
  detailsResolved?: boolean;
  pairedAsset?: DeviceMediaComponent;
};

export type DeviceMediaComponentRole =
  'main' | 'live-photo-video' | 'paired-video' | 'xmp' | 'raw' | 'unknown-companion';

export type DeviceMediaComponent = Omit<DeviceMediaAsset, 'pairedAsset'> & {
  role: DeviceMediaComponentRole;
};

export type DeviceMediaItem = DeviceMediaBase & {
  unsupported?: boolean;
  id: string;
  components: DeviceMediaComponent[];
  pairedAsset?: DeviceMediaComponent;
};

export function getDeviceMediaManifestRole(component: DeviceMediaComponent): string {
  switch (component.role) {
    case 'main':
      return 'main';
    case 'live-photo-video':
    case 'paired-video':
      return 'paired-video';
    case 'xmp':
      return 'sidecar:xmp';
    case 'raw':
    case 'unknown-companion':
      return `sidecar:${getFileExtension(component.filename) || 'unknown'}`;
  }
}

export const getDeviceMediaSourceId = (item: DeviceMediaItem) =>
  item.sourceAlbums.find((album) => album.id.trim())?.id.trim() || `${item.platform}:library`;

export const getDeviceMediaItemSourceIdentity = (item: DeviceMediaItem) =>
  JSON.stringify(
    item.components.map((c) => [c.identity, c.role, c.filename, c.modificationTime, c.size, c.changeVersion])
  );

export type ListDeviceMediaOptions = {
  cursor?: string;
  limit?: number;
  scope?: { albumId: string } | 'camera-roll';
  resolveDetails?: boolean;
  companions?: CompanionIndex;
  cameraRollIds?: string[];
  shouldContinue?: () => boolean;
};

export type DeviceMediaPage = {
  items: DeviceMediaItem[];
  assetIds?: string[];
  companions?: CompanionIndex;
  cursor: string | null;
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
  permission: DeviceMediaPermissionState;
  error?: 'permission-denied' | 'enumeration-failed';
};

export type DeviceMediaHashStatus = 'hashed' | 'cached' | 'unavailable' | 'unresolvable';

export type DeviceMediaHashReason = 'in-cloud' | 'missing-local-file' | 'no-uri' | 'file-info' | 'read-error';

export type DeviceMediaHashResult = {
  status: DeviceMediaHashStatus;
  cacheKey: string;
  sha256?: string;
  size?: number;
  reason?: DeviceMediaHashReason;
};

export type DeviceMediaComponentHashResult = {
  componentId: string;
  role: DeviceMediaComponentRole;
  result: DeviceMediaHashResult;
};

export type DeviceMediaItemHashResult = {
  itemId: string;
  item: DeviceMediaItem;
  complete: boolean;
  availability: DeviceMediaAvailability;
  componentResults: DeviceMediaComponentHashResult[];
};

const isSupportedDevicePlatform = supportsDeviceMediaStore;

function getDevicePlatform(): DeviceMediaPlatform {
  if (Platform.OS === 'ios') return 'ios';
  if (Platform.OS === 'android') return 'android';
  if (Platform.OS === 'web') return 'web';
  return 'other';
}

function normalizePermission(permission: PermissionResponse): DeviceMediaPermissionState {
  const accessPrivileges = permission.accessPrivileges ?? null;
  let status: DeviceMediaPermissionStatus;

  // Android reports no current access even before the first permission request.
  if (permission.status === 'undetermined') {
    status = 'undetermined';
  } else if (accessPrivileges === 'none') {
    status = 'denied';
  } else if (accessPrivileges === 'limited') {
    status = 'limited';
  } else if (permission.status === 'granted') {
    status = 'granted';
  } else {
    status = 'denied';
  }

  return {
    status,
    accessPrivileges,
    canAskAgain: permission.canAskAgain ?? false,
    granted: status === 'granted' || status === 'limited',
  };
}

function deniedPermission(): DeviceMediaPermissionState {
  return {
    status: 'denied',
    accessPrivileges: 'none',
    canAskAgain: false,
    granted: false,
  };
}

export async function readDeviceMediaPermission(): Promise<DeviceMediaPermissionState> {
  if (!isSupportedDevicePlatform()) {
    return deniedPermission();
  }

  const { getPermissionsAsync } = await loadDeviceMediaLibrary();
  const permission = await getPermissionsAsync(false, ['photo', 'video']);
  return normalizePermission(permission);
}

export async function requestDeviceMediaPermission(): Promise<DeviceMediaPermissionState> {
  if (!isSupportedDevicePlatform()) {
    return deniedPermission();
  }

  const { requestPermissionsAsync } = await loadDeviceMediaLibrary();
  const permission = await requestPermissionsAsync(false, ['photo', 'video']);
  return normalizePermission(permission);
}

export async function openLimitedDeviceMediaPicker(): Promise<DeviceMediaPermissionState> {
  if (!isSupportedDevicePlatform()) {
    return deniedPermission();
  }

  const current = await readDeviceMediaPermission();
  if (current.status !== 'limited') {
    return current;
  }

  try {
    const { presentPermissionsPickerAsync } = await loadDeviceMediaLibrary();
    await presentPermissionsPickerAsync(['photo', 'video']);
  } catch {
    return readDeviceMediaPermission();
  }

  return readDeviceMediaPermission();
}

export async function listDeviceMediaAlbums(): Promise<{
  permission: DeviceMediaPermissionState;
  albums: DeviceMediaSourceAlbum[];
}> {
  const permission = await readDeviceMediaPermission();
  if (!permission.granted) return { permission, albums: [] };
  try {
    const { getAlbumsAsync } = await loadDeviceMediaLibrary();
    const albums = await getAlbumsAsync({ includeSmartAlbums: true });
    return {
      permission,
      albums: albums
        .map((album) => ({
          id: album.id,
          title: album.title,
          assetCount: album.assetCount,
        }))
        .sort((left, right) => left.title.localeCompare(right.title)),
    };
  } catch (error) {
    console.error('Failed to enumerate device media albums', error);
    return { permission: await readDeviceMediaPermission(), albums: [] };
  }
}

export function subscribeDeviceMediaLibrary(listener: (signal: DeviceMediaLibraryChangeSignal) => void): () => void {
  if (!isSupportedDevicePlatform()) {
    return () => {};
  }

  let canceled = false;
  let remove: (() => void) | undefined;
  void loadDeviceMediaLibrary()
    .then(({ addListener }) => {
      if (canceled) return;
      const subscription = addListener((event) => {
        listener({
          hasIncrementalChanges: event.hasIncrementalChanges,
          requiresPermissionRefresh: !event.hasIncrementalChanges,
          insertedAssetIds: (event.insertedAssets ?? []).map((asset) => asset.id),
          deletedAssetIds: (event.deletedAssets ?? []).map((asset) => asset.id),
          updatedAssetIds: (event.updatedAssets ?? []).map((asset) => asset.id),
        });
      });
      remove = () => subscription.remove();
    })
    .catch((error) => console.error('Failed to initialize device media change listener', error));

  return () => {
    canceled = true;
    remove?.();
  };
}

export const getDeviceMediaFilenameStem = (filename: string) => getMediaFileStem(filename).toLowerCase();

function getFilenameFromUri(uri: string): string {
  try {
    const withoutQuery = uri.split(/[?#]/, 1)[0];
    const encodedName = withoutQuery.split('/').pop() ?? '';
    return decodeURIComponent(encodedName);
  } catch {
    return uri;
  }
}

const getFileExtension = (filename: string) => {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
};

const RAW_EXTENSIONS = new Set([
  ...Array.from(RAW_IMAGE_EXTENSIONS, (extension) => extension.slice(1)),
  '3fr',
  'ari',
  'bay',
  'braw',
  'cap',
  'crw',
  'dcr',
  'eip',
  'erf',
  'fff',
  'gpr',
  'iiq',
  'k25',
  'kdc',
  'mdc',
  'mef',
  'mos',
  'mrw',
  'nrw',
  'pef',
  'pxn',
  'r3d',
  'raw',
  'rwz',
  'sr2',
  'srf',
  'srw',
  'x3f',
]);

function companionRole(candidate: DeviceMediaAsset): DeviceMediaComponentRole {
  const extension = getFileExtension(candidate.filename);
  if (extension === 'xmp') return 'xmp';
  if (RAW_EXTENSIONS.has(extension)) return 'raw';
  if (SUPPORTED_VIDEO_EXTENSIONS.has('.' + extension)) return 'paired-video';
  return 'unknown-companion';
}

export const isStandalonePhoto = (item: DeviceMediaItem) =>
  !item.unsupported &&
  item.type === 'photo' &&
  item.components.length === 1 &&
  !RAW_EXTENSIONS.has(getFileExtension(item.filename));

function toComponent(
  { pairedAsset: _pairedAsset, ...asset }: DeviceMediaAsset,
  role: DeviceMediaComponentRole
): DeviceMediaComponent {
  return {
    ...asset,
    sourceAlbums: [...asset.sourceAlbums],
    mediaSubtypes: [...asset.mediaSubtypes],
    role,
  };
}

function worstAvailability(assets: Array<{ availability: DeviceMediaAvailability }>): DeviceMediaAvailability {
  if (assets.some((asset) => asset.availability === 'unresolvable')) return 'unresolvable';
  if (assets.some((asset) => asset.availability === 'unavailable')) return 'unavailable';
  return 'available';
}

// Source IDs are opaque. Two different buckets can have the same title.
function groupKey(sourceId: string, filename: string) {
  return JSON.stringify([sourceId, getDeviceMediaFilenameStem(filename)]);
}

function createDeviceMediaItem(
  main: DeviceMediaAsset,
  companions: DeviceMediaAsset[],
  unsupported = false
): DeviceMediaItem {
  const components = [toComponent(main, 'main')];
  if (main.pairedAsset) components.push(main.pairedAsset);
  for (const asset of companions) components.push(toComponent(asset, companionRole(asset)));

  // The server publishes a single stem with one file per extension.
  const extensions = new Set(components.map((part) => getFileExtension(part.filename)));
  unsupported ||=
    components.length > DEVICE_MEDIA_COMPONENT_MAX ||
    extensions.size !== components.length ||
    extensions.has('') ||
    components.some(
      (part) =>
        !DEVICE_MEDIA_ROLE.test(getDeviceMediaManifestRole(part)) ||
        part.filename.length > DEVICE_MEDIA_FILENAME_MAX ||
        !DEVICE_MEDIA_FILENAME.test(part.filename)
    );

  return {
    id: `${main.pairedAsset ? 'live-photo' : 'media'}:${main.identity}`,
    platformAssetId: main.platformAssetId,
    platform: main.platform,
    uri: main.uri,
    filename: main.filename,
    type: main.type,
    size: main.size,
    creationTime: main.creationTime,
    modificationTime: main.modificationTime,
    changeVersion: main.changeVersion,
    sourceAlbums: main.sourceAlbums,
    availability: unsupported ? 'unresolvable' : worstAvailability(components),
    unsupported,
    components,
    pairedAsset: components.find((c) => c.role === 'live-photo-video' || c.role === 'paired-video'),
  };
}

export function groupDeviceMediaAssets(assets: DeviceMediaAsset[]): DeviceMediaItem[] {
  const groups = new Map<string, DeviceMediaAsset[]>();
  for (const asset of assets) {
    const key = groupKey(asset.sourceAlbums[0]?.id ?? asset.identity, asset.filename);
    const group = groups.get(key);
    if (group) group.push(asset);
    else groups.set(key, [asset]);
  }
  const items = new Map<string, DeviceMediaItem>();
  for (const group of groups.values()) {
    // Pick the same owner and upload positions regardless of which page we read first.
    group.sort((a, b) => compareText(a.identity, b.identity));
    const images = group.filter((asset) => SUPPORTED_IMAGE_EXTENSIONS.has('.' + getFileExtension(asset.filename)));
    const photos = images.filter((asset) => companionRole(asset) !== 'raw');
    const originals = photos.length
      ? photos
      : images.length
        ? images
        : group.filter((asset) => companionRole(asset) === 'paired-video');
    const companions = group.filter((asset) => !originals.includes(asset));
    if (!originals.length || (originals.length > 1 && companions.length)) {
      // No safe owner for these sidecars. Keep every file visible and retryable.
      for (const asset of group) items.set(asset.identity, createDeviceMediaItem(asset, [], true));
    } else {
      for (const main of originals) items.set(main.identity, createDeviceMediaItem(main, companions));
    }
  }
  return assets.flatMap((asset) => items.get(asset.identity) ?? []);
}

export function appendDeviceMediaItems(current: DeviceMediaItem[], next: DeviceMediaItem[]): DeviceMediaItem[] {
  if (next.length === 0) return current;
  const knownIds = new Set(current.map((item) => item.id));
  const additions = next.filter((item) => {
    if (knownIds.has(item.id)) return false;
    knownIds.add(item.id);
    return true;
  });
  return additions.length > 0 ? [...current, ...additions] : current;
}

export function buildDeviceMediaHashCacheKey(
  asset: Pick<DeviceMediaAsset, 'platformAssetId' | 'size' | 'modificationTime' | 'changeVersion'>
): string {
  return JSON.stringify([asset.platformAssetId, asset.size, asset.modificationTime, asset.changeVersion]);
}

function isLocalUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}

function chooseLocalAssetUri(nextUri: string, legacyLocalUri?: string | null): string | null {
  if (legacyLocalUri && isLocalUri(legacyLocalUri)) return legacyLocalUri;
  if (nextUri && isLocalUri(nextUri)) return nextUri;
  if (legacyLocalUri) return legacyLocalUri;
  if (nextUri) return nextUri;
  return null;
}

function inspectLocalFile(
  uri: string | null,
  inCloud: boolean,
  expectedModified?: number | null,
  requireTimestamp = false
): { size: number | null; availability: DeviceMediaAvailability } {
  if (!uri) {
    return { size: null, availability: 'unresolvable' };
  }
  if (inCloud && !isLocalUri(uri)) {
    return { size: null, availability: 'unavailable' };
  }

  try {
    const file = new File(uri);
    if (!file.exists) {
      return { size: null, availability: 'unavailable' };
    }
    const info = file.info();
    if (!info.exists) {
      return { size: null, availability: 'unavailable' };
    }
    // A queued Android item can still have old MediaStore metadata after an in-place edit.
    // iOS uses PhotoKit dates, which can differ from the exported file's timestamp.
    if (
      Platform.OS === 'android' &&
      expectedModified != null &&
      (info.modificationTime == null
        ? requireTimestamp
        : Math.floor(info.modificationTime / 1000) !== Math.floor(expectedModified / 1000))
    ) {
      return { size: null, availability: 'unresolvable' };
    }
    if (typeof info.size === 'number' && info.size >= 0) {
      return { size: info.size, availability: 'available' };
    }
    return { size: null, availability: 'unresolvable' };
  } catch {
    return { size: null, availability: 'unresolvable' };
  }
}

async function normalizeDeviceMediaAsset(
  asset: DeviceMediaLibraryAsset,
  resolveDetails = true,
  providedInfo?: LibraryAssetInfo
): Promise<DeviceMediaAsset> {
  let info: LibraryAssetInfo | null = providedInfo ?? null;
  if (resolveDetails && !info && Platform.OS === 'ios') {
    try {
      const { getAssetInfoAsync } = await loadDeviceMediaLibrary();
      info = await getAssetInfoAsync(asset.id, { shouldDownloadFromNetwork: false });
    } catch {
      info = null;
    }
  }

  const platform = getDevicePlatform();
  const uri = chooseLocalAssetUri(asset.uri, info?.localUri);
  const inCloud = info?.isNetworkAsset === true;
  const mediaType: DeviceMediaType =
    asset.mediaType === 'photo'
      ? 'photo'
      : asset.mediaType === 'video' || asset.mediaType === 'pairedVideo'
        ? 'video'
        : 'unknown';
  // Both Expo pages and MediaStore changes read a missing DATE_TAKEN as zero.
  const rawCreationTime = info?.creationTime ?? asset.creationTime ?? null;
  const creationTime = platform === 'android' && rawCreationTime === 0 ? null : rawCreationTime;
  const modificationTime = info?.modificationTime ?? asset.modificationTime ?? null;
  const filename = info?.filename || asset.filename || (uri ? getFilenameFromUri(uri) : '') || 'unknown';
  const mediaSubtypes = [...new Set([...(asset.mediaSubtypes ?? []), ...(info?.mediaSubtypes ?? [])])];
  const sourceAlbums: DeviceMediaSourceAlbum[] = [
    {
      id: info?.albumId ?? asset.albumId ?? `${platform}:library`,
      title: info?.albumId ?? asset.albumId ?? 'Library',
    },
  ];
  const identity = `${platform}:${asset.id}`;
  const lightweightSize = typeof asset.size === 'number' && asset.size >= 0 ? asset.size : null;
  const localInfo =
    info || !uri
      ? inspectLocalFile(uri, inCloud && !isLocalUri(uri ?? ''))
      : { size: lightweightSize, availability: 'available' as const };

  const normalized: DeviceMediaAsset = {
    identity,
    platformAssetId: asset.id,
    platform,
    uri,
    filename,
    type: mediaType,
    size: localInfo.size,
    creationTime,
    modificationTime,
    changeVersion: asset.changeVersion,
    sourceAlbums,
    availability: localInfo.availability,
    inCloud,
    mediaSubtypes,
    detailsResolved: Platform.OS !== 'ios' || Boolean(info),
  };

  const isLivePhoto = mediaSubtypes.includes('livePhoto');
  const pairedVideoAsset = info?.pairedVideoAsset;
  if (!isLivePhoto && !pairedVideoAsset) {
    return normalized;
  }

  let pairedInfo: Awaited<ReturnType<DeviceMediaLibrary['getAssetInfoAsync']>> | null = null;
  if (pairedVideoAsset) {
    try {
      const { getAssetInfoAsync } = await loadDeviceMediaLibrary();
      pairedInfo = await getAssetInfoAsync(pairedVideoAsset.id, { shouldDownloadFromNetwork: false });
    } catch {
      pairedInfo = null;
    }
  }
  const pairedUri = pairedVideoAsset ? chooseLocalAssetUri(pairedVideoAsset.uri, pairedInfo?.localUri) : null;
  const fallbackPairedFilename = `${getDeviceMediaFilenameStem(filename)}.mov`;
  const pairedInCloud = Boolean(pairedUri && pairedInfo?.isNetworkAsset === true);
  const pairedLocalInfo = pairedUri
    ? inspectLocalFile(pairedUri, pairedInCloud)
    : { size: null, availability: (info ? 'unresolvable' : 'available') as DeviceMediaAvailability };

  normalized.pairedAsset = {
    role: 'live-photo-video',
    identity: `${identity}:live-photo-video`,
    platformAssetId: `${asset.id}:live-photo-video`,
    platform,
    uri: pairedUri,
    filename: pairedUri
      ? pairedInfo?.filename || pairedVideoAsset?.filename || getFilenameFromUri(pairedUri) || fallbackPairedFilename
      : fallbackPairedFilename,
    type: 'video',
    size: info ? pairedLocalInfo.size : (asset.pairedSize ?? null),
    creationTime: pairedInfo?.creationTime ?? pairedVideoAsset?.creationTime ?? creationTime,
    modificationTime,
    changeVersion: asset.changeVersion,
    sourceAlbums: [...sourceAlbums],
    availability: pairedLocalInfo.availability,
    inCloud: pairedInCloud,
    mediaSubtypes: [],
    // Expo exports the paired video under a temporary ID. Its details come from the parent asset.
    detailsResolved: Platform.OS !== 'ios' || Boolean(info),
  };

  return normalized;
}

const isAndroidCameraAsset = (asset: Pick<LibraryAsset, 'uri'>) =>
  /^file:\/\/\/(?:storage\/(?:emulated\/\d+|[^/]+)|sdcard)\/DCIM\/Camera\/[^/]+$/i.test(asset.uri);

type CameraRollMember = DeviceMediaLibraryAsset;

export async function readCameraRollMembers(ids: string[], cameraOnly = true) {
  const members = new Map<string, CameraRollMember & { sourceId: string }>();
  if (!ids.length || !isSupportedDevicePlatform()) return members;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  const native = requireOptionalNativeModule?.<{
    cameraRollMembers(ids: string[]): Promise<CameraRollMember[]>;
  }>(Platform.OS === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync');
  if (!native?.cameraRollMembers) return members;
  for (let i = 0; i < ids.length; i += 100) {
    for (const asset of await native.cameraRollMembers(ids.slice(i, i + 100))) {
      if (Platform.OS === 'ios' || !cameraOnly || isAndroidCameraAsset(asset)) {
        members.set(asset.id, { ...asset, sourceId: asset.albumId ?? `${Platform.OS}:library` });
      }
    }
  }
  return members;
}

type LibraryChanges = {
  token: string;
  count?: number;
  assets?: DeviceMediaLibraryAsset[];
  changedIds?: string[];
};

// A missing method (older client), expired history or partial permission never
// establishes that the library was unchanged.
export function deviceMediaHistory() {
  if (!isSupportedDevicePlatform()) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  const native = requireOptionalNativeModule?.<{
    libraryChanges(previous: string | null, album: string | null): Promise<LibraryChanges | null>;
  }>(Platform.OS === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync');
  if (!native?.libraryChanges) return;
  return async (token: string | null, album: string | null) => {
    const permission = await readDeviceMediaPermission();
    if (!permission.granted || permission.accessPrivileges !== 'all') return;
    const result = await native.libraryChanges(token, album);
    if (!result?.token) return;
    const { assets, changedIds, count } = result;
    if (
      !assets ||
      assets.length > 100 ||
      (!album && Platform.OS === 'android' && !assets.every(isAndroidCameraAsset))
    ) {
      return { token: result.token, count, permission, items: undefined, changedIds: [] };
    }
    const normalized = await Promise.all(assets.map((asset) => normalizeDeviceMediaAsset(asset, false)));
    const items = groupDeviceMediaAssets(normalized);
    return { token: result.token, count, permission, items, changedIds: changedIds ?? assets.map(({ id }) => id) };
  };
}

async function fetchDeviceMediaPage(
  { getAlbumAsync, getAlbumsAsync, getAssetsAsync, MediaType, SortBy }: DeviceMediaLibrary,
  scope: ListDeviceMediaOptions['scope'],
  limit: number,
  cursor: string | null
): Promise<{ assets: DeviceMediaLibraryAsset[]; hasNextPage: boolean; endCursor?: string }> {
  const query: AssetsOptions = {
    first: limit,
    ...(cursor ? { after: cursor } : {}),
    mediaType: [MediaType.photo, MediaType.video, MediaType.unknown],
    sortBy: [[SortBy.creationTime, false]],
  };
  if (Platform.OS === 'ios' && scope) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireNativeModule } = require('expo') as typeof import('expo');
    const page = await requireNativeModule<{
      getAssets: (
        limit: number,
        cursor: string | null,
        albumId: string | null
      ) => Promise<{
        assets: LibraryAsset[];
        hasNextPage: boolean;
        endCursor?: string;
      }>;
    }>('SpaceSiloCameraRoll').getAssets(limit, cursor, scope === 'camera-roll' ? null : (scope?.albumId ?? null));
    return page;
  }
  if (scope !== 'camera-roll') {
    return getAssetsAsync({ ...query, ...(scope ? { album: scope.albumId } : {}) });
  }

  const fetchCameraBucket = async (album: string, after?: string) => {
    // DATE_TAKEN is null for imports without EXIF. Keep those pages ordered
    // by the same fallback the grid uses, instead of MediaStore insertion order.
    const page = await getAssetsAsync({
      ...query,
      album,
      after,
      sortBy: [
        [SortBy.creationTime, false],
        [SortBy.modificationTime, false],
      ],
    });
    return {
      ...page,
      assets: page.assets.filter(isAndroidCameraAsset),
      endCursor: page.hasNextPage && page.endCursor ? `${album}:${page.endCursor}` : undefined,
    };
  };
  if (cursor) {
    const separator = cursor.indexOf(':');
    if (separator <= 0 || separator === cursor.length - 1) throw new Error('Invalid Android Camera Roll cursor');
    return fetchCameraBucket(cursor.slice(0, separator), cursor.slice(separator + 1));
  }

  const candidate = await getAlbumAsync('Camera');
  if (candidate) {
    const page = await fetchCameraBucket(candidate.id);
    if (page.assets.length) return page;
    // Bucket names are not unique; look for the real camera if the first match lives elsewhere.
    for (const album of await getAlbumsAsync()) {
      if (album.id === candidate.id || album.title !== 'Camera') continue;
      const page = await fetchCameraBucket(album.id);
      if (page.assets.length) return page;
    }
  }
  return { assets: [], hasNextPage: false };
}

// The index belongs to one traversal, never to the account, queue or disk.
// Retain only repeated stems. A singleton has no cross-page work.
type CompanionIndex = {
  access: DeviceMediaPermissionState['accessPrivileges'];
  album?: string;
  groups: Map<string, DeviceMediaLibraryAsset[]>;
};

const libraryGroupKey = (asset: DeviceMediaLibraryAsset) =>
  groupKey(asset.albumId ?? `${Platform.OS}:library`, asset.filename || getFilenameFromUri(asset.uri));

async function indexCompanions(
  library: DeviceMediaLibrary,
  options: ListDeviceMediaOptions,
  first: Awaited<ReturnType<typeof fetchDeviceMediaPage>>,
  access: CompanionIndex['access']
): Promise<CompanionIndex> {
  const { scope } = options;
  const groups = new Map<string, DeviceMediaLibraryAsset[]>();
  const add = (asset: DeviceMediaLibraryAsset) => {
    const key = libraryGroupKey(asset);
    const group = groups.get(key);
    if (group) group.push(asset);
    else groups.set(key, [asset]);
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  const native = requireOptionalNativeModule?.<{
    companionCandidates(album: string | null): Promise<DeviceMediaLibraryAsset[]>;
  }>(Platform.OS === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync');
  const album = scope === 'camera-roll' ? first.assets[0]?.albumId : scope?.albumId;
  if (native?.companionCandidates && scope && (Platform.OS === 'ios' || album)) {
    for (const asset of await native.companionCandidates(album ?? null)) {
      if (Platform.OS === 'android' && scope === 'camera-roll' && !isAndroidCameraAsset(asset)) continue;
      add(asset);
    }
  } else {
    // Providers without a filename lookup still page through metadata only.
    let page = options.cursor ? await fetchDeviceMediaPage(library, scope, 100, null) : first;
    const cursors = new Set<string>();
    while (true) {
      page.assets.forEach(add);
      if (!page.hasNextPage) break;
      if (!page.endCursor || cursors.has(page.endCursor) || options.shouldContinue?.() === false)
        throw new Error('Incomplete library enumeration');
      cursors.add(page.endCursor);
      page = await fetchDeviceMediaPage(library, scope, 100, page.endCursor);
    }
  }
  for (const [key, group] of groups) if (group.length === 1) groups.delete(key);
  return { groups, access, album };
}

export type CameraRollPosition = { id: string; assetId: string; time: number; mainSize?: number };

// Only repeated stems need the full grouping rules. A RAW, XMP or paired
// video on another page must not reserve a second square in the timeline.
export async function cameraRollTimeline(companions: CompanionIndex): Promise<CameraRollPosition[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireNativeModule } = require('expo') as typeof import('expo');
  const native = requireNativeModule<{
    cameraRollTimeline(
      album: string | null
    ): Promise<{ ids: string[]; dates: number[]; sizes: number[]; live?: string[] }>;
  }>(Platform.OS === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync');
  const { ids, dates, sizes, live } = await native.cameraRollTimeline(companions.album ?? null);
  const livePhotos = new Set(live);
  const hidden = new Set<string>();
  for (const siblings of companions.groups.values()) {
    const assets = await Promise.all(siblings.map((asset) => normalizeDeviceMediaAsset(asset, false)));
    const owners = new Set(groupDeviceMediaAssets(assets).map((item) => item.platformAssetId));
    for (const { id } of siblings) if (!owners.has(id)) hidden.add(id);
  }
  const positions: CameraRollPosition[] = [];
  ids.forEach((assetId, index) => {
    if (hidden.has(assetId)) return;
    const prefix = livePhotos.has(assetId) ? 'live-photo' : 'media';
    positions.push({
      id: `${prefix}:${Platform.OS}:${assetId}`,
      assetId,
      time: Math.trunc(dates[index]),
      mainSize: sizes[index] || undefined,
    });
  });
  return positions;
}

async function cameraRollWindow(ids: string[], companions: CompanionIndex) {
  const requested = new Set(ids);
  const members = new Set(ids);
  for (const siblings of companions.groups.values()) {
    if (siblings.some((asset) => requested.has(asset.id))) {
      for (const asset of siblings) members.add(asset.id);
    }
  }
  const current = await readCameraRollMembers([...members]);
  return { assets: [...current.values()], hasNextPage: false, endCursor: undefined };
}

export async function listDeviceMediaPage(options: ListDeviceMediaOptions = {}): Promise<DeviceMediaPage> {
  const permission = await readDeviceMediaPermission();
  const cursor = options.cursor ?? null;
  const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)));

  if (!permission.granted) {
    return {
      items: [],
      cursor,
      limit,
      hasMore: false,
      nextCursor: null,
      permission,
      error: 'permission-denied',
    };
  }

  try {
    const library = await loadDeviceMediaLibrary();
    const direct = options.cameraRollIds && options.companions?.access === permission.accessPrivileges;
    const page = direct
      ? await cameraRollWindow(options.cameraRollIds!, options.companions!)
      : await fetchDeviceMediaPage(library, options.scope, limit, cursor);
    const companions =
      cursor && options.companions?.access === permission.accessPrivileges
        ? options.companions
        : page.hasNextPage || (cursor && page.assets.length)
          ? await indexCompanions(library, options, page, permission.accessPrivileges)
          : undefined;
    const assetIds = page.assets.map((asset) => asset.id);
    const owners = new Set(direct ? options.cameraRollIds : assetIds);
    const assets = new Map(page.assets.map((asset) => [asset.id, asset]));
    for (const asset of page.assets) {
      for (const sibling of companions?.groups.get(libraryGroupKey(asset)) ?? []) {
        if (!assets.has(sibling.id)) assets.set(sibling.id, sibling);
      }
    }
    const candidates = [...assets.values()];
    // Expo omits size and generation. Include mapped albums and off-page
    // companions, and only join observations of the same provider row.
    if (!direct && Platform.OS === 'android') {
      const members = await readCameraRollMembers(
        candidates.map((asset) => asset.id),
        options.scope === 'camera-roll'
      ).catch(() => undefined);
      for (const [index, asset] of candidates.entries()) {
        const member = members?.get(asset.id);
        if (
          member &&
          member.uri === asset.uri &&
          member.albumId === asset.albumId &&
          member.modificationTime === asset.modificationTime &&
          member.size != null &&
          member.size > 0 &&
          Number.isSafeInteger(member.size)
        )
          candidates[index] = { ...asset, size: member.size, changeVersion: member.changeVersion };
      }
    }
    if (permission.accessPrivileges !== 'all') {
      for (const [index, asset] of candidates.entries()) candidates[index] = { ...asset, changeVersion: undefined };
    }
    const normalizedAssets: DeviceMediaAsset[] = [];
    for (let index = 0; index < candidates.length; index += ASSET_NORMALIZATION_CONCURRENCY) {
      normalizedAssets.push(
        ...(await Promise.all(
          candidates
            .slice(index, index + ASSET_NORMALIZATION_CONCURRENCY)
            .map((asset) => normalizeDeviceMediaAsset(asset, options.resolveDetails !== false))
        ))
      );
    }
    const items = groupDeviceMediaAssets(normalizedAssets).filter((item) => owners.has(item.platformAssetId));

    return {
      items,
      assetIds,
      companions: page.hasNextPage ? companions : undefined,
      cursor,
      limit,
      hasMore: page.hasNextPage,
      nextCursor: page.hasNextPage ? (page.endCursor ?? null) : null,
      permission,
    };
  } catch (error) {
    console.error('Failed to enumerate device media', error);
    return {
      items: [],
      cursor,
      limit,
      hasMore: false,
      nextCursor: null,
      permission: await readDeviceMediaPermission(),
      error: 'enumeration-failed',
    };
  }
}

export async function resolveDeviceMediaItemDetails(item: DeviceMediaItem): Promise<DeviceMediaItem> {
  if (item.unsupported) return item;
  const unresolved = item.components.some(
    (component) => component.platform === 'ios' && component.detailsResolved === false
  );
  if (!unresolved) return item;

  const { getAssetInfoAsync } = await loadDeviceMediaLibrary();
  const assetIds = [
    ...new Set(
      item.components.map((component) => component.platformAssetId).filter((id) => !id.includes(':live-photo-video'))
    ),
  ];
  const resolvedAssets = (
    await Promise.all(
      assetIds.map(async (assetId) => {
        try {
          const info = await getAssetInfoAsync(assetId, { shouldDownloadFromNetwork: false });
          const listed = item.components.find((part) => part.platformAssetId === assetId)!;
          return normalizeDeviceMediaAsset(
            {
              ...info,
              albumId: listed.sourceAlbums[0]?.id,
              changeVersion: listed.modificationTime === info.modificationTime ? listed.changeVersion : undefined,
            },
            true,
            info
          );
        } catch (error) {
          console.warn('Failed to resolve device media details', error);
          return null;
        }
      })
    )
  ).filter((asset): asset is DeviceMediaAsset => asset !== null);
  if (resolvedAssets.length !== assetIds.length) return item;

  const resolvedItem = groupDeviceMediaAssets(resolvedAssets).find(
    (candidate) => candidate.platformAssetId === item.platformAssetId
  );
  if (
    !resolvedItem ||
    item.components.some(
      (component) => !resolvedItem.components.some((resolved) => resolved.platformAssetId === component.platformAssetId)
    )
  )
    return item;
  return { ...resolvedItem, id: item.id };
}

async function inspectHashSource(asset: DeviceMediaAsset, requireTimestamp = false) {
  if (!isSupportedDevicePlatform() || asset.inCloud) return { size: null, availability: 'unavailable' as const };
  // Expo File.info() may read a whole content stream synchronously to determine its length.
  if (Platform.OS === 'android' && asset.uri?.startsWith('content://')) {
    try {
      const size = await mediaHashModule().contentSize(asset.uri, asset.modificationTime);
      if (size !== null && Number.isSafeInteger(size) && size >= 0) return { size, availability: 'available' as const };
    } catch {
      return { size: null, availability: 'unavailable' as const };
    }
    return { size: null, availability: 'unresolvable' as const };
  }
  return inspectLocalFile(asset.uri, asset.inCloud, asset.modificationTime, requireTimestamp);
}

// Restoration and a visible check can both need details for the same
// lightweight row. Only share the in-flight lookup for that page object.
const versionLookups = new WeakMap<DeviceMediaItem, Promise<DeviceMediaItem>>();
export function resolveDeviceMediaItemVersionDetails(item: DeviceMediaItem, requireTimestamp = false) {
  if (requireTimestamp) return readVersionDetails(item, true);
  const pending = versionLookups.get(item);
  if (pending) return pending;
  const lookup = readVersionDetails(item, false).finally(() => versionLookups.delete(item));
  versionLookups.set(item, lookup);
  return lookup;
}

async function readVersionDetails(item: DeviceMediaItem, requireTimestamp: boolean): Promise<DeviceMediaItem> {
  const resolved = await resolveDeviceMediaItemDetails(item);
  if (resolved !== item) return resolved;
  const components = await Promise.all(
    resolved.components.map(async (component) =>
      component.availability === 'available'
        ? { ...component, size: (await inspectHashSource(component, requireTimestamp)).size }
        : component
    )
  );
  return { ...resolved, components, size: components.find((component) => component.role === 'main')?.size ?? null };
}

const hashOutcome = (
  asset: DeviceMediaAsset,
  status: DeviceMediaHashStatus,
  extra: Partial<Pick<DeviceMediaHashResult, 'sha256' | 'size' | 'reason'>> = {}
): DeviceMediaHashResult => ({ status, cacheKey: buildDeviceMediaHashCacheKey(asset), ...extra });

type HashOptions = {
  // Gallery and the discovery runner have a current provider page. Durable queue entries do not.
  fromListing?: boolean;
  forceRead?: boolean;
  shouldContinue?: () => boolean;
  onProgress?: (completed: number) => void;
  onResult?: (result: DeviceMediaItemHashResult) => Promise<void>;
  baseline?: DeviceMediaBaseline;
};

// Hold completed digests until their batch reaches SQLite. A second consumer can
// detach independently, including while the native reader is inside a large file.
type HashRead = {
  readers: Set<HashOptions>;
  result: Promise<DeviceMediaHashResult>;
};
const hashReads = new Map<string, HashRead>();
let hashWrites = 0;

function cachedDigest(asset: DeviceMediaAsset, cache: Map<string, string>) {
  if (
    !asset.changeVersion ||
    !Number.isFinite(asset.modificationTime) ||
    asset.size === null ||
    asset.inCloud ||
    asset.availability !== 'available'
  )
    return;
  const sha256 = cache.get(buildDeviceMediaHashCacheKey(asset));
  if (sha256 && /^[a-f0-9]{64}$/.test(sha256)) return hashOutcome(asset, 'cached', { sha256, size: asset.size });
}

async function hashAssetWithCache(
  asset: DeviceMediaAsset,
  cache: Map<string, string>,
  options: HashOptions,
  owned: Map<string, HashRead>,
  snapshot: number
): Promise<DeviceMediaHashResult> {
  const { uri } = asset;
  if (asset.inCloud) return hashOutcome(asset, 'unavailable', { reason: 'in-cloud' });
  if (asset.availability === 'unavailable') return hashOutcome(asset, 'unavailable', { reason: 'missing-local-file' });
  if (!isSupportedDevicePlatform() || asset.detailsResolved === false || asset.availability === 'unresolvable') {
    return hashOutcome(asset, 'unresolvable', { reason: 'file-info' });
  }
  if (!uri || !isLocalUri(uri)) return hashOutcome(asset, 'unresolvable', { reason: 'no-uri' });

  const versioned = Boolean(asset.changeVersion) && Number.isFinite(asset.modificationTime);
  const { size, availability } =
    options.fromListing && versioned && asset.size !== null ? asset : await inspectHashSource(asset);
  if (availability === 'unavailable') return hashOutcome(asset, 'unavailable', { reason: 'missing-local-file' });
  if (size === null || !Number.isSafeInteger(size)) return hashOutcome(asset, 'unresolvable', { reason: 'file-info' });

  const resolved = { ...asset, size };
  const key = buildDeviceMediaHashCacheKey(resolved);
  if (!versioned || options.forceRead) return readDigest(resolved, uri, size, options);
  if (snapshot !== hashWrites && !cache.has(key)) {
    const saved = await readDeviceMediaHashes([asset.platformAssetId]);
    if (saved.has(key)) cache.set(key, saved.get(key)!);
  }
  const cached = cachedDigest(resolved, cache);
  if (cached) return cached;

  const pending = hashReads.get(key);
  if (pending) {
    pending.readers.add(options);
    const result = await pending.result;
    return result.sha256 &&
      [...pending.readers].some((reader) => reader !== options && reader.shouldContinue?.() !== false)
      ? { ...result, status: 'cached' }
      : result;
  }

  const readers = new Set([options]);
  const shouldContinue = () => {
    for (const reader of readers) if (reader.shouldContinue?.() !== false) return true;
    if (hashReads.get(key)?.readers === readers) hashReads.delete(key);
    return false;
  };
  if (!shouldContinue()) return hashOutcome(resolved, 'unresolvable', { reason: 'read-error' });
  const read = { readers, result: readDigest(resolved, uri, size, { ...options, shouldContinue }) };
  owned.set(key, read);
  hashReads.set(key, read);
  const result = await read.result;
  if (!result.sha256 && hashReads.get(key) === read) hashReads.delete(key);
  return result;
}

async function readDigest(
  resolved: DeviceMediaAsset,
  uri: string,
  size: number,
  { shouldContinue, baseline }: HashOptions
): Promise<DeviceMediaHashResult> {
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const native = mediaHashModule();
    const id = ++nextHashId;
    if (shouldContinue) {
      if (!shouldContinue()) return hashOutcome(resolved, 'unresolvable', { reason: 'read-error' });
      // Existing Gallery generations and headless profile changes can invalidate a read mid-file.
      timer = setInterval(() => {
        if (shouldContinue()) return;
        clearInterval(timer);
        void native.cancel(id).catch(() => undefined);
      }, 100);
    }
    const assetId = resolved.platformAssetId.replace(/:live-photo-video$/, '');
    const start = baseline ? performance.now() : 0;
    const sha256 = await native.hash(id, uri, size, assetId, resolved.modificationTime);
    if (sha256 && /^[a-f0-9]{64}$/.test(sha256)) {
      baseline?.digest(start);
      return hashOutcome(resolved, 'hashed', { sha256, size });
    }
  } catch {
    // Surface a retryable result without exposing native paths or provider errors.
  } finally {
    clearInterval(timer);
  }
  return hashOutcome(resolved, 'unresolvable', { reason: 'read-error' });
}

export async function hashDeviceMediaItems(
  items: DeviceMediaItem[],
  options: HashOptions = {}
): Promise<DeviceMediaItemHashResult[]> {
  const { shouldContinue, onProgress } = options;
  const results: DeviceMediaItemHashResult[] = [];
  const snapshot = hashWrites;
  const cache = options.forceRead
    ? new Map<string, string>()
    : await readDeviceMediaHashes(
        items.flatMap((item) => item.components.map((component) => component.platformAssetId))
      );
  const changed: Parameters<typeof writeDeviceMediaHashes>[0] = [];
  const owned = new Map<string, HashRead>();
  try {
    for (const item of items) {
      if (shouldContinue && !shouldContinue()) return [];
      // PhotoKit exports may be expensive or unavailable. A routine recheck
      // can send a fully versioned manifest without exporting any files.
      const listed =
        options.fromListing && !options.forceRead && !item.unsupported
          ? item.components.map((part) => cachedDigest(part, cache))
          : undefined;
      const resolvedItem =
        listed?.every(Boolean) || !isSupportedDevicePlatform() ? item : await resolveDeviceMediaItemDetails(item);
      const componentResults: DeviceMediaComponentHashResult[] = [];
      const components: DeviceMediaComponent[] = [];
      for (const [index, component] of resolvedItem.components.entries()) {
        if (shouldContinue && !shouldContinue()) return [];
        const cached = resolvedItem === item ? listed?.[index] : undefined;
        const result = resolvedItem.unsupported
          ? hashOutcome(component, 'unresolvable')
          : (cached ?? (await hashAssetWithCache(component, cache, options, owned, snapshot)));
        if (shouldContinue && !shouldContinue()) return [];
        if (
          result.status === 'hashed' &&
          result.sha256 &&
          component.changeVersion &&
          Number.isFinite(component.modificationTime)
        ) {
          cache.set(result.cacheKey, result.sha256);
          changed.push({ key: result.cacheKey, assetId: component.platformAssetId, sha256: result.sha256 });
        }
        componentResults.push({
          componentId: component.identity,
          role: component.role,
          result,
        });
        components.push(result.size === undefined ? component : { ...component, size: result.size });
      }
      results.push({
        itemId: resolvedItem.id,
        item: {
          ...resolvedItem,
          components,
          size: components.find((component) => component.role === 'main')?.size ?? null,
        },
        complete:
          componentResults.length > 0 &&
          componentResults.every(
            (componentResult) =>
              componentResult.result.status === 'hashed' || componentResult.result.status === 'cached'
          ),
        availability: worstAvailability(components),
        componentResults,
      });
      onProgress?.(results.length);
      await options.onResult?.(results[results.length - 1]);
    }

    return results;
  } finally {
    try {
      if (changed.length) {
        await writeDeviceMediaHashes(changed);
        hashWrites++;
      }
    } finally {
      for (const [key, read] of owned) if (hashReads.get(key) === read) hashReads.delete(key);
    }
  }
}

export async function hashDeviceMediaItem(
  item: DeviceMediaItem,
  options?: HashOptions
): Promise<DeviceMediaItemHashResult> {
  const [result] = await hashDeviceMediaItems([item], options);
  if (!result) throw Object.assign(new Error('Hash canceled'), { name: 'AbortError' });
  return result;
}
