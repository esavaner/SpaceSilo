import type {
  Asset as LibraryAsset,
  AssetInfo as LibraryAssetInfo,
  PermissionResponse,
} from 'expo-media-library/legacy';
import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Platform } from 'react-native';

export const DEVICE_MEDIA_HASH_CHUNK_SIZE = 1024 * 1024;

const HASH_CACHE_DIRECTORY = 'SpaceSilo';
const HASH_CACHE_FILENAME = 'device-media-hash-cache-v1.json';
const ASSET_NORMALIZATION_CONCURRENCY = 12;
type DeviceMediaLibrary = typeof import('expo-media-library/legacy');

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

export type DeviceMediaAsset = {
  identity: string;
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

export type DeviceMediaItem = {
  id: string;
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
  albumId?: string;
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

export type DeviceMediaHashCacheEntry = {
  assetIdentity: string;
  uri: string | null;
  size: number | null;
  modificationTime: number | null;
  sha256: string;
};

export type DeviceMediaHashCache = {
  version: 1;
  entries: Record<string, DeviceMediaHashCacheEntry>;
};

const emptyHashCache = (): DeviceMediaHashCache => ({
  version: 1,
  entries: {},
});

function isSupportedDevicePlatform(): boolean {
  return !Platform.isTV && (Platform.OS === 'ios' || Platform.OS === 'android');
}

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

function normalizeFilenameStem(filename: string): string {
  return getDeviceMediaFilenameStem(filename);
}

function getFileExtension(filename: string): string {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  const dot = name.lastIndexOf('.');
  return dot >= 0
    ? name
        .slice(dot + 1)
        .trim()
        .toLowerCase()
    : '';
}

function isXmpFilename(filename: string): boolean {
  return getFileExtension(filename) === 'xmp';
}

const RAW_EXTENSIONS = new Set([
  '3fr',
  'ari',
  'arw',
  'bay',
  'braw',
  'cap',
  'cr2',
  'cr3',
  'crw',
  'dcr',
  'dng',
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
  'nef',
  'nrw',
  'orf',
  'pef',
  'pxn',
  'r3d',
  'raf',
  'raw',
  'rw2',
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
  const firstStem = normalizeFilenameStem(first.filename);
  const secondStem = normalizeFilenameStem(second.filename);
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

function toComponent(asset: DeviceMediaAsset, role: DeviceMediaComponentRole): DeviceMediaComponent {
  return {
    identity: asset.identity,
    platformAssetId: asset.platformAssetId,
    platform: asset.platform,
    uri: asset.uri,
    filename: asset.filename,
    type: asset.type,
    size: asset.size,
    creationTime: asset.creationTime,
    modificationTime: asset.modificationTime,
    sourceAlbums: [...asset.sourceAlbums],
    availability: asset.availability,
    inCloud: asset.inCloud,
    mediaSubtypes: [...asset.mediaSubtypes],
    detailsResolved: asset.detailsResolved,
    role,
  };
}

function unionSourceAlbums(assets: Array<{ sourceAlbums: DeviceMediaSourceAlbum[] }>): DeviceMediaSourceAlbum[] {
  const albums = new Map<string, DeviceMediaSourceAlbum>();
  for (const asset of assets) {
    for (const album of asset.sourceAlbums) {
      const key = normalizeSourceAlbumKey(album).join('|') || album.title.trim().toLowerCase();
      if (!key) continue;
      if (!albums.has(key)) albums.set(key, { ...album });
    }
  }
  return [...albums.values()];
}

function worstAvailability(assets: DeviceMediaAsset[]): DeviceMediaAvailability {
  if (assets.some((asset) => asset.availability === 'unresolvable')) {
    return 'unresolvable';
  }
  if (assets.some((asset) => asset.availability === 'unavailable')) {
    return 'unavailable';
  }
  return 'available';
}

export function groupDeviceMediaAssets(assets: DeviceMediaAsset[]): DeviceMediaItem[] {
  const remaining = [...assets];
  const items: DeviceMediaItem[] = [];

  while (remaining.length > 0) {
    const seed = remaining.shift();
    if (!seed) break;

    if (seed.pairedAsset) {
      const mainComponent = toComponent(seed, 'main');
      const pairedComponent: DeviceMediaComponent = {
        ...seed.pairedAsset,
        role: 'live-photo-video',
      };
      const exposedCompanions: DeviceMediaComponent[] = [];
      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        const candidate = remaining[index];
        if (!sameStemAndSourceAlbum(seed, candidate)) continue;
        if (!isDeviceMediaCompanion(seed, candidate)) continue;
        exposedCompanions.push(toComponent(candidate, companionRole(candidate)));
        remaining.splice(index, 1);
      }
      const components = [mainComponent, pairedComponent, ...exposedCompanions];
      const sourceAssets = [seed, seed.pairedAsset, ...exposedCompanions];
      items.push({
        id: `live-photo:${seed.identity}`,
        platformAssetId: seed.platformAssetId,
        platform: seed.platform,
        uri: seed.uri,
        filename: seed.filename,
        type: seed.type,
        size: seed.size,
        creationTime: seed.creationTime,
        modificationTime: seed.modificationTime,
        sourceAlbums: unionSourceAlbums(sourceAssets),
        availability: worstAvailability([seed, seed.pairedAsset, ...exposedCompanions]),
        components,
        pairedAsset: pairedComponent,
      });
      continue;
    }

    const pool = [seed, ...remaining].filter(
      (candidate) => candidate === seed || sameStemAndSourceAlbum(seed, candidate)
    );
    const main = chooseMainMediaCandidate(pool);
    if (!main) {
      continue;
    }

    if (main !== seed) {
      const mainIndex = remaining.indexOf(main);
      if (mainIndex >= 0) {
        remaining.splice(mainIndex, 1);
      }
    }

    const companions: DeviceMediaComponent[] = [];

    if (main === seed) {
      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        const candidate = remaining[index];
        if (!sameStemAndSourceAlbum(main, candidate)) continue;
        if (!isDeviceMediaCompanion(main, candidate)) continue;
        companions.push(toComponent(candidate, companionRole(candidate)));
        remaining.splice(index, 1);
      }
    } else {
      if (isDeviceMediaCompanion(main, seed)) {
        companions.push(toComponent(seed, companionRole(seed)));
      } else if (!isMainMediaCandidate(seed)) {
        // Sidecars without an exposed main asset are not promoted into a media item.
      } else {
        remaining.unshift(seed);
      }

      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        const candidate = remaining[index];
        if (!sameStemAndSourceAlbum(main, candidate)) continue;
        if (!isDeviceMediaCompanion(main, candidate)) continue;
        companions.push(toComponent(candidate, companionRole(candidate)));
        remaining.splice(index, 1);
      }
    }

    const mainComponent = toComponent(main, 'main');
    const components = [mainComponent, ...companions];
    const pairedAsset = companions.find(
      (component) => component.role === 'live-photo-video' || component.role === 'paired-video'
    );
    const companionAssets = companions.map((component) => ({
      ...component,
      pairedAsset: undefined,
    }));
    items.push({
      id: companions.length > 0 ? `media:${main.identity}` : `media:${main.identity}`,
      platformAssetId: main.platformAssetId,
      platform: main.platform,
      uri: main.uri,
      filename: main.filename,
      type: main.type,
      size: main.size,
      creationTime: main.creationTime,
      modificationTime: main.modificationTime,
      sourceAlbums: unionSourceAlbums([main, ...companionAssets]),
      availability: worstAvailability([main, ...companionAssets]),
      components,
      pairedAsset,
    });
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
  asset: Pick<DeviceMediaAsset, 'identity' | 'uri' | 'size' | 'modificationTime'>
): string {
  return JSON.stringify([asset.identity, asset.uri ?? null, asset.size ?? null, asset.modificationTime ?? null]);
}

export function parseDeviceMediaHashCache(raw: string): DeviceMediaHashCache {
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      entries?: unknown;
    };
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
      return emptyHashCache();
    }

    const entries: Record<string, DeviceMediaHashCacheEntry> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (!value || typeof value !== 'object') continue;
      const candidate = value as Partial<DeviceMediaHashCacheEntry>;
      if (
        typeof candidate.assetIdentity !== 'string' ||
        typeof candidate.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(candidate.sha256) ||
        !(candidate.uri === null || typeof candidate.uri === 'string') ||
        !(candidate.size === null || typeof candidate.size === 'number') ||
        !(candidate.modificationTime === null || typeof candidate.modificationTime === 'number')
      ) {
        continue;
      }
      entries[key] = {
        assetIdentity: candidate.assetIdentity,
        uri: candidate.uri,
        size: candidate.size,
        modificationTime: candidate.modificationTime,
        sha256: candidate.sha256,
      };
    }
    return { version: 1, entries };
  } catch {
    return emptyHashCache();
  }
}

