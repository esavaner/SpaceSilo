import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceMediaItem } from '../src/lib/device-media-library';
import { runDeviceMediaSync, runDeviceMediaUploadBatch } from '../src/lib/device-media-sync-runner';
import { createSyncProgress } from '../src/lib/device-media-sync-progress';
import { createDefaultSyncProfile, createSyncMapping } from '../src/utils/device-media-sync-state';

const mocks = vi.hoisted(() => ({
  hashItem: vi.fn(),
  hashItems: vi.fn(),
  listAlbums: vi.fn(),
  listPage: vi.fn(),
  loadRoutineStatuses: vi.fn(),
  saveStatuses: vi.fn(),
  statuses: new Map<string, unknown>(),
  writePlacements: vi.fn(),
}));

vi.mock('../src/lib/device-media-library', () => ({
  buildDeviceMediaHashCacheKey: (component: DeviceMediaItem['components'][number]) =>
    JSON.stringify([component.platformAssetId, component.size, component.modificationTime]),
  getDeviceMediaManifestRole: (component: { role: string }) => component.role,
  getDeviceMediaSourceId: (item: DeviceMediaItem) => `${item.platform}:library`,
  hashDeviceMediaItem: mocks.hashItem,
  hashDeviceMediaItems: mocks.hashItems,
  listDeviceMediaAlbums: mocks.listAlbums,
  listDeviceMediaPage: mocks.listPage,
}));

vi.mock('../src/lib/device-media-store', () => ({
  writeDeviceMediaPlacements: mocks.writePlacements,
  readDeviceMediaStatuses: async () => mocks.statuses,
  writeDeviceMediaStatuses: mocks.saveStatuses,
}));

vi.mock('../src/lib/device-media-upload', () => ({
  buildDeviceMediaUploadRequest: vi.fn(),
  writeDeviceMediaChunk: vi.fn(),
}));

vi.mock('../src/utils/device-media-status-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/device-media-status-cache')>()),
  loadRoutineDeviceMediaStatusCache: mocks.loadRoutineStatuses,
}));

const permission = {
  status: 'granted' as const,
  accessPrivileges: 'all' as const,
  canAskAgain: true,
  granted: true,
};

const photo = (id: string): DeviceMediaItem => {
  const component = {
    identity: `android:${id}`,
    platformAssetId: id,
    platform: 'android' as const,
    uri: `file:///${id}.jpg`,
    filename: `${id}.jpg`,
    type: 'photo' as const,
    size: 3,
    creationTime: 1,
    modificationTime: 2,
    sourceAlbums: [],
    availability: 'available' as const,
    inCloud: false,
    mediaSubtypes: [],
    detailsResolved: true,
    role: 'main' as const,
  };
  return {
    id: `media:android:${id}`,
    platformAssetId: id,
    platform: 'android',
    uri: component.uri,
    filename: component.filename,
    type: 'photo',
    size: component.size,
    creationTime: component.creationTime,
    modificationTime: component.modificationTime,
    sourceAlbums: [],
    availability: 'available',
    components: [component],
  };
};

