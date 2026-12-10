import { describe, expect, it } from 'vitest';
import {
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
  accumulateSyncRunSummary,
} from '../src/utils/device-media-sync-state';

describe('device media sync state', () => {
  it('anchors and advances deadlines without creating missed schedule history', () => {
    const enabledAt = Date.UTC(2026, 11, 9, 10);
    const intervalMinutes = 60;
    expect(getNextSyncDeadline(enabledAt, intervalMinutes)).toBe(enabledAt + intervalMinutes * 60_000);

    const anchor = enabledAt;
    expect(advanceSyncDeadline(enabledAt + 60 * 60_000, enabledAt + 30 * 60_000, intervalMinutes)).toMatchObject({
      nextRunAt: enabledAt + 60 * 60_000,
      pendingRequested: false,
    });

    const advanced = advanceSyncDeadline(anchor, enabledAt + 3 * 60 * 60_000 + 1, intervalMinutes);
    expect(advanced).toMatchObject({
      nextRunAt: enabledAt + 4 * 60 * 60_000,
      pendingRequested: true,
    });
  });

  it('coalesces at most one pending request and a sync-now leaves the deadline unchanged', () => {
    const profile = createDefaultSyncProfile({ serverId: 'server-a', accountId: 'account-a' });
    const deadline = Date.UTC(2026, 11, 9, 12);
    const scheduled = {
      ...profile,
      enabled: true,
      nextRunAt: deadline,
      pendingRequested: false,
    };

    const once = coalesceSyncRequest(scheduled);
    const twice = coalesceSyncRequest(once);
    expect(once.pendingRequested).toBe(true);
    expect(twice.pendingRequested).toBe(true);
    expect(once.nextRunAt).toBe(deadline);
    expect(twice.nextRunAt).toBe(deadline);
  });

  it('does not infer healthy backup status from an empty or incomplete queue', () => {
    expect(
      resolveSyncMappingHealth({
        completeScope: false,
        requiredComponentsVerified: false,
        placementResolved: false,
      })
    ).toBe('attention');

    expect(
      resolveSyncMappingHealth({
        completeScope: true,
        requiredComponentsVerified: true,
        placementResolved: true,
      })
    ).toBe('healthy');
  });

  it('delays and run states override the mapping display icon', () => {
    const completeVerification = {
      completeScope: true,
      requiredComponentsVerified: true,
      placementResolved: true,
    };

    expect(resolveSyncMappingHealth(completeVerification, 'delayed')).toBe('disabled');
    expect(resolveSyncMappingHealth(completeVerification, 'running')).toBe('pending');
    expect(
      resolveSyncMappingHealth({
        ...completeVerification,
        waiting: true,
      })
    ).toBe('pending');
    expect(
      resolveSyncMappingHealth({
        ...completeVerification,
        interrupted: true,
      })
    ).toBe('pending');
    expect(
      resolveSyncMappingHealth({
        ...completeVerification,
        firstVerification: true,
      })
    ).toBe('pending');
  });

  it('marks incomplete, excluded, trash, purge, unavailable and placement failures as attention', () => {
    const base = {
      completeScope: true,
      requiredComponentsVerified: true,
      placementResolved: true,
    };
    for (const verification of [
      { ...base, incomplete: true },
      { ...base, skipped: true },
      { ...base, trashed: true },
      { ...base, purged: true },
      { ...base, unavailable: true },
      { ...base, unknown: true },
      { ...base, crossGroupPlacement: true },
      { ...base, placementResolved: false },
    ]) {
      expect(resolveSyncMappingHealth(verification)).toBe('attention');
    }
  });

  it('restores active runs as interrupted and preserves checkpoint fields', () => {
    const restored = interruptRestoredRun({
      status: 'running',
      activeRunId: 'run-1',
      batchIds: ['batch-a', 'batch-b'],
      pendingCheckpoint: { batchId: 'batch-b', acknowledged: 4 },
      lastResult: null,
    });
    expect(restored).toMatchObject({
      status: 'interrupted',
      activeRunId: 'run-1',
      batchIds: ['batch-a', 'batch-b'],
      pendingCheckpoint: { batchId: 'batch-b', acknowledged: 4 },
    });
  });

  it('defensively parses invalid and valid persisted profiles', () => {
    expect(parsePersistedSyncProfile('{bad json')).toBeNull();
    expect(
      parsePersistedSyncProfile({
        version: 2,
        serverId: 'server-a',
        accountId: 'account-a',
        enabled: true,
        mappings: [],
      })
    ).toBeNull();

    const parsed = parsePersistedSyncProfile({
      version: 1,
      serverId: 'server-a',
      accountId: 'account-a',
      personalGroupId: 'group-a',
      enabled: false,
      mappings: [
        {
          id: 'mapping-a',
          sourceAlbumId: 'camera-stable',
          sourceAlbumTitle: 'Camera',
          targetAlbumId: 'gallery-a',
          targetAlbumName: 'Phone camera',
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
      serverId: 'server-a',
      accountId: 'account-a',
      personalGroupId: 'group-a',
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
      sourceAlbumId: 'camera-stable',
      sourceAlbumTitle: 'Camera',
      targetAlbumId: 'gallery-a',
      targetAlbumName: 'Phone camera',
      revision: 3,
      status: 'attention',
      lastError: 'target unavailable',
    });
  });

  it('defaults Wi-Fi-only to on for a new or legacy unconfigured profile', () => {
    expect(createDefaultSyncProfile().wifiOnly).toBe(true);
    expect(
      parsePersistedSyncProfile({
        version: 1,
        serverId: '',
        accountId: '',
        enabled: false,
        mappings: [],
      })?.wifiOnly
    ).toBe(true);
  });

  it('keeps the full library scope even when there are no sync albums', () => {
    const profile = createDefaultSyncProfile({
      serverId: 'server-a',
      accountId: 'account-a',
      personalGroupId: 'group-a',
    });
    expect(canEnableDeviceMediaSync(profile)).toBe(true);
    expect(getDeviceMediaSyncScopes(profile.mappings)).toEqual([{ id: 'library', mapping: null }]);
  });

  it('allows attention mappings to be removed while sync remains enabled', () => {
    expect(canRemoveDeviceMediaSyncMapping(true, 'attention')).toBe(true);
    expect(canRemoveDeviceMediaSyncMapping(true, 'healthy')).toBe(false);
    expect(canRemoveDeviceMediaSyncMapping(false, 'healthy')).toBe(true);
  });

  it('serializes and reparses a valid profile', () => {
    const profile = createDefaultSyncProfile({
      serverId: 'server-a',
      accountId: 'account-a',
      personalGroupId: 'group-a',
    });
    const reparsed = parsePersistedSyncProfile(serialize(profile));
    expect(reparsed).toEqual(profile);
  });

  it('accumulates terminal run summary counts', () => {
    const accumulated = accumulateSyncRunSummary(createEmptySyncRunSummary(), {
      uploaded: 23,
      deduplicated: 4,
      collisionsKept: 1,
      collisionsSkipped: 3,
      failed: 2,
      attention: 5,
      excluded: 2,
      canceled: 1,
    });
    expect(accumulated).toEqual({
      uploaded: 23,
      deduplicated: 4,
      collisionsKept: 1,
      collisionsSkipped: 3,
      failed: 2,
      attention: 5,
      excluded: 2,
      canceled: 1,
    });

    expect(
      accumulateSyncRunSummary(accumulated, {
        uploaded: 2,
        canceled: 1,
      })
    ).toMatchObject({
      uploaded: 25,
      canceled: 2,
    });
  });

  it('creates a new mapping identity even with identical stable bindings', () => {
    const bindings = {
      sourceAlbumId: 'camera-stable',
      sourceAlbumTitle: 'Camera',
      targetAlbumId: 'gallery-a',
      targetAlbumName: 'Phone camera',
    };
    const first = createSyncMapping(bindings);
    const second = createSyncMapping(bindings);
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject(bindings);
    expect(second).toMatchObject(bindings);
    expect(first.placementSourceIds).toEqual([]);
    expect(second.placementSourceIds).toEqual([]);
  });

  it('persists acknowledged placements for only the same mapping identity', () => {
    const profile = createDefaultSyncProfile({
      serverId: 'server-a',
      accountId: 'account-a',
    });
    const mapping = createSyncMapping({
      sourceAlbumId: 'camera-stable',
      sourceAlbumTitle: 'Camera',
      targetAlbumId: 'gallery-a',
      targetAlbumName: 'Phone camera',
    });
    mapping.placementSourceIds.push('ios:asset-a:10:100');

    const restored = parsePersistedSyncProfile(
      serialize({
        ...profile,
        mappings: [mapping],
      })
    );
    expect(restored?.mappings[0].placementSourceIds).toEqual(['ios:asset-a:10:100']);
    expect(restored?.mappings[0].id).toBe(mapping.id);
  });
});
