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
  mocks.hashItems.mockImplementation(async (items: DeviceMediaItem[], options) => {
    for (const item of items) await options.onResult(hashed(item));
    return items.map(hashed);
  });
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
    const addPhotos = vi.fn(async (id, { photoIds }) => ({ id, groupId: 'group', photoIds }));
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

  it('counts past 100 while the library grows, with page read-ahead, and marks a limited scan', async () => {
    const items = Array.from({ length: 205 }, (_, index) => photo(String(index)));
    const counts: number[] = [];
    const progress = createSyncProgress(({ summary }) => counts.push(summary.uploaded));
    let remaining = 200;
    mocks.listPage.mockImplementation(async ({ cursor = '0' }) => {
      const start = Number(cursor);
      if (start) expect(progress.summary.uploaded).toBeLessThan(start);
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

  it('grows checks under load and avoids one request per asset', async () => {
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

    expect(batches[0]).toBe(3);
    expect(Math.max(...batches)).toBeLessThanOrEqual(100);
    expect(batches.length).toBeLessThan(15);
    expect(uploadBatch.mock.calls.flatMap(([items]) => items)).toEqual(items);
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

it('starts photos while video hashing is blocked, bounds a slow server and drains before completing', async () => {
  const video = { ...photo('video'), type: 'video' as const };
  const photos = Array.from({ length: 100 }, (_, i) => photo(String(i)));
  const videoHash = Promise.withResolvers<void>();
  const firstTransfer = Promise.withResolvers<void>();
  const server = Promise.withResolvers<void>();
  const checks: number[] = [];
  const completed: string[] = [];
  const activities = new Set<string>();
  let reads = 0;
  const videoTransfer = Promise.withResolvers<void>();
  let activeWorkers = 0;
  let peakWorkers = 0;
  let videoActive = false;
  let parallelPhotos = 0;
  let waitingOnVideo = false;
  mocks.listPage
    .mockResolvedValueOnce({ items: [video, ...photos.slice(0, 99)], permission, hasMore: true, nextCursor: 'next' })
    .mockResolvedValueOnce({ items: photos.slice(99), permission, hasMore: false });
  mocks.loadRoutineStatuses.mockResolvedValue(new Map());
  mocks.hashItems.mockImplementation(async (items: DeviceMediaItem[], options) => {
    for (const item of items) {
      if (item === video) {
        waitingOnVideo = true;
        await videoHash.promise;
        waitingOnVideo = false;
      }
      reads++;
      await options.onResult(hashed(item));
    }
  });
  const onScopeComplete = vi.fn();
  const run = runDeviceMediaSync({
    profile: createDefaultSyncProfile(),
    installationId: 'install',
    runId: 'run',
    client: {
      gallery: {
        checkDeviceMedia: async ({ assets }: { assets: object[] }) => {
          checks.push(assets.length);
          return {
            results: assets.map((asset) => ({
              ...asset,
              status: 'local-only',
              requiredComponents: 1,
              verifiedComponents: 0,
            })),
          };
        },
      },
    } as never,
    progress: createSyncProgress(({ activity }) => activities.add(activity)),
    shouldContinue: () => true,
    canContinue: async () => true,
    onScopeComplete,
    uploadBatch: async (items, _scope, prepared, workers) => {
      expect(items.length).toBeLessThanOrEqual(24);
      firstTransfer.resolve();
      await server.promise;
      return runDeviceMediaUploadBatch(
        items,
        async (item) => {
          expect(prepared.get(item.id)).toEqual(hashed(item));
          peakWorkers = Math.max(peakWorkers, ++activeWorkers);
          if (item === video) {
            videoActive = true;
            await videoTransfer.promise;
            videoActive = false;
          } else if (videoActive) parallelPhotos++;
          await Promise.resolve();
          activeWorkers--;
          completed.push(item.id);
          return { item, status: 'uploaded', result: 'uploaded' as const, mediaId: item.id };
        },
        workers
      );
    },
  });
  await firstTransfer.promise;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(waitingOnVideo).toBe(true);
  expect(mocks.listPage).toHaveBeenCalledTimes(2);
  expect(checks).toEqual([3, 6]);
  expect(reads).toBeLessThanOrEqual(3 + 6 + 12 + 1);
  expect(onScopeComplete).not.toHaveBeenCalled();
  videoHash.resolve();
  server.resolve();
  await vi.waitFor(() => expect(parallelPhotos).toBeGreaterThan(24));
  expect(peakWorkers).toBe(3);
  expect(onScopeComplete).not.toHaveBeenCalled();
  videoTransfer.resolve();
  expect(await run).toMatchObject({ completed: true, summary: { uploaded: 101, pending: 0 } });
  expect(new Set(completed).size).toBe(101);
  expect(completed.indexOf(video.id)).toBeGreaterThan(0);
  expect(checks.length).toBeLessThan(12);
  expect(onScopeComplete).toHaveBeenCalledOnce();
  expect(activities).toEqual(new Set(['scanning', 'hashing', 'checking', 'uploading']));
});

it('abandons an interrupted check and ignores its late answer after resume', async () => {
  const item = photo('interrupted');
  mocks.listPage.mockResolvedValue({ items: [item], permission, hasMore: false });
  mocks.loadRoutineStatuses.mockResolvedValue(new Map());
  const pending = Promise.withResolvers<unknown>();
  const checking = Promise.withResolvers<void>();
  const controller = new AbortController();
  const check = vi
    .fn()
    .mockImplementationOnce((_request, signal) => {
      signal.addEventListener('abort', () => pending.resolve({ results: [] }));
      checking.resolve();
      return pending.promise;
    })
    .mockImplementationOnce(async ({ assets }) => ({
      results: [
        { ...assets[0], requiredComponents: 1, verifiedComponents: 1, status: 'on-server', mediaId: 'matched' },
      ],
    }));
  const options = {
    client: { gallery: { checkDeviceMedia: check } } as never,
    profile: createDefaultSyncProfile(),
    runId: 'same',
    installationId: 'install',
    shouldContinue: () => true,
    canContinue: async () => true,
    uploadBatch: vi.fn(),
    progress: createSyncProgress(),
    onScopeComplete: vi.fn(),
  };
  const interrupted = runDeviceMediaSync({ ...options, signal: controller.signal });
  await checking.promise;
  controller.abort();
  expect(await interrupted).toMatchObject({ completed: false, waiting: true });
  expect(options.onScopeComplete).not.toHaveBeenCalled();
  expect(mocks.saveStatuses).not.toHaveBeenCalled();
  expect(await runDeviceMediaSync(options)).toMatchObject({
    completed: true,
    summary: { deduplicated: 1, pending: 0 },
  });
  expect(options.uploadBatch).not.toHaveBeenCalled();
  expect(mocks.saveStatuses).toHaveBeenCalledOnce();
});
