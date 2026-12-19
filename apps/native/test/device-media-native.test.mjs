import { stubNativeModule } from './native-module.mjs';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  appendDeviceMediaItems,
  cameraRollTimeline,
  deviceMediaHistory,
  listDeviceMediaAlbums,
  listDeviceMediaPage,
  readCameraRollMembers,
  readDeviceMediaPermission,
  requestDeviceMediaPermission,
  resolveDeviceMediaItemDetails,
} from '../src/lib/device-media-library';
import {
  beginSyncExecution,
  endSyncExecution,
  clearDeviceMediaSyncProgressNotification,
  requestSyncNotificationPermission,
  listenForSyncNotification,
  updateDeviceMediaSyncProgressNotification,
} from '../src/lib/device-media-sync-notifications';
import { createEmptySyncRunSummary } from '../src/utils/device-media-sync-state';
import { buildDeviceMediaUploadRequest } from '../src/lib/device-media-upload';

const { mockedPlatform } = vi.hoisted(() => ({
  mockedPlatform: { OS: 'android', isTV: false },
}));

vi.mock('react-native', () => ({
  Platform: mockedPlatform,
}));

vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  FileMode: {},
  Paths: {},
}));
vi.mock('@/i18n', () => ({ default: { t: (key, options) => (options ? options.count + ' ' + key : key) } }));
vi.mock('@/utils/storage', () => ({ storage: { get: vi.fn(), delete: vi.fn() } }));

const grantedPermission = { status: 'granted', accessPrivileges: 'all', canAskAgain: true };
const getPermissionsAsync = vi.fn();
const requestPermissionsAsync = vi.fn();
const getAssetsAsync = vi.fn();
const getAlbumAsync = vi.fn();
const getAlbumsAsync = vi.fn();
const getAssetInfoAsync = vi.fn();

describe('device media upload request', () => {
  const item = {
    platformAssetId: 'asset',
    sourceAlbums: [{ id: ' camera ' }],
    creationTime: 0,
    components: [
      { identity: 'photo', role: 'main', filename: 'img.jpg', modificationTime: 100 },
      { identity: 'sidecar', role: 'raw', filename: 'img.DNG' },
    ],
  };
  const options = { clientUploadId: 'upload', installationId: 'installation', albumId: 'album' };
  const componentResults = [
    { componentId: 'photo', result: { sha256: 'a'.repeat(64), size: 42 } },
    { componentId: 'sidecar', result: { sha256: 'b'.repeat(64), size: 84 } },
  ];

  it('preserves component order and sends normalized roles and timestamps', () => {
    expect(buildDeviceMediaUploadRequest(item, { complete: true, componentResults }, options)).toEqual({
      ...options,
      assetId: 'asset',
      sourceId: 'camera',
      capturedAt: new Date(0),
      components: [
        { role: 'main', filename: 'img.jpg', sha256: 'a'.repeat(64), size: 42, modifiedAt: new Date(100) },
        { role: 'sidecar:dng', filename: 'img.DNG', sha256: 'b'.repeat(64), size: 84, modifiedAt: undefined },
      ],
    });
  });

  it('does not upload incomplete or mismatched manifests', () => {
    expect(buildDeviceMediaUploadRequest(item, { complete: false, componentResults }, options)).toBeNull();
    for (const results of [componentResults.slice(0, 1), [componentResults[0], componentResults[0]]]) {
      expect(buildDeviceMediaUploadRequest(item, { complete: true, componentResults: results }, options)).toBeNull();
    }
    expect(
      buildDeviceMediaUploadRequest(
        { ...item, components: item.components.slice(0, 1) },
        { complete: true, componentResults },
        options
      )
    ).toBeNull();
  });
});

