import type {
  Asset as LibraryAsset,
  AssetInfo as LibraryAssetInfo,
  AssetsOptions,
  PermissionResponse,
} from 'expo-media-library/legacy';
import { File, FileMode, type FileHandle } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { getFileExtension as getSharedFileExtension, RAW_IMAGE_EXTENSIONS } from '@repo/shared/common';
import { Platform } from 'react-native';
import { readDeviceMediaHashes, supportsDeviceMediaStore, writeDeviceMediaHashes } from './device-media-store';

export const DEVICE_MEDIA_HASH_CHUNK_SIZE = 1024 * 1024;

const ASSET_NORMALIZATION_CONCURRENCY = 12;
type DeviceMediaLibrary = typeof import('expo-media-library/legacy');
type DeviceMediaLibraryAsset = LibraryAsset & { size?: number | null };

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
  item.components
    .map((component) => `${component.identity}:${component.modificationTime ?? ''}:${component.size ?? ''}`)
    .join('|');

export type ListDeviceMediaOptions = {
  cursor?: string;
  limit?: number;
  scope?: { albumId: string } | 'camera-roll';
  resolveDetails?: boolean;
};

export type DeviceMediaPage = {
  items: DeviceMediaItem[];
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

  if (accessPrivileges === 'none') {
    status = 'denied';
  } else if (accessPrivileges === 'limited') {
    status = 'limited';
  } else if (permission.status === 'granted') {
    status = 'granted';
  } else if (permission.status === 'undetermined') {
    status = 'undetermined';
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

export function getDeviceMediaFilenameStem(filename: string): string {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  const lastDot = name.lastIndexOf('.');
  if (lastDot <= 0) {
    return name.trim().toLowerCase();
  }
  return name.slice(0, lastDot).trim().toLowerCase();
}

function getFilenameFromUri(uri: string): string {
  try {
    const withoutQuery = uri.split(/[?#]/, 1)[0];
    const encodedName = withoutQuery.split('/').pop() ?? '';
    return decodeURIComponent(encodedName);
  } catch {
    return uri;
  }
}

const getFileExtension = (filename: string) => getSharedFileExtension(filename).slice(1);

function isXmpFilename(filename: string): boolean {
  return getFileExtension(filename) === 'xmp';
}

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

function isRawFilename(filename: string): boolean {
  return RAW_EXTENSIONS.has(getFileExtension(filename));
}

function normalizeSourceAlbumKey(album: DeviceMediaSourceAlbum): string[] {
  const keys: string[] = [];
  if (album.id.trim()) keys.push(`id:${album.id.trim().toLowerCase()}`);
  if (album.title.trim()) keys.push(`title:${album.title.trim().toLowerCase()}`);
  return keys;
}

function shareSourceAlbum(
  first: { sourceAlbums: DeviceMediaSourceAlbum[] },
  second: { sourceAlbums: DeviceMediaSourceAlbum[] }
): boolean {
  if (first.sourceAlbums.length === 0 || second.sourceAlbums.length === 0) {
    return false;
  }

  const firstIds = new Set(first.sourceAlbums.map((album) => album.id.trim().toLowerCase()).filter(Boolean));
  const secondIds = new Set(second.sourceAlbums.map((album) => album.id.trim().toLowerCase()).filter(Boolean));
  if (firstIds.size > 0 && secondIds.size > 0) {
    return [...firstIds].some((id) => secondIds.has(id));
  }

  const firstTitles = new Set(first.sourceAlbums.map((album) => album.title.trim().toLowerCase()).filter(Boolean));
  const secondTitles = new Set(second.sourceAlbums.map((album) => album.title.trim().toLowerCase()).filter(Boolean));
  return [...firstTitles].some((title) => secondTitles.has(title));
}

function sameStemAndSourceAlbum(first: DeviceMediaAsset, second: DeviceMediaAsset): boolean {
  const firstStem = getDeviceMediaFilenameStem(first.filename);
  const secondStem = getDeviceMediaFilenameStem(second.filename);
  return firstStem.length > 0 && firstStem === secondStem && shareSourceAlbum(first, second);
}

export function isDeviceMediaCompanion(main: DeviceMediaAsset, candidate: DeviceMediaAsset): boolean {
  if (!sameStemAndSourceAlbum(main, candidate)) {
    return false;
  }

  if (isXmpFilename(candidate.filename) || isRawFilename(candidate.filename)) {
    return true;
  }

  if (candidate.type === 'video' && (main.type === 'photo' || main.type === 'unknown')) {
    return true;
  }

  if (candidate.type === 'unknown') {
    return true;
  }

  return false;
}

function isMainMediaCandidate(asset: DeviceMediaAsset): boolean {
  if (isXmpFilename(asset.filename) || isRawFilename(asset.filename)) {
    return false;
  }
  return asset.type === 'photo' || asset.type === 'video' || asset.type === 'unknown';
}

function chooseMainMediaCandidate(pool: DeviceMediaAsset[]): DeviceMediaAsset | undefined {
  return (
    pool.find((asset) => isMainMediaCandidate(asset) && asset.type === 'photo') ??
    pool.find((asset) => isMainMediaCandidate(asset) && asset.type === 'video') ??
    pool.find((asset) => isMainMediaCandidate(asset) && asset.type === 'unknown')
  );
}

function companionRole(candidate: DeviceMediaAsset): DeviceMediaComponentRole {
  if (isXmpFilename(candidate.filename)) return 'xmp';
  if (isRawFilename(candidate.filename)) return 'raw';
  if (candidate.type === 'video') return 'paired-video';
  return 'unknown-companion';
}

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

function unionSourceAlbums(assets: Array<{ sourceAlbums: DeviceMediaSourceAlbum[] }>): DeviceMediaSourceAlbum[] {
  const albums = new Map<string, DeviceMediaSourceAlbum>();
  for (const asset of assets) {
    for (const album of asset.sourceAlbums) {
      const key = normalizeSourceAlbumKey(album).join('|') || album.title.trim().toLowerCase();
      if (key && !albums.has(key)) albums.set(key, { ...album });
    }
  }
  return [...albums.values()];
}

function worstAvailability(assets: Array<{ availability: DeviceMediaAvailability }>): DeviceMediaAvailability {
  if (assets.some((asset) => asset.availability === 'unresolvable')) return 'unresolvable';
  if (assets.some((asset) => asset.availability === 'unavailable')) return 'unavailable';
  return 'available';
}

function extractCompanions(main: DeviceMediaAsset, remaining: DeviceMediaAsset[]): DeviceMediaComponent[] {
  const companions: DeviceMediaComponent[] = [];
  for (let index = remaining.length - 1; index >= 0; index -= 1) {
    const candidate = remaining[index];
    if (!sameStemAndSourceAlbum(main, candidate) || !isDeviceMediaCompanion(main, candidate)) continue;
    companions.push(toComponent(candidate, companionRole(candidate)));
    remaining.splice(index, 1);
  }
  return companions;
}

function createDeviceMediaItem(
  id: string,
  main: DeviceMediaAsset,
  components: DeviceMediaComponent[],
  pairedAsset?: DeviceMediaComponent
): DeviceMediaItem {
  return {
    id,
    platformAssetId: main.platformAssetId,
    platform: main.platform,
    uri: main.uri,
    filename: main.filename,
    type: main.type,
    size: main.size,
    creationTime: main.creationTime,
    modificationTime: main.modificationTime,
    sourceAlbums: unionSourceAlbums(components),
    availability: worstAvailability(components),
    components,
    pairedAsset,
  };
}

export function groupDeviceMediaAssets(assets: DeviceMediaAsset[]): DeviceMediaItem[] {
  const remaining = [...assets];
  const items: DeviceMediaItem[] = [];

  while (remaining.length > 0) {
    const seed = remaining.shift();
    if (!seed) break;

    if (seed.pairedAsset) {
      const pairedComponent: DeviceMediaComponent = { ...seed.pairedAsset, role: 'live-photo-video' };
      const components = [toComponent(seed, 'main'), pairedComponent, ...extractCompanions(seed, remaining)];
      items.push(createDeviceMediaItem(`live-photo:${seed.identity}`, seed, components, pairedComponent));
      continue;
    }

    const pool = [seed, ...remaining].filter(
      (candidate) => candidate === seed || sameStemAndSourceAlbum(seed, candidate)
    );
    const main = chooseMainMediaCandidate(pool);
    if (!main) continue;

    const companions: DeviceMediaComponent[] = [];
    if (main !== seed) {
      const mainIndex = remaining.indexOf(main);
      if (mainIndex >= 0) remaining.splice(mainIndex, 1);
      if (isDeviceMediaCompanion(main, seed)) {
        companions.push(toComponent(seed, companionRole(seed)));
      } else if (isMainMediaCandidate(seed)) {
        remaining.unshift(seed);
      }
    }
    companions.push(...extractCompanions(main, remaining));

    const components = [toComponent(main, 'main'), ...companions];
    const pairedAsset = companions.find(
      (component) => component.role === 'live-photo-video' || component.role === 'paired-video'
    );
    items.push(createDeviceMediaItem(`media:${main.identity}`, main, components, pairedAsset));
  }

  return items;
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
  asset: Pick<DeviceMediaAsset, 'platformAssetId' | 'size' | 'modificationTime'>
): string {
  return JSON.stringify([asset.platformAssetId, asset.size, asset.modificationTime]);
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
  inCloud: boolean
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
  const creationTime = info?.creationTime ?? asset.creationTime ?? null;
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
    size: pairedLocalInfo.size,
    creationTime: pairedInfo?.creationTime ?? pairedVideoAsset?.creationTime ?? creationTime,
    modificationTime: pairedInfo?.modificationTime ?? pairedVideoAsset?.modificationTime ?? null,
    sourceAlbums: [...sourceAlbums],
    availability: pairedLocalInfo.availability,
    inCloud: pairedInCloud,
    mediaSubtypes: [],
    // Expo exports the paired video under a temporary ID. Its details come from the parent asset.
    detailsResolved: Platform.OS !== 'ios' || Boolean(info),
  };

  return normalized;
}

const isAndroidCameraAsset = (asset: LibraryAsset) =>
  /^file:\/\/\/(?:storage\/(?:emulated\/\d+|[^/]+)|sdcard)\/DCIM\/Camera\/[^/]+$/i.test(asset.uri);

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
    const page = await getAssetsAsync({ ...query, album, after });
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
    const page = await fetchDeviceMediaPage(await loadDeviceMediaLibrary(), options.scope, limit, cursor);
    const normalizedAssets: DeviceMediaAsset[] = [];
    for (let index = 0; index < page.assets.length; index += ASSET_NORMALIZATION_CONCURRENCY) {
      normalizedAssets.push(
        ...(await Promise.all(
          page.assets
            .slice(index, index + ASSET_NORMALIZATION_CONCURRENCY)
            .map((asset) => normalizeDeviceMediaAsset(asset, options.resolveDetails !== false))
        ))
      );
    }
    const items = groupDeviceMediaAssets(normalizedAssets);

    return {
      items,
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
          return normalizeDeviceMediaAsset(info, true, info);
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

export async function resolveDeviceMediaItemVersionDetails(item: DeviceMediaItem): Promise<DeviceMediaItem> {
  const resolved = await resolveDeviceMediaItemDetails(item);
  if (resolved !== item) return resolved;
  const components = resolved.components.map((component) =>
    component.availability === 'available'
      ? { ...component, size: inspectLocalFile(component.uri, component.inCloud).size }
      : component
  );
  return { ...resolved, components, size: components.find((component) => component.role === 'main')?.size ?? null };
}

const hashOutcome = (
  asset: DeviceMediaAsset,
  status: DeviceMediaHashStatus,
  extra: Partial<Pick<DeviceMediaHashResult, 'sha256' | 'size' | 'reason'>> = {}
): DeviceMediaHashResult => ({ status, cacheKey: buildDeviceMediaHashCacheKey(asset), ...extra });

const cachedHashOutcome = (asset: DeviceMediaAsset, cache: Map<string, string>, size?: number) => {
  if (!Number.isFinite(asset.modificationTime)) return null;
  const cached = cache.get(buildDeviceMediaHashCacheKey(asset));
  return cached ? hashOutcome(asset, 'cached', { sha256: cached, size }) : null;
};

function hashAssetWithCache(asset: DeviceMediaAsset, cache: Map<string, string>): DeviceMediaHashResult {
  let resolvedAsset = asset;
  const uri = asset.uri;

  if (asset.detailsResolved === false) return hashOutcome(asset, 'unresolvable', { reason: 'file-info' });
  if (!uri) return hashOutcome(asset, 'unresolvable', { reason: 'no-uri' });
  if (asset.availability === 'unavailable') {
    return hashOutcome(asset, 'unavailable', { reason: asset.inCloud ? 'in-cloud' : 'missing-local-file' });
  }
  if (asset.availability === 'unresolvable') {
    return hashOutcome(asset, 'unresolvable', { reason: 'file-info' });
  }

  let file: File;
  try {
    file = new File(uri);
  } catch {
    return hashOutcome(asset, 'unresolvable', { reason: 'no-uri' });
  }

  let fileSize: number | null = resolvedAsset.size;
  let handle: FileHandle | null = null;
  const hash = sha256.create();

  try {
    if (!file.exists) return hashOutcome(resolvedAsset, 'unavailable', { reason: 'missing-local-file' });

    let info;
    try {
      info = file.info();
    } catch {
      return hashOutcome(resolvedAsset, 'unresolvable', { reason: 'file-info' });
    }
    if (!info.exists) return hashOutcome(resolvedAsset, 'unavailable', { reason: 'missing-local-file' });
    if (typeof info.size === 'number' && info.size >= 0) {
      fileSize = info.size;
    } else if (fileSize === null) {
      return hashOutcome(resolvedAsset, 'unresolvable', { reason: 'file-info' });
    }

    resolvedAsset = { ...resolvedAsset, size: fileSize };
    const preOpenCached = cachedHashOutcome(resolvedAsset, cache, fileSize ?? undefined);
    if (preOpenCached) return preOpenCached;

    handle = file.open(FileMode.ReadOnly);
    if (typeof handle.size === 'number' && handle.size >= 0) {
      fileSize = handle.size;
      resolvedAsset = { ...resolvedAsset, size: fileSize };
    }
    if (fileSize === null) return hashOutcome(resolvedAsset, 'unresolvable', { reason: 'file-info' });

    const postOpenCached = cachedHashOutcome(resolvedAsset, cache, fileSize);
    if (postOpenCached) return postOpenCached;

    let offset = 0;
    while (offset < fileSize) {
      const length = Math.min(DEVICE_MEDIA_HASH_CHUNK_SIZE, fileSize - offset);
      handle.offset = offset;
      const chunk = handle.readBytes(length);
      if (chunk.byteLength === 0) throw new Error('Unexpected end of file');
      const boundedChunk = chunk.byteLength > length ? chunk.subarray(0, length) : chunk;
      hash.update(boundedChunk);
      offset += boundedChunk.byteLength;
    }

    const sha256Hash = bytesToHex(hash.digest());
    return hashOutcome(resolvedAsset, 'hashed', { sha256: sha256Hash, size: fileSize });
  } catch {
    return hashOutcome(resolvedAsset, 'unresolvable', { reason: 'read-error' });
  } finally {
    if (handle) {
      try {
        handle.close();
      } catch {
        // A close failure must not change the already resolved hash outcome.
      }
    }
    try {
      hash.destroy();
    } catch {
      // Hash destruction is defensive cleanup.
    }
  }
}

export async function hashDeviceMediaItems(items: DeviceMediaItem[]): Promise<DeviceMediaItemHashResult[]> {
  const results: DeviceMediaItemHashResult[] = [];
  const resolvedItems: DeviceMediaItem[] = [];
  for (const item of items) {
    resolvedItems.push(await resolveDeviceMediaItemDetails(item));
  }
  const cache = await readDeviceMediaHashes(
    resolvedItems.flatMap((item) => item.components.map((component) => component.platformAssetId))
  );
  const changed: Parameters<typeof writeDeviceMediaHashes>[0] = [];
  for (const resolvedItem of resolvedItems) {
    const componentResults: DeviceMediaComponentHashResult[] = [];
    const components = resolvedItem.components.map((component) => {
      const result = hashAssetWithCache(component, cache);
      if (result.status === 'hashed' && result.sha256 && Number.isFinite(component.modificationTime)) {
        cache.set(result.cacheKey, result.sha256);
        changed.push({ key: result.cacheKey, assetId: component.platformAssetId, sha256: result.sha256 });
      }
      componentResults.push({
        componentId: component.identity,
        role: component.role,
        result,
      });
      return result.size === undefined ? component : { ...component, size: result.size };
    });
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
          (componentResult) => componentResult.result.status === 'hashed' || componentResult.result.status === 'cached'
        ),
      availability: worstAvailability(components),
      componentResults,
    });
  }

  await writeDeviceMediaHashes(changed);
  return results;
}

export async function hashDeviceMediaItem(item: DeviceMediaItem): Promise<DeviceMediaItemHashResult> {
  const [result] = await hashDeviceMediaItems([item]);
  if (!result) throw new Error('Device media hash result missing');
  return result;
}
