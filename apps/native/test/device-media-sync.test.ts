import { describe, expect, it } from 'vitest';
import { recordDeviceMediaSyncScope, summarizeDeviceMediaSyncBatch } from '../src/utils/device-media-sync-run';
import {
  accumulateSyncRunSummary,
  advanceSyncDeadline,
  canEnableDeviceMediaSync,
  canRemoveDeviceMediaSyncMapping,
  coalesceSyncRequest,
  createDefaultSyncProfile,
  createEmptySyncRunSummary,
  createSyncMapping,
  getNextSyncDeadline,
  getDeviceMediaSyncScopes,
  interruptRestoredRun,
  parsePersistedSyncProfile,
  resolveSyncMappingHealth,
  serialize,
  startSyncRun,
} from '../src/utils/device-media-sync-state';

const profileBindings = { serverId: 'server-a', accountId: 'account-a', personalGroupId: 'group-a' };
const albumBindings = {
  sourceAlbumId: 'camera-stable',
  sourceAlbumTitle: 'Camera',
  targetAlbumId: 'gallery-a',
  targetAlbumName: 'Phone camera',
};
const verified = { completeScope: true, requiredComponentsVerified: true, placementResolved: true };

describe('device media sync state', () => {
  it('keeps the original start and scheduled deadline on restore and advances only a new run', () => {
    const first = startSyncRun({ ...createDefaultSyncProfile(profileBindings), nextRunAt: 10 }, 'first', 10, null);
    const restored = parsePersistedSyncProfile(serialize(first))!;
    const resumed = startSyncRun(restored, 'first', first.nextRunAt! + 1, 10);
    expect(resumed).toMatchObject({ lastRunAt: 10, nextRunAt: first.nextRunAt });
    expect(startSyncRun({ ...restored, lastRunAt: 15 }, 'first', 20, 10).lastRunAt).toBe(10);
    const next = startSyncRun({ ...resumed, activeRunId: null }, 'second', first.nextRunAt! + 2, 10);
    expect(next.lastRunAt).toBe(first.nextRunAt! + 2);
    expect(next.nextRunAt).toBeGreaterThan(first.nextRunAt!);
  });
  it('anchors and advances deadlines without creating missed schedule history', () => {
    const enabledAt = Date.UTC(2026, 11, 9, 10);
    const intervalMinutes = 60;
    expect(getNextSyncDeadline(enabledAt, intervalMinutes)).toBe(enabledAt + intervalMinutes * 60_000);

    expect(advanceSyncDeadline(enabledAt + 60 * 60_000, enabledAt + 30 * 60_000, intervalMinutes)).toMatchObject({
      nextRunAt: enabledAt + 60 * 60_000,
      pendingRequested: false,
    });

    const advanced = advanceSyncDeadline(enabledAt, enabledAt + 3 * 60 * 60_000 + 1, intervalMinutes);
    expect(advanced).toMatchObject({
      nextRunAt: enabledAt + 4 * 60 * 60_000,
      pendingRequested: true,
    });
  });

  it('coalesces at most one pending request and a sync-now leaves the deadline unchanged', () => {
    const scheduled = {
      ...createDefaultSyncProfile(profileBindings),
      enabled: true,
      nextRunAt: Date.UTC(2026, 11, 9, 12),
    };
    const pending = coalesceSyncRequest(scheduled);
    expect(pending).toEqual({ ...scheduled, pendingRequested: true });
    expect(coalesceSyncRequest(pending)).toEqual(pending);
  });

  it('delays and run states override the mapping display icon', () => {
    expect(resolveSyncMappingHealth(verified, 'delayed')).toBe('disabled');
    expect(resolveSyncMappingHealth(verified, 'running')).toBe('pending');
    for (const flag of ['waiting', 'interrupted', 'firstVerification'] as const) {
      expect(resolveSyncMappingHealth({ ...verified, [flag]: true }), flag).toBe('pending');
    }
  });

  it('marks incomplete, excluded, trash, purge, unavailable and placement failures as attention', () => {
    expect(resolveSyncMappingHealth(verified)).toBe('healthy');
    for (const flag of [
      'incomplete',
      'skipped',
      'trashed',
      'purged',
      'unavailable',
      'unknown',
      'crossGroupPlacement',
    ] as const) {
      expect(resolveSyncMappingHealth({ ...verified, [flag]: true }), flag).toBe('attention');
    }
    for (const flag of ['completeScope', 'requiredComponentsVerified', 'placementResolved'] as const) {
      expect(resolveSyncMappingHealth({ ...verified, [flag]: false }), flag).toBe('attention');
    }
  });

  it('restores active runs as interrupted and preserves checkpoint fields', () => {
    const running = {
      status: 'running' as const,
      activeRunId: 'run-1',
      batchIds: ['batch-a', 'batch-b'],
      pendingCheckpoint: { batchId: 'batch-b', acknowledged: 4 },
      lastResult: null,
    };
    expect(interruptRestoredRun(running)).toEqual({ ...running, status: 'interrupted' });
  });

  it('defensively parses invalid and valid persisted profiles', () => {
    expect(parsePersistedSyncProfile('{bad json')).toBeNull();
    expect(
      parsePersistedSyncProfile({
        version: 2,
        ...profileBindings,
        enabled: true,
        mappings: [],
      })
    ).toBeNull();

    const parsed = parsePersistedSyncProfile({
      version: 1,
      ...profileBindings,
      enabled: false,
      mappings: [
        {
          id: 'mapping-a',
          ...albumBindings,
          state: {
            revision: 3,
            status: 'attention',
            lastError: 'target unavailable',
            lastVerifiedAt: '2026-12-09T20:00:00.000Z',
          },
        },
      ],
    });

    expect(parsed).toMatchObject({
      version: 1,
      ...profileBindings,
      intervalMinutes: 1440,
      wifiOnly: true,
      chargingOnly: false,
      collisionPolicy: 'rename',
      revision: 1,
      pendingRequested: false,
      activeRunId: null,
      lastResult: null,
    });

    expect(parsed?.mappings[0]).toMatchObject({
      id: 'mapping-a',
      ...albumBindings,
      revision: 3,
      status: 'attention',
      lastError: 'target unavailable',
    });
    expect(createDefaultSyncProfile().wifiOnly).toBe(true);
  });

  it('keeps the full library scope even when there are no sync albums', () => {
    const profile = createDefaultSyncProfile(profileBindings);
    expect(canEnableDeviceMediaSync(profile)).toBe(true);
    expect(getDeviceMediaSyncScopes(profile.mappings)).toEqual([{ id: 'library', mapping: null }]);
  });

  it('allows attention mappings to be removed while sync remains enabled', () => {
    expect(canRemoveDeviceMediaSyncMapping(true, 'attention')).toBe(true);
    expect(canRemoveDeviceMediaSyncMapping(true, 'healthy')).toBe(false);
    expect(canRemoveDeviceMediaSyncMapping(false, 'healthy')).toBe(true);
  });

  it('accumulates terminal run summary counts', () => {
    const counts = {
      uploaded: 23,
      deduplicated: 4,
      collisionsKept: 1,
      collisionsSkipped: 3,
      failed: 2,
      attention: 5,
      excluded: 2,
      canceled: 1,
    };
    const accumulated = accumulateSyncRunSummary(createEmptySyncRunSummary(), { ...counts });
    expect(accumulateSyncRunSummary(accumulated, { uploaded: 2, canceled: 1 })).toEqual({
      ...createEmptySyncRunSummary(),
      ...counts,
      uploaded: 25,
      canceled: 2,
    });
  });

  it('round-trips mapping settings without storing their placement history in the profile', () => {
    const mapping = createSyncMapping(albumBindings);
    const profile = { ...createDefaultSyncProfile(profileBindings), mappings: [mapping] };
    expect(parsePersistedSyncProfile(serialize(profile))).toEqual(profile);

    const legacy = { ...profile, mappings: [{ ...mapping, placementSourceIds: ['ios:asset-a:10:100'] }] };
    expect(parsePersistedSyncProfile(legacy)).toEqual(profile);
    const replacement = createSyncMapping(albumBindings);
    expect(replacement.id).not.toBe(mapping.id);
    expect(replacement).toMatchObject(albumBindings);
  });
});