export function serializeDeviceMediaHashCache(cache: DeviceMediaHashCache): string {
  return JSON.stringify({
    version: 1,
    entries: cache.entries,
  });
}

export function getDeviceMediaHashCacheEntry(
  cache: DeviceMediaHashCache,
  asset: DeviceMediaAsset
): DeviceMediaHashCacheEntry | undefined {
  const key = buildDeviceMediaHashCacheKey(asset);
  const entry = cache.entries[key];
  if (!entry) return undefined;
  if (
    entry.assetIdentity !== asset.identity ||
    entry.uri !== (asset.uri ?? null) ||
    entry.size !== (asset.size ?? null) ||
    entry.modificationTime !== (asset.modificationTime ?? null)
  ) {
    return undefined;
  }
  return entry;
}

export function setDeviceMediaHashCacheEntry(
  cache: DeviceMediaHashCache,
  asset: DeviceMediaAsset,
  sha256Hash: string
): DeviceMediaHashCache {
  const key = buildDeviceMediaHashCacheKey(asset);
  return {
    version: 1,
    entries: {
      ...cache.entries,
      [key]: {
        assetIdentity: asset.identity,
        uri: asset.uri ?? null,
        size: asset.size ?? null,
        modificationTime: asset.modificationTime ?? null,
        sha256: sha256Hash,
      },
    },
  };
}

