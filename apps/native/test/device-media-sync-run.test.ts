import { describe, expect, it } from 'vitest';
import {
  recordDeviceMediaSyncScope,
  summarizeDeviceMediaSyncBatch,
  verifyDeviceMediaSyncPlacement,
} from '../src/utils/device-media-sync-run';
import { createDefaultSyncProfile, createSyncMapping } from '../src/utils/device-media-sync-state';

describe('device media sync run results', () => {
  it('records placements from an incomplete scan without advancing its verification time', () => {
    const mapping = {
      ...createSyncMapping({
        sourceAlbumId: 'camera',
        sourceAlbumTitle: 'Camera',
        targetAlbumId: 'backup',
        targetAlbumName: 'Backup',
      }),
      lastVerifiedAt: 42,
      placementSourceIds: ['previous'],
    };
    const profile = { ...createDefaultSyncProfile(), mappings: [mapping] };
    const result = summarizeDeviceMediaSyncBatch([{ status: 'failed', error: 'read failed' }], false);

    expect(recordDeviceMediaSyncScope(profile, mapping.id, result, ['previous', 'new']).mappings).toEqual([
      { ...mapping, status: 'attention', lastError: 'read failed', placementSourceIds: ['previous', 'new'] },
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

    expect(result.summary).toMatchObject({
      uploaded: 1,
      deduplicated: 1,
      collisionsKept: 1,
      collisionsSkipped: 1,
      excluded: 0,
    });
    expect(result.health).toBe('attention');
  });

  it('treats a completed empty scan as healthy but an interrupted scope as attention', () => {
    expect(summarizeDeviceMediaSyncBatch([], true).health).toBe('healthy');
    expect(summarizeDeviceMediaSyncBatch([], false).health).toBe('attention');
  });

  it('reports Trash, purge, unavailable and cross-group outcomes honestly', () => {
    const excluded = summarizeDeviceMediaSyncBatch(
      [{ status: 'skipped', result: 'excluded', error: 'deleted on server' }],
      true
    );
    const moved = summarizeDeviceMediaSyncBatch(
      [{ status: 'uploaded', result: 'deduplicated', placement: 'not-in-target-album' }],
      true
    );

    expect(excluded.summary.excluded).toBe(1);
    expect(excluded.health).toBe('attention');
    expect(excluded.error).toBe('deleted on server');
    expect(moved.health).toBe('attention');
  });

  it('does not relink acknowledged media after a server album unlink', () => {
    expect(
      verifyDeviceMediaSyncPlacement(
        {
          status: 'uploaded',
          result: 'deduplicated',
          placement: 'not-requested',
          mediaId: 'media-a',
        },
        ['media-b'],
        true
      )
    ).toMatchObject({ placement: 'not-in-target-album' });

    expect(
      verifyDeviceMediaSyncPlacement(
        {
          status: 'uploaded',
          result: 'deduplicated',
          placement: 'not-requested',
          mediaId: 'media-a',
        },
        ['media-a'],
        true
      )
    ).toMatchObject({ placement: 'not-requested' });
  });
});