describe('device media sync run results', () => {
  it('records an incomplete scan without advancing its verification time', () => {
    const mapping = {
      ...createSyncMapping(albumBindings),
      lastVerifiedAt: 42,
    };
    const profile = { ...createDefaultSyncProfile(), mappings: [mapping] };
    const result = summarizeDeviceMediaSyncBatch([{ status: 'failed', error: 'read failed' }], false);

    expect(recordDeviceMediaSyncScope(profile, mapping.id, result).mappings).toEqual([
      { ...mapping, status: 'attention', lastError: 'read failed' },
    ]);
  });

  it('keeps transfer, collision and placement outcomes separate', () => {
    const result = summarizeDeviceMediaSyncBatch(
      [
        { status: 'uploaded', result: 'deduplicated', placement: 'placed' },
        { status: 'uploaded', result: 'uploaded', collisionAction: 'rename', placement: 'placed' },
        { status: 'skipped', collisionAction: 'skip' },
      ],
      true
    );

    expect(result).toMatchObject({
      summary: { uploaded: 1, deduplicated: 1, collisionsKept: 1, collisionsSkipped: 1, excluded: 0 },
      health: 'attention',
    });
  });

  it('treats a completed empty scan as healthy but an interrupted scope as attention', () => {
    expect(summarizeDeviceMediaSyncBatch([], true).health).toBe('healthy');
    expect(summarizeDeviceMediaSyncBatch([], false).health).toBe('attention');
    const interrupted = summarizeDeviceMediaSyncBatch([{ status: 'uncertain' }, { status: 'canceled' }], true);
    expect(interrupted).toMatchObject({ health: 'attention', summary: { uncertain: 1, canceled: 1 } });
  });

  it('reports exclusions and unresolved placements as attention', () => {
    const excluded = summarizeDeviceMediaSyncBatch(
      [{ status: 'skipped', result: 'excluded', error: 'deleted on server' }],
      true
    );
    const moved = summarizeDeviceMediaSyncBatch(
      [{ status: 'uploaded', result: 'deduplicated', placement: 'not-in-target-album' }],
      true
    );

    expect(excluded).toMatchObject({ summary: { excluded: 1 }, health: 'attention', error: 'deleted on server' });
    expect(moved.health).toBe('attention');
    expect(moved.summary.missingPlacements).toBe(1);
  });

  it('keeps an interrupted mapping pending until it has been checked again', () => {
    const mapping = createSyncMapping({ ...albumBindings, status: 'healthy' });
    const profile = { ...createDefaultSyncProfile(), mappings: [mapping] };
    expect(recordDeviceMediaSyncScope(profile, mapping.id).mappings[0].status).toBe('pending');
  });
});