function getHashCacheFile(): { directory: Directory; file: File } | null {
  if (!isSupportedDevicePlatform()) {
    return null;
  }
  try {
    const directory = new Directory(Paths.document, HASH_CACHE_DIRECTORY);
    const file = new File(directory, HASH_CACHE_FILENAME);
    return { directory, file };
  } catch {
    return null;
  }
}

export async function loadDeviceMediaHashCache(): Promise<DeviceMediaHashCache> {
  const cacheFile = getHashCacheFile();
  if (!cacheFile) return emptyHashCache();

  try {
    if (!cacheFile.file.exists) return emptyHashCache();
    return parseDeviceMediaHashCache(await cacheFile.file.text());
  } catch {
    return emptyHashCache();
  }
}

export function saveDeviceMediaHashCache(cache: DeviceMediaHashCache): boolean {
  const cacheFile = getHashCacheFile();
  if (!cacheFile) return false;

  try {
    if (!cacheFile.directory.exists) {
      cacheFile.directory.create({
        intermediates: true,
        idempotent: true,
      });
    }
    if (!cacheFile.file.exists) {
      cacheFile.file.create({
        intermediates: true,
        overwrite: false,
      });
    }
    cacheFile.file.write(serializeDeviceMediaHashCache(cache));
    return true;
  } catch {
    return false;
  }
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
  asset: LibraryAsset,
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
  const localInfo =
    info || !uri
      ? inspectLocalFile(uri, inCloud && !isLocalUri(uri ?? ''))
      : { size: null, availability: 'available' as const };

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

  if (!pairedUri) {
    normalized.pairedAsset = {
      role: 'live-photo-video',
      identity: `${identity}:live-photo-video`,
      platformAssetId: `${asset.id}:live-photo-video`,
      platform,
      uri: null,
      filename: `${getDeviceMediaFilenameStem(filename)}.mov`,
      type: 'video',
      size: null,
      creationTime: pairedVideoAsset?.creationTime ?? creationTime,
      modificationTime: pairedVideoAsset?.modificationTime ?? modificationTime,
      sourceAlbums: [...sourceAlbums],
      availability: info ? 'unresolvable' : 'available',
      inCloud: false,
      mediaSubtypes: [],
      detailsResolved: Platform.OS !== 'ios' || Boolean(info),
    };
    return normalized;
  }

  const pairedFilename =
    pairedInfo?.filename ||
    pairedVideoAsset?.filename ||
    getFilenameFromUri(pairedUri) ||
    `${getDeviceMediaFilenameStem(filename)}.mov`;
  const pairedInCloud = pairedInfo?.isNetworkAsset === true;
  const pairedLocalInfo = inspectLocalFile(pairedUri, pairedInCloud);
  const pairedIdentity = `${identity}:live-photo-video`;
  normalized.pairedAsset = {
    role: 'live-photo-video',
    identity: pairedIdentity,
    platformAssetId: `${asset.id}:live-photo-video`,
    platform,
    uri: pairedUri,
    filename: pairedFilename,
    type: 'video',
    size: pairedLocalInfo.size,
    creationTime: pairedInfo?.creationTime ?? pairedVideoAsset?.creationTime ?? creationTime,
    modificationTime: pairedInfo?.modificationTime ?? pairedVideoAsset?.modificationTime ?? modificationTime,
    sourceAlbums: [...sourceAlbums],
    availability: pairedLocalInfo.availability,
    inCloud: pairedInCloud,
    mediaSubtypes: [],
    detailsResolved: Boolean(pairedInfo),
  };

  return normalized;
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
    const { getAssetsAsync, MediaType, SortBy } = await loadDeviceMediaLibrary();
    const page = await getAssetsAsync({
      first: limit,
      ...(cursor ? { after: cursor } : {}),
      ...(options.albumId?.trim() ? { album: options.albumId.trim() } : {}),
      mediaType: [MediaType.photo, MediaType.video, MediaType.unknown],
      sortBy: [[SortBy.creationTime, false]],
    });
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
      nextCursor: page.hasNextPage ? page.endCursor : null,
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
  return resolvedItem ? { ...resolvedItem, id: item.id } : item;
}