describe('device media library access', () => {
  beforeEach(() => {
    mockedPlatform.OS = 'android';
    getPermissionsAsync.mockResolvedValue(grantedPermission);
    requestPermissionsAsync.mockResolvedValue(grantedPermission);
    getAssetsAsync.mockResolvedValue({ assets: [], hasNextPage: false });
    getAlbumAsync.mockResolvedValue(null);
    getAlbumsAsync.mockResolvedValue([]);
    getAssetInfoAsync.mockResolvedValue({});
    onTestFinished(stubNativeModule('expo', { requireOptionalNativeModule: () => ({}) }));
    return stubNativeModule('expo-media-library/legacy', {
      getPermissionsAsync,
      requestPermissionsAsync,
      getAssetsAsync,
      getAlbumAsync,
      getAlbumsAsync,
      getAssetInfoAsync,
      MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
      SortBy: { creationTime: 'creationTime', modificationTime: 'modificationTime' },
    });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  const deferredPhoto = {
    platformAssetId: 'photo',
    platform: 'ios',
    uri: 'ph://photo',
    filename: 'photo.jpg',
    type: 'photo',
    size: null,
    creationTime: 1,
    modificationTime: 2,
    sourceAlbums: [{ id: 'ios:library', title: 'Library' }],
    availability: 'available',
  };
  const deferredMain = {
    ...deferredPhoto,
    identity: 'ios:photo',
    inCloud: false,
    mediaSubtypes: [],
    detailsResolved: false,
    role: 'main',
  };

  it('keeps unasked Android access distinct from denial without prompting during enumeration', async () => {
    getPermissionsAsync.mockResolvedValue({
      status: 'undetermined',
      accessPrivileges: 'none',
      canAskAgain: true,
      granted: false,
    });

    const { permission } = await listDeviceMediaPage({ scope: 'camera-roll', resolveDetails: false });
    expect(permission).toMatchObject({ status: 'undetermined', granted: false, canAskAgain: true });
    expect(getAssetsAsync).not.toHaveBeenCalled();
    expect(requestPermissionsAsync).not.toHaveBeenCalled();
    expect(getPermissionsAsync).toHaveBeenCalledWith(false, ['photo', 'video']);
    expect(await requestDeviceMediaPermission()).toMatchObject({ granted: true });
    expect(requestPermissionsAsync).toHaveBeenCalledWith(false, ['photo', 'video']);
  });

  const photo = (os, creationTime) => ({
    id: 'one',
    mediaType: 'photo',
    filename: 'one.jpg',
    modificationTime: Date.UTC(2024, 6, 2),
    creationTime,
    uri: os === 'ios' ? 'ph://one' : 'file:///storage/emulated/0/DCIM/Camera/one.jpg',
  });
  const taken = Date.UTC(2023, 5, 1);

  it.each(['android', 'ios'])(
    'indexes %s owners and reads only requested IDs and their companions under the current grant',
    async (os) => {
      mockedPlatform.OS = os;
      const main = { ...photo(os, taken), albumId: 'camera' };
      const raw = { ...main, id: 'raw', filename: 'one.dng' };
      const companions = { access: 'all', album: 'camera', groups: new Map([['pair', [main, raw]]]) };
      const native = {
        cameraRollTimeline: vi.fn(async () => ({
          ids: ['raw', 'one', 'old'],
          dates: [taken + 1, taken, 1],
          sizes: [82, 42, 0],
        })),
        cameraRollMembers: vi.fn(async () => [raw, main]),
      };
      onTestFinished(
        stubNativeModule('expo', { requireNativeModule: () => native, requireOptionalNativeModule: () => native })
      );
      expect(await cameraRollTimeline(companions)).toEqual([
        { id: 'media:' + os + ':one', assetId: 'one', time: taken, mainSize: 42 },
        { id: 'media:' + os + ':old', assetId: 'old', time: 1 },
      ]);
      const options = { scope: 'camera-roll', companions, cameraRollIds: ['one'], resolveDetails: false };
      const page = await listDeviceMediaPage(options);
      expect(page.items).toMatchObject([{ platformAssetId: 'one', components: [{ role: 'main' }, { role: 'raw' }] }]);
      expect(native.cameraRollMembers).toHaveBeenCalledExactlyOnceWith(['one', 'raw']);
      expect(getAssetsAsync).not.toHaveBeenCalled();
      expect(getAssetInfoAsync).not.toHaveBeenCalled();
      getPermissionsAsync.mockResolvedValueOnce({ status: 'denied', accessPrivileges: 'none' });
      expect((await listDeviceMediaPage(options)).items).toEqual([]);
      expect(native.cameraRollMembers).toHaveBeenCalledTimes(1);
    }
  );

  it.each(
    [40, 100].flatMap((limit) =>
      ['PXL.DNG', 'PXL.xmp', 'pxl.JPG.XMP', 'PXL.mov'].flatMap((name) =>
        [false, true].map((first) => [limit, name, first])
      )
    )
  )('groups across page %i with %s first=%s and emits only on the original page', async (limit, name, first) => {
    const asset = (filename) => ({
      ...photo('android', taken),
      id: filename,
      filename,
      albumId: 'camera',
      mediaType: /\.mov$/i.test(filename) ? 'video' : /\.xmp$/i.test(filename) ? 'unknown' : 'photo',
    });
    const assets = Array.from({ length: limit + 1 }, (_, n) => asset(n + '.jpg'));
    const pair = [asset('PXL.jpg'), asset(name)];
    assets.splice(limit - 1, 2, ...(first ? pair.reverse() : pair));
    getAssetsAsync.mockImplementation(async ({ first, after = '0' }) => {
      const end = Number(after) + first;
      return { assets: assets.slice(Number(after), end), hasNextPage: end < assets.length, endCursor: String(end) };
    });
    const options = { limit, scope: { albumId: 'camera' }, resolveDetails: false };
    const page = await listDeviceMediaPage(options);
    const next = await listDeviceMediaPage({ ...options, cursor: page.nextCursor, companions: page.companions });
    const items = [...page.items, ...next.items];
    expect(items).toHaveLength(limit);
    expect(
      (first ? next : page).items.find((item) => item.filename === 'PXL.jpg')?.components.map((c) => c.filename)
    ).toEqual(['PXL.jpg', name]);
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('isolates identical names by album ID and retains unpaired or ambiguous sidecars for attention', async () => {
    const row = (albumId, filename) => ({
      ...photo('android', taken),
      albumId,
      filename,
      id: albumId + '/' + filename,
    });
    const assets = [
      row('A', 'one.jpg'),
      row('B', 'one.jpg'),
      row('B', 'one.JPG.XMP'),
      row('a', 'one.dng'),
      row('C', 'one.jpg.xmp'),
      row('D', 'one.jpg'),
      row('D', 'one.jpg.xmp'),
      row('D', 'one.xmp'),
      row('E', 'one.edit.jpg'),
      row('E', 'one.edit.xmp'),
      row('E', 'one.jpg'),
    ];
    getAssetsAsync.mockResolvedValue({ assets, hasNextPage: false });
    const { items } = await listDeviceMediaPage({ resolveDetails: false });
    expect(items.map((item) => item.components.map((c) => c.platformAssetId))).toEqual([
      ['A/one.jpg'],
      ['B/one.jpg', 'B/one.JPG.XMP'],
      ['a/one.dng'],
      ['C/one.jpg.xmp'],
      ['D/one.jpg', 'D/one.jpg.xmp', 'D/one.xmp'],
      ['E/one.edit.jpg', 'E/one.edit.xmp'],
      ['E/one.jpg'],
    ]);
    expect(items.filter((item) => item.unsupported).map((item) => item.platformAssetId)).toEqual([
      'C/one.jpg.xmp',
      'D/one.jpg',
    ]);
  });

  it('keeps the Live Photo pair when a separately listed RAW comes first in a limited PhotoKit collection', async () => {
    mockedPlatform.OS = 'ios';
    getPermissionsAsync.mockResolvedValue({ ...grantedPermission, accessPrivileges: 'limited' });
    const live = { ...photo('ios', taken), mediaSubtypes: ['livePhoto'] };
    const raw = { ...photo('ios', taken), id: 'raw', filename: 'one.dng', uri: 'ph://raw' };
    const getAssets = vi
      .fn()
      .mockResolvedValueOnce({ assets: [raw], hasNextPage: true, endCursor: 'raw' })
      .mockResolvedValueOnce({ assets: [live], hasNextPage: false });
    const companionCandidates = vi.fn(async () => [live, raw]);
    onTestFinished(
      stubNativeModule('expo', {
        requireNativeModule: () => ({ getAssets }),
        requireOptionalNativeModule: () => ({ companionCandidates }),
      })
    );
    const options = { scope: { albumId: 'favorites' }, resolveDetails: false, limit: 1 };
    const first = await listDeviceMediaPage(options);
    const next = await listDeviceMediaPage({ ...options, cursor: first.nextCursor, companions: first.companions });
    expect(first.items).toHaveLength(0);
    expect(next.items).toMatchObject([
      { id: 'live-photo:ios:one', components: [{ role: 'main' }, { role: 'live-photo-video' }, { role: 'raw' }] },
    ]);
    expect(companionCandidates).toHaveBeenCalledExactlyOnceWith('favorites');
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it.each([
    ['android', 0, null],
    ['android', null, null],
    ['android', taken, taken],
    ['ios', 0, 0],
  ])('normalizes %s creation time %s for Gallery and backup', async (os, creationTime, expected) => {
    mockedPlatform.OS = os;
    const asset = photo(os, creationTime);
    getAssetsAsync.mockResolvedValue({ assets: [asset], hasNextPage: false });
    const libraryChanges = async () => ({ token: 'next', assets: [asset] });
    onTestFinished(stubNativeModule('expo', { requireOptionalNativeModule: () => ({ libraryChanges }) }));

    const page = await listDeviceMediaPage({ resolveDetails: false });
    const changes = await deviceMediaHistory()('previous', null);
    for (const [item] of [page.items, changes.items]) {
      expect(item).toMatchObject({ creationTime: expected, modificationTime: asset.modificationTime });
      const componentResults = [
        { componentId: item.components[0].identity, result: { sha256: 'a'.repeat(64), size: 42 } },
      ];
      const request = buildDeviceMediaUploadRequest(
        item,
        { complete: true, componentResults },
        { clientUploadId: 'upload', installationId: 'installation' }
      );
      expect(request.capturedAt).toEqual(expected === null ? undefined : new Date(expected));
      expect(request.components[0].modifiedAt).toEqual(new Date(asset.modificationTime));
    }
  });

  it.each(['android', 'ios'])('bounds %s history to full access and normalizes only the scoped changes', async (os) => {
    mockedPlatform.OS = os;
    const asset = photo(os, taken);
    const libraryChanges = vi.fn(async () => ({ token: 'next', assets: [asset] }));
    const requireOptionalNativeModule = vi.fn(() => ({ libraryChanges }));
    onTestFinished(stubNativeModule('expo', { requireOptionalNativeModule }));
    const read = deviceMediaHistory();
    expect(requireOptionalNativeModule).toHaveBeenCalledWith(
      os === 'ios' ? 'SpaceSiloCameraRoll' : 'SpaceSiloMediaSync'
    );
    getPermissionsAsync.mockResolvedValueOnce({ ...grantedPermission, accessPrivileges: 'limited' });
    expect(await read('old', null)).toBeUndefined();
    expect(libraryChanges).not.toHaveBeenCalled();
    expect(await read('old', null)).toMatchObject({
      token: 'next',
      changedIds: ['one'],
      items: [{ platform: os, platformAssetId: 'one' }],
    });
    expect(libraryChanges).toHaveBeenCalledWith('old', null);
    libraryChanges.mockResolvedValueOnce({ token: 'gap' });
    expect((await read('old', 'album')).items).toBeUndefined();
    expect(libraryChanges).toHaveBeenLastCalledWith('old', 'album');
    libraryChanges.mockResolvedValueOnce({ token: 'large', assets: Array(101).fill(asset) });
    expect((await read('old', null)).items).toBeUndefined();
    if (os === 'android') {
      libraryChanges.mockResolvedValueOnce({
        token: 'other',
        assets: [{ ...asset, uri: 'file:///storage/emulated/0/Download/one.jpg' }],
      });
      expect((await read('old', null)).items).toBeUndefined();
    }
    expect(getAssetsAsync).not.toHaveBeenCalled();
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('batches Android Camera Roll sizes and leaves missing, changed or moved files unresolved', async () => {
    const assets = Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      filename: `${i}.jpg`,
      uri: `file:///storage/emulated/0/DCIM/Camera/${i}.jpg`,
      albumId: 'camera',
      mediaType: 'photo',
      modificationTime: 123000,
    }));
    getAlbumAsync.mockResolvedValue({ id: 'camera', title: 'Camera' });
    getAssetsAsync.mockResolvedValue({ assets, hasNextPage: false });
    const members = assets.slice(0, -1).map((asset) => ({ ...asset, size: 345 }));
    members[0].modificationTime++;
    members[1].albumId = 'moved';
    members[2].uri = members[3].uri;
    const cameraRollMembers = vi.fn().mockResolvedValueOnce(members).mockRejectedValueOnce(new Error('offline'));
    onTestFinished(stubNativeModule('expo', { requireOptionalNativeModule: () => ({ cameraRollMembers }) }));
    const options = { scope: 'camera-roll', resolveDetails: false };
    const page = await listDeviceMediaPage(options);
    expect(cameraRollMembers).toHaveBeenCalledExactlyOnceWith(assets.map((asset) => asset.id));
    expect(page.items).toHaveLength(40);
    for (const item of page.items) {
      const size = ['0', '1', '2', '39'].includes(item.platformAssetId) ? null : 345;
      expect(item.size).toBe(size);
      expect(item.components[0].size).toBe(size);
    }
    const retry = await listDeviceMediaPage(options);
    expect(retry.items).toHaveLength(40);
    expect(retry.items.every((item) => item.size === null)).toBe(true);
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('uses the DCIM camera bucket, not another album named Camera, and preserves the page cursor', async () => {
    const photo = (id, folder) => ({
      id,
      uri: `file:///storage/emulated/0/${folder}/${id}.jpg`,
      filename: `${id}.jpg`,
      mediaType: 'photo',
    });
    getAlbumAsync.mockResolvedValue({ id: 'impostor', title: 'Camera' });
    getAlbumsAsync.mockResolvedValue([
      { id: 'screenshots', title: 'Screenshots' },
      { id: 'impostor', title: 'Camera' },
      { id: 'camera', title: 'Camera' },
    ]);
    getAssetsAsync
      .mockResolvedValueOnce({ assets: [photo('app', 'Pictures/Camera')], hasNextPage: false })
      .mockResolvedValueOnce({
        assets: [photo('capture', 'DCIM/Camera'), photo('nested', 'Pictures/App/DCIM/Camera')],
        hasNextPage: true,
        endCursor: 'next',
      })
      .mockResolvedValue({ assets: [photo('older', 'DCIM/Camera')], hasNextPage: false });

    const page = await listDeviceMediaPage({ scope: 'camera-roll', limit: 2 });
    expect(page.items.map((item) => item.platformAssetId)).toEqual(['capture']);
    expect(page.hasMore).toBe(true);
    const next = await listDeviceMediaPage({
      scope: 'camera-roll',
      cursor: page.nextCursor,
      companions: page.companions,
    });
    expect(next.items.map((item) => item.platformAssetId)).toEqual(['older']);
    expect(getAssetsAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        album: 'camera',
        after: 'next',
        sortBy: [
          ['creationTime', false],
          ['modificationTime', false],
        ],
      })
    );
    expect(getAlbumAsync).toHaveBeenCalledTimes(1);
    expect(getAlbumsAsync).toHaveBeenCalledTimes(1);
    const { albums } = await listDeviceMediaAlbums();
    expect(albums.map(({ id }) => id)).toEqual(['impostor', 'camera', 'screenshots']);
  });

  it('returns an empty Camera Roll without scanning other folders, which can still be mapped explicitly', async () => {
    expect(await listDeviceMediaPage({ scope: 'camera-roll' })).toMatchObject({ items: [], hasMore: false });
    expect(getAlbumAsync).toHaveBeenCalledWith('Camera');
    expect(getAssetsAsync).not.toHaveBeenCalled();

    await listDeviceMediaPage({ scope: { albumId: 'screenshots' } });
    expect(getAssetsAsync).toHaveBeenCalledWith(expect.objectContaining({ album: 'screenshots' }));
  });

  it('routes limited iOS Camera Roll access through the PhotoKit module, not the legacy album API', async () => {
    mockedPlatform.OS = 'ios';
    getPermissionsAsync.mockResolvedValue({ ...grantedPermission, accessPrivileges: 'limited' });
    const getAssets = vi.fn().mockResolvedValue({ assets: [], hasNextPage: false });
    const requireNativeModule = vi.fn().mockReturnValue({ getAssets });
    onTestFinished(stubNativeModule('expo', { requireNativeModule }));

    const page = await listDeviceMediaPage({ scope: 'camera-roll', cursor: 'previous', limit: 40 });
    expect(page.permission.status).toBe('limited');
    expect(requireNativeModule).toHaveBeenCalledWith('SpaceSiloCameraRoll');
    expect(getAssets).toHaveBeenCalledWith(40, 'previous', null);
    expect(getAlbumAsync).not.toHaveBeenCalled();
    expect(getAlbumsAsync).not.toHaveBeenCalled();
    expect(getAssetsAsync).not.toHaveBeenCalled();

    await listDeviceMediaPage({ scope: { albumId: 'favorites' }, cursor: 'album-cursor', limit: 25 });
    expect(getAssets).toHaveBeenLastCalledWith(25, 'album-cursor', 'favorites');
  });

  it('probes only the requested PhotoKit members in bounded batches without resolving files', async () => {
    mockedPlatform.OS = 'ios';
    const cameraRollMembers = vi.fn(async (ids) =>
      ids.filter((id) => id !== 'hidden').map((id) => ({ id, uri: 'ph://' + id }))
    );
    const requireOptionalNativeModule = vi.fn(() => ({ cameraRollMembers }));
    onTestFinished(stubNativeModule('expo', { requireOptionalNativeModule }));
    const members = await readCameraRollMembers([...Array.from({ length: 100 }, (_, i) => String(i)), 'hidden']);
    expect(requireOptionalNativeModule).toHaveBeenCalledWith('SpaceSiloCameraRoll');
    expect(cameraRollMembers.mock.calls.map(([ids]) => ids.length)).toEqual([100, 1]);
    expect(members.get('0').sourceId).toBe('ios:library');
    expect(members.has('hidden')).toBe(false);
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
    expect(getAssetsAsync).not.toHaveBeenCalled();
  });

  const libraryPhoto = (id, fields = {}) => ({
    id: String(id),
    filename: `${id}.jpg`,
    mediaType: 'photo',
    uri: `ph://${id}`,
    ...fields,
  });

  it.each([0, 30])('queries supported Android media types without per-asset reads for %i items', async (count) => {
    getAssetsAsync.mockResolvedValue({
      assets: Array.from({ length: count }, (_, id) => libraryPhoto(id, { uri: `file:///${id}.jpg` })),
      hasNextPage: false,
    });
    const page = await listDeviceMediaPage();
    expect(page.error).toBeUndefined();
    expect(page.items).toHaveLength(count);
    expect(getAssetsAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaType: ['photo', 'video', 'unknown'] }));
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('bounds concurrent iOS metadata reads', async () => {
    mockedPlatform.OS = 'ios';
    getAssetsAsync.mockResolvedValue({
      assets: Array.from({ length: 30 }, (_, id) => libraryPhoto(id, { creationTime: id, modificationTime: id })),
      hasNextPage: false,
    });
    let active = 0;
    let maxActive = 0;
    getAssetInfoAsync.mockImplementation(async (id) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return libraryPhoto(id, { creationTime: 1, modificationTime: 1 });
    });

    await listDeviceMediaPage();

    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(12);
  });

  it('uses page metadata directly for fast library browsing', async () => {
    getAssetsAsync.mockResolvedValue({
      assets: [
        libraryPhoto('1', { albumId: 'camera', creationTime: 1, modificationTime: 1 }),
        libraryPhoto('live', {
          albumId: 'camera',
          creationTime: 2,
          modificationTime: 2,
          filename: 'live.heic',
          mediaSubtypes: ['livePhoto'],
        }),
      ],
      hasNextPage: false,
    });

    const page = await listDeviceMediaPage({ resolveDetails: false });

    expect(page.items[0]).toMatchObject({
      id: 'media:android:1',
      uri: 'ph://1',
      components: [{ detailsResolved: true }],
    });
    expect(page.items.find((item) => item.id === 'live-photo:android:live')).toMatchObject({
      availability: 'available',
      components: [{ detailsResolved: true }, { detailsResolved: true }],
    });
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('appends new pages without reordering or replacing the existing items', () => {
    const first = { id: 'first' };
    const second = { id: 'second' };
    const current = [second, first];

    expect(appendDeviceMediaItems(current, [first, { id: 'third' }])).toEqual([second, first, { id: 'third' }]);
  });

  it('resolves deferred iOS details before the item is used', async () => {
    mockedPlatform.OS = 'ios';
    getAssetInfoAsync.mockResolvedValue(
      libraryPhoto('photo', {
        albumId: 'camera',
        creationTime: 1,
        modificationTime: 2,
        localUri: 'file:///photo.jpg',
      })
    );
    const item = { ...deferredPhoto, id: 'media:ios:photo', components: [{ ...deferredMain }] };

    await expect(resolveDeviceMediaItemDetails(item)).resolves.toMatchObject({
      uri: 'file:///photo.jpg',
      components: [{ detailsResolved: true }],
    });
  });

  it('keeps the original logical item when one deferred component cannot be resolved', async () => {
    mockedPlatform.OS = 'ios';
    getAssetInfoAsync.mockImplementation(async (id) => {
      if (id === 'sidecar') throw new Error('missing');
      return libraryPhoto(id, { creationTime: 1, modificationTime: 2, uri: `file:///${id}.jpg` });
    });
    const item = {
      ...deferredPhoto,
      id: 'media:ios:photo',
      components: [
        { ...deferredMain },
        {
          ...deferredMain,
          identity: 'ios:sidecar',
          platformAssetId: 'sidecar',
          uri: 'ph://sidecar',
          filename: 'sidecar.xmp',
          role: 'xmp',
        },
      ],
    };

    await expect(resolveDeviceMediaItemDetails(item)).resolves.toBe(item);
  });

  it('resolves a Live Photo from its parent without trusting a temporary video ID or dropping a missing pair', async () => {
    mockedPlatform.OS = 'ios';
    const item = {
      ...deferredPhoto,
      id: 'live-photo:ios:photo',
      components: [
        { ...deferredMain, mediaSubtypes: ['livePhoto'] },
        { ...deferredMain, platformAssetId: 'photo:live-photo-video', role: 'live-photo-video' },
      ],
    };
    const info = libraryPhoto('photo', { modificationTime: 2 });
    getAssetInfoAsync.mockResolvedValueOnce(info);
    await expect(resolveDeviceMediaItemDetails(item)).resolves.toBe(item);
    getAssetInfoAsync
      .mockResolvedValueOnce({
        ...info,
        mediaSubtypes: ['livePhoto'],
        pairedVideoAsset: { id: 'temporary', uri: 'file:///temporary.mov', modificationTime: 3 },
      })
      .mockRejectedValueOnce(new Error('not a library asset'));
    await expect(resolveDeviceMediaItemDetails(item)).resolves.toMatchObject({
      components: [
        { platformAssetId: 'photo', detailsResolved: true },
        // The native reader validates both resources against the PhotoKit parent.
        { platformAssetId: 'photo:live-photo-video', modificationTime: 2, detailsResolved: true },
      ],
    });
  });

  it('does not enumerate the library before permission is granted', async () => {
    getPermissionsAsync.mockResolvedValue({
      status: 'denied',
      accessPrivileges: 'none',
      canAskAgain: true,
    });

    expect(await readDeviceMediaPermission()).toMatchObject({ status: 'denied', granted: false });
    expect(await listDeviceMediaPage()).toMatchObject({ error: 'permission-denied', items: [] });
    expect((await listDeviceMediaAlbums()).albums).toEqual([]);
    expect(getAlbumsAsync).not.toHaveBeenCalled();
    expect(getAssetsAsync).not.toHaveBeenCalled();
  });
});

it('coalesces updates under one quiet Android identifier, routes taps and cancels pending updates', async () => {
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  mockedPlatform.OS = 'android';
  const notifications = {
    getPermissionsAsync: vi.fn().mockResolvedValue({ status: 'denied', canAskAgain: true }),
    requestPermissionsAsync: vi.fn().mockResolvedValue({ status: 'granted' }),
    setNotificationHandler: vi.fn(),
    setNotificationChannelAsync: vi.fn(),
    AndroidImportance: { LOW: 2 },
    AndroidNotificationPriority: { LOW: 'low' },
    scheduleNotificationAsync: vi.fn().mockResolvedValue('id'),
    dismissNotificationAsync: vi.fn().mockResolvedValue(undefined),
    getLastNotificationResponse: vi.fn(),
    clearLastNotificationResponse: vi.fn(),
    addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  };
  onTestFinished(stubNativeModule('expo-notifications', notifications));

  await requestSyncNotificationPermission();
  expect(notifications.setNotificationHandler).toHaveBeenCalledOnce();
  expect(notifications.setNotificationChannelAsync).toHaveBeenCalledOnce();
  expect(notifications.setNotificationChannelAsync).toHaveBeenCalledBefore(notifications.requestPermissionsAsync);
  expect(notifications.requestPermissionsAsync).toHaveBeenCalledOnce();
  const post = notifications.scheduleNotificationAsync;
  const update = (uploaded, activity = 'uploading') =>
    updateDeviceMediaSyncProgressNotification({
      activity,
      summary: { ...createEmptySyncRunSummary(), uploaded },
      privateValue: 'secret',
    });
  notifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
  await update(99);
  await update(100);
  await update(101);
  expect(post).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(3000);
  expect(post).toHaveBeenCalledTimes(2);
  const first = post.mock.calls[0][0];
  const last = post.mock.calls[1][0];
  expect(last.identifier).toBe(first.identifier);
  expect(last.content).toMatchObject({ sticky: true, sound: false, data: { url: '/sync' }, priority: 'low' });
  expect(last.content.body).toContain('101 ');
  expect(JSON.stringify(last)).not.toContain('secret');
  const open = vi.fn();
  const remove = listenForSyncNotification(open);
  const handle = notifications.addNotificationResponseReceivedListener.mock.calls[0][0];
  handle({ notification: { request: { ...first, identifier: 'other' } } });
  handle({ notification: { request: first } });
  expect(open).toHaveBeenCalledOnce();
  remove();
  await update(101, 'waiting');
  expect(post.mock.calls.at(-1)[0].content.body).toContain('waiting');
  expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
  await update(102);
  await clearDeviceMediaSyncProgressNotification();
  expect(notifications.dismissNotificationAsync).toHaveBeenCalledWith(first.identifier);
  await vi.advanceTimersByTimeAsync(4000);
  notifications.getPermissionsAsync.mockResolvedValue({ status: 'denied' });
  await update(103);
  expect(post).toHaveBeenCalledTimes(3);

  notifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
  const service = { begin: vi.fn(async () => true), progress: vi.fn(), release: vi.fn() };
  await beginSyncExecution(service, { activity: 'scanning', summary: createEmptySyncRunSummary() });
  await update(104);
  await update(105);
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.progress).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('105 '));
  expect(JSON.stringify(service.progress.mock.calls)).not.toContain('secret');
  await update(106);
  await endSyncExecution(service);
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.release).toHaveBeenCalledOnce();
  expect(service.progress).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledTimes(3);
  await update(106, 'waiting');
  expect(post).toHaveBeenCalledTimes(4);
  await clearDeviceMediaSyncProgressNotification();
});
