import { runAsync, target } from './device-media-ledger.mjs';
import { onTestFinished, vi } from 'vitest';
import * as library from '@/lib/device-media-library';
import { runDeviceMediaSync } from '@/lib/device-media-sync-runner';
import { createDefaultSyncProfile, createSyncMapping } from '@/utils/device-media-sync-state';

export const fullPermission = { granted: true, accessPrivileges: 'all' };

export const response = (assets, status = 'on-server') => ({
  results: assets.map(({ assetId, sourceId, components }) => ({
    assetId,
    sourceId,
    status,
    mediaId: status === 'on-server' ? 'media' : undefined,
    requiredComponents: components.length,
    verifiedComponents: status === 'on-server' ? components.length : 0,
  })),
});

export const uploadSession = (bytesReceived, id = 'session') => ({
  outcome: 'upload',
  session: { id, components: [{ id: 'main', position: 0, bytesReceived }] },
});

export function scopedRunner(items, mappings = []) {
  const page = vi.spyOn(library, 'listDeviceMediaPage').mockResolvedValue({
    items,
    permission: fullPermission,
    hasMore: false,
  });
  const albums = vi
    .spyOn(library, 'listDeviceMediaAlbums')
    .mockResolvedValue({ permission: { granted: true }, albums: [{ id: 'camera' }, { id: 'other' }] });
  onTestFinished(() => {
    page.mockRestore();
    albums.mockRestore();
  });
  const checkDeviceMedia = vi.fn(async ({ assets }) => response(assets));
  const album = { syncMembership: async (_, { photoIds }) => ({ available: true, photoIds }) };
  const profile = createDefaultSyncProfile({ ...target, personalShelfId: 'shelf' });
  const run = (options = {}) =>
    runDeviceMediaSync({
      client: { gallery: { checkDeviceMedia }, album },
      installationId: 'installation',
      profile: { ...profile, mappings },
      runId: 'run',
      shouldContinue: () => true,
      canContinue: async () => true,
      uploadBatch: vi.fn(),
      ...options,
    });
  return { run, checkDeviceMedia, page };
}

export function discoveryHistory(read) {
  const history = vi.spyOn(library, 'deviceMediaHistory').mockReturnValue(read);
  onTestFinished(() => history.mockRestore());
  return history;
}

export function libraryPage(items, { cursor = '0', limit }) {
  const start = Number(cursor);
  const end = start + limit;
  const hasMore = end < items.length;
  return {
    items: items.slice(start, end),
    permission: fullPermission,
    hasMore,
    nextCursor: hasMore ? String(end) : null,
  };
}

export function albumMapping(targetAlbumId = 'target', sourceAlbumId = 'camera') {
  return createSyncMapping({ sourceAlbumId, sourceAlbumTitle: 'Camera', targetAlbumId, targetAlbumName: 'Target' });
}

export const placementWrites = () => runAsync.mock.calls.filter(([sql]) => sql.includes('SET placementMappingIds'));