const hashed = (item: DeviceMediaItem) => ({
  itemId: item.id,
  item,
  complete: true,
  availability: 'available' as const,
  componentResults: [
    {
      componentId: item.components[0].identity,
      role: item.components[0].role,
      result: {
        status: 'cached' as const,
        cacheKey: item.components[0].identity,
        sha256: 'a'.repeat(64),
        size: 3,
      },
    },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.statuses.clear();
  mocks.saveStatuses.mockImplementation(async (_server, _account, rows: { assetId: string }[]) => {
    for (const row of rows) mocks.statuses.set(row.assetId, row);
  });
  mocks.writePlacements.mockResolvedValue(undefined);
  mocks.hashItems.mockImplementation(async (items: DeviceMediaItem[]) => items.map(hashed));
});

describe('device media sync runner', () => {
  it('discards a late hash batch when the run is canceled during a read', async () => {
    let active = true;
    const item = photo('asset');
    mocks.listPage.mockResolvedValueOnce({ items: [item], hasMore: false, permission });
    mocks.loadRoutineStatuses.mockResolvedValueOnce(new Map());
    mocks.hashItems.mockImplementationOnce(async (_items, options) => {
      expect(options.shouldContinue()).toBe(true);
      active = false;
      expect(options.shouldContinue()).toBe(false);
      return [hashed(item)];
    });
    const checkDeviceMedia = vi.fn();
    const uploadBatch = vi.fn();
    const result = await runDeviceMediaSync({
      client: { gallery: { checkDeviceMedia } } as never,
      installationId: 'installation',
      profile: createDefaultSyncProfile({ serverId: 'server', accountId: 'account', personalGroupId: 'group' }),
      runId: 'run',
      shouldContinue: () => active,
      canContinue: async () => true,
      uploadBatch,
    });
    expect(result).toMatchObject({ completed: false, waiting: false });
    expect(checkDeviceMedia).not.toHaveBeenCalled();
    expect(uploadBatch).not.toHaveBeenCalled();
    expect(mocks.saveStatuses).not.toHaveBeenCalled();
  });

  it('checks and uploads a mapped asset once across Camera Roll and multiple mappings', async () => {
    const item = photo('shared');
    const mappings = ['first', 'second'].map((id) =>
      createSyncMapping({
        sourceAlbumId: 'camera',
        sourceAlbumTitle: 'Camera',
        targetAlbumId: id,
        targetAlbumName: id,
      })
    );
    mocks.listAlbums.mockResolvedValue({ permission, albums: [{ id: 'camera', title: 'Camera' }] });
    mocks.listPage.mockResolvedValue({
      items: [item],
      cursor: null,
      limit: 100,
      hasMore: false,
      nextCursor: null,
      permission,
    });
    mocks.loadRoutineStatuses.mockImplementation(
      async (_serverId: string, _accountId: string, items: DeviceMediaItem[]) =>
        items.length
          ? new Map([
              [
                item.id,
                {
                  assetId: item.platformAssetId,
                  version: JSON.stringify(
                    item.components.map((component) =>
                      JSON.stringify([component.platformAssetId, component.size, component.modificationTime])
                    )
                  ),
                  modificationTime: item.modificationTime,
                  status: 'on-server',
                  mediaId: 'server-photo',
                  receiptId: 'receipt',
                  placedAlbumIds: [],
                  placementMappingIds: [],
                  lastVerifiedAt: Date.now(),
                },
              ],
            ])
          : new Map()
    );
    const check = vi.fn();
    const addPhotos = vi.fn().mockResolvedValue(undefined);
    const syncMembership = vi.fn(async (_albumId: string, request: { photoIds: string[] }) => ({
      available: true,
      photoIds: request.photoIds.length ? [] : request.photoIds,
    }));
    const uploadBatch = vi.fn();
    const profile = {
      ...createDefaultSyncProfile({
        serverId: 'server',
        accountId: 'account',
        personalGroupId: 'group',
      }),
      mappings,
    };

    const result = await runDeviceMediaSync({
      client: {
        album: { addPhotos, syncMembership },
        gallery: { checkDeviceMedia: check },
      } as never,
      installationId: 'installation',
      profile,
      runId: 'run',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch,
    });

    expect(result.completed).toBe(true);
    expect(result.summary).toMatchObject({ deduplicated: 1, uploaded: 0 });
    expect(mocks.listPage).toHaveBeenCalledTimes(3);
    expect(check).not.toHaveBeenCalled();
    expect(uploadBatch).not.toHaveBeenCalled();
    expect(addPhotos).toHaveBeenCalledTimes(2);
    expect(mocks.writePlacements).toHaveBeenCalledTimes(2);
  });

  it('counts past 100 while the library grows, before reading the next page, and marks a limited scan', async () => {
    const items = Array.from({ length: 205 }, (_, index) => photo(String(index)));
    const counts: number[] = [];
    const progress = createSyncProgress(({ summary }) => counts.push(summary.uploaded));
    let remaining = 200;
    mocks.listPage.mockImplementation(async ({ cursor = '0' }) => {
      const start = Number(cursor);
      expect(progress.summary.uploaded).toBe(start);
      if (start === 100) remaining = 205;
      return {
        items: items.slice(start, start + 100),
        permission: { ...permission, accessPrivileges: 'limited' },
        hasMore: start + 100 < remaining,
        nextCursor: start + 100 < remaining ? String(start + 100) : null,
      };
    });
    mocks.loadRoutineStatuses.mockImplementation(
      async (_server, _account, page: DeviceMediaItem[]) =>
        new Map(page.map((item) => [item.id, { status: 'local-only' }]))
    );
    const run = await runDeviceMediaSync({
      client: { gallery: {} } as never,
      installationId: 'install',
      runId: 'run',
      profile: createDefaultSyncProfile(),
      shouldContinue: () => true,
      canContinue: async () => true,
      progress,
      uploadBatch: async (batch) => {
        const results = batch.map((item) => ({
          item,
          status: 'uploaded',
          result: 'uploaded' as const,
          mediaId: item.id,
        }));
        for (const result of results) await progress.record([result]);
        return results;
      },
    });
    expect([...new Set(counts)]).toEqual(Array.from({ length: 206 }, (_, i) => i));
    expect(run.summary).toMatchObject({ uploaded: 205, pending: 0, incompleteScopes: 1, attention: 1 });
  });

  it('retains the rest of a suspended page, including successes after the first paused item', async () => {
    const items = ['waiting', 'committed', 'failed', 'canceled'].map(photo);
    mocks.listPage.mockResolvedValueOnce({ items, permission, hasMore: false });
    mocks.loadRoutineStatuses.mockResolvedValueOnce(new Map(items.map((item) => [item.id, { status: 'local-only' }])));
    const progress = createSyncProgress();
    const result = await runDeviceMediaSync({
      client: { gallery: {} } as never,
      installationId: 'install',
      runId: 'run',
      profile: createDefaultSyncProfile(),
      shouldContinue: () => true,
      canContinue: async () => true,
      progress,
      uploadBatch: async () => [
        { item: items[0], status: 'suspended' },
        { item: items[1], status: 'uploaded', result: 'uploaded', mediaId: 'media' },
        { item: items[2], status: 'failed' },
        { item: items[3], status: 'canceled' },
      ],
    });
    expect(result).toMatchObject({
      completed: false,
      waiting: true,
      summary: { pending: 1, uploaded: 1, failed: 1, canceled: 1 },
    });
    expect(await progress.finish()).toMatchObject({ pending: 0, uncertain: 1, uploaded: 1, failed: 1, canceled: 1 });
  });

  it('splits unverified checks into 100-item requests before uploading local-only media', async () => {
    const items = Array.from({ length: 205 }, (_, index) => photo(String(index)));
    mocks.listPage.mockResolvedValue({
      items,
      cursor: null,
      limit: 100,
      hasMore: false,
      nextCursor: null,
      permission,
    });
    mocks.loadRoutineStatuses.mockResolvedValue(new Map());
    const batches: number[] = [];
    const checkDeviceMedia = vi.fn(async ({ assets }: { assets: Array<{ sourceId: string; assetId: string }> }) => {
      batches.push(assets.length);
      return {
        personalGroupId: 'group',
        results: assets.map((asset) => ({
          ...asset,
          status: 'local-only',
          verifiedComponents: 0,
          requiredComponents: 1,
        })),
      };
    });
    const uploadBatch = vi.fn(async (uploadItems: DeviceMediaItem[]) =>
      uploadItems.map((item) => ({
        item,
        status: 'uploaded',
        result: 'uploaded' as const,
        mediaId: `server-${item.platformAssetId}`,
      }))
    );

    await runDeviceMediaSync({
      client: {
        album: { addPhotos: vi.fn(), syncMembership: vi.fn() },
        gallery: { checkDeviceMedia },
      } as never,
      installationId: 'installation',
      profile: createDefaultSyncProfile({
        serverId: 'server',
        accountId: 'account',
        personalGroupId: 'group',
      }),
      runId: 'run',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch,
    });

    expect(batches).toEqual([100, 100, 5]);
    expect(uploadBatch).toHaveBeenCalledTimes(1);
    expect(uploadBatch.mock.calls[0][0]).toHaveLength(205);
  });
});

it('runs at most three transfers and one video transfer at a time', async () => {
  const items = [
    photo('photo-a'),
    { ...photo('video-a'), type: 'video' as const },
    photo('photo-b'),
    photo('photo-c'),
    { ...photo('video-b'), type: 'video' as const },
  ];
  let active = 0;
  let activeVideos = 0;
  let maxActive = 0;
  let maxVideos = 0;
  const results = await runDeviceMediaUploadBatch(items, async (item) => {
    active += 1;
    if (item.type === 'video') activeVideos += 1;
    maxActive = Math.max(maxActive, active);
    maxVideos = Math.max(maxVideos, activeVideos);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    if (item.type === 'video') activeVideos -= 1;
    return item.id;
  });

  expect(maxActive).toBeLessThanOrEqual(3);
  expect(maxVideos).toBe(1);
  expect(results).toEqual(items.map((item) => item.id));
});