async function hashAssetWithCache(
  asset: DeviceMediaAsset,
  cache: DeviceMediaHashCache
): Promise<{ result: DeviceMediaHashResult; cache: DeviceMediaHashCache }> {
  let resolvedAsset = asset;
  const uri = asset.uri;

  if (!uri) {
    return {
      result: {
        status: 'unresolvable',
        cacheKey: buildDeviceMediaHashCacheKey(asset),
        reason: 'no-uri',
      },
      cache,
    };
  }

  if (asset.availability === 'unavailable') {
    return {
      result: {
        status: 'unavailable',
        cacheKey: buildDeviceMediaHashCacheKey(asset),
        reason: asset.inCloud ? 'in-cloud' : 'missing-local-file',
      },
      cache,
    };
  }
  if (asset.availability === 'unresolvable') {
    return {
      result: {
        status: 'unresolvable',
        cacheKey: buildDeviceMediaHashCacheKey(asset),
        reason: 'file-info',
      },
      cache,
    };
  }

  let file: File;
  try {
    file = new File(uri);
  } catch {
    return {
      result: {
        status: 'unresolvable',
        cacheKey: buildDeviceMediaHashCacheKey(asset),
        reason: 'no-uri',
      },
      cache,
    };
  }

  let fileSize: number | null = resolvedAsset.size;
  let handle: FileHandle | null = null;
  const hash = sha256.create();

  try {
    if (!file.exists) {
      return {
        result: {
          status: 'unavailable',
          cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
          reason: 'missing-local-file',
        },
        cache,
      };
    }

    let info;
    try {
      info = file.info();
    } catch {
      return {
        result: {
          status: 'unresolvable',
          cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
          reason: 'file-info',
        },
        cache,
      };
    }
    if (!info.exists) {
      return {
        result: {
          status: 'unavailable',
          cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
          reason: 'missing-local-file',
        },
        cache,
      };
    }
    if (typeof info.size === 'number' && info.size >= 0) {
      fileSize = info.size;
    } else if (fileSize === null) {
      return {
        result: {
          status: 'unresolvable',
          cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
          reason: 'file-info',
        },
        cache,
      };
    }

    resolvedAsset = { ...resolvedAsset, size: fileSize };
    const actualCacheKey = buildDeviceMediaHashCacheKey(resolvedAsset);
    const actualCached = getDeviceMediaHashCacheEntry(cache, resolvedAsset);
    if (actualCached) {
      return {
        result: {
          status: 'cached',
          cacheKey: actualCacheKey,
          sha256: actualCached.sha256,
          size: fileSize ?? undefined,
        },
        cache,
      };
    }

    handle = file.open(FileMode.ReadOnly);
    if (handle.size !== null && typeof handle.size === 'number' && handle.size >= 0) {
      fileSize = handle.size;
      resolvedAsset = { ...resolvedAsset, size: fileSize };
    }
    if (fileSize === null) {
      return {
        result: {
          status: 'unresolvable',
          cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
          reason: 'file-info',
        },
        cache,
      };
    }

    const handleCacheKey = buildDeviceMediaHashCacheKey(resolvedAsset);
    const handleCached = getDeviceMediaHashCacheEntry(cache, resolvedAsset);
    if (handleCached) {
      return {
        result: {
          status: 'cached',
          cacheKey: handleCacheKey,
          sha256: handleCached.sha256,
          size: fileSize,
        },
        cache,
      };
    }

    let offset = 0;
    while (offset < fileSize) {
      const length = Math.min(DEVICE_MEDIA_HASH_CHUNK_SIZE, fileSize - offset);
      handle.offset = offset;
      const chunk = handle.readBytes(length);
      if (chunk.byteLength === 0) {
        throw new Error('Unexpected end of file');
      }
      const boundedChunk = chunk.byteLength > length ? chunk.subarray(0, length) : chunk;
      hash.update(boundedChunk);
      offset += boundedChunk.byteLength;
    }

    const sha256Hash = bytesToHex(hash.digest());
    const finalCacheKey = buildDeviceMediaHashCacheKey(resolvedAsset);
    const finalCache = setDeviceMediaHashCacheEntry(cache, resolvedAsset, sha256Hash);
    return {
      result: {
        status: 'hashed',
        cacheKey: finalCacheKey,
        sha256: sha256Hash,
        size: fileSize,
      },
      cache: finalCache,
    };
  } catch {
    return {
      result: {
        status: 'unresolvable',
        cacheKey: buildDeviceMediaHashCacheKey(resolvedAsset),
        reason: 'read-error',
      },
      cache,
    };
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

export async function hashDeviceMediaAsset(asset: DeviceMediaAsset): Promise<DeviceMediaHashResult> {
  let cache = await loadDeviceMediaHashCache();
  const hashed = await hashAssetWithCache(asset, cache);
  cache = hashed.cache;
  if (hashed.result.status === 'hashed') {
    saveDeviceMediaHashCache(cache);
  }
  return hashed.result;
}

export async function hashDeviceMediaItems(items: DeviceMediaItem[]): Promise<DeviceMediaItemHashResult[]> {
  let cache = await loadDeviceMediaHashCache();
  let cacheChanged = false;
  const results: DeviceMediaItemHashResult[] = [];

  for (const item of items) {
    const resolvedItem = await resolveDeviceMediaItemDetails(item);
    const componentResults: DeviceMediaComponentHashResult[] = [];
    for (const component of resolvedItem.components) {
      const hashed = await hashAssetWithCache(component, cache);
      if (hashed.cache !== cache) {
        cacheChanged = true;
        cache = hashed.cache;
      }
      componentResults.push({
        componentId: component.identity,
        role: component.role,
        result: hashed.result,
      });
    }

    const componentAssets = resolvedItem.components.map((component) => ({
      ...component,
      pairedAsset: undefined,
    }));
    results.push({
      itemId: resolvedItem.id,
      item: resolvedItem,
      complete:
        componentResults.length > 0 &&
        componentResults.every(
          (componentResult) => componentResult.result.status === 'hashed' || componentResult.result.status === 'cached'
        ),
      availability: worstAvailability(componentAssets),
      componentResults,
    });
  }

  if (cacheChanged) {
    saveDeviceMediaHashCache(cache);
  }

  return results;
}

export async function hashDeviceMediaItem(item: DeviceMediaItem): Promise<DeviceMediaItemHashResult> {
  const [result] = await hashDeviceMediaItems([item]);
  if (!result) throw new Error('Device media hash result missing');
  return result;
}
