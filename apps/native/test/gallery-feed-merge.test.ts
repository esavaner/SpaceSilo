import { describe, expect, it } from 'vitest';
import { matchDeviceMediaToServerGallery, mergeGalleryFeedSources } from '../src/utils/gallery-feed-merge';

const item = (id: string, date: number, serverId = 'server') => ({
  id,
  serverId,
  capturedAt: new Date(date),
  createdAt: new Date(date),
});

describe('mixed gallery feed merge', () => {
  it('advances the source with the newer oldest loaded item before revealing older media', () => {
    const result = mergeGalleryFeedSources([
      {
        id: 'server',
        hasMore: true,
        pending: false,
        items: [item('server-new', 500), item('server-old', 100)],
      },
      {
        id: 'device',
        hasMore: true,
        pending: false,
        items: [item('device-new', 400, 'device'), item('device-old', 300, 'device')],
      },
    ]);

    expect(result.nextSourceId).toBe('device');
    expect(result.items.map((entry) => entry.id)).toEqual(['server-new', 'device-new', 'device-old']);
  });

  it('waits for both initial pages before inserting a source into an existing grid', () => {
    expect(
      mergeGalleryFeedSources([
        { id: 'server', hasMore: true, pending: false, items: [item('server', 500)] },
        { id: 'device', hasMore: false, pending: true, items: [] },
      ]).items
    ).toEqual([]);
  });

  it('advances an empty page that still has a next cursor', () => {
    const result = mergeGalleryFeedSources([
      { id: 'server', hasMore: false, pending: false, items: [item('server', 500)] },
      { id: 'device', hasMore: true, pending: false, items: [] },
    ]);
    expect(result.items).toEqual([]);
    expect(result.nextSourceId).toBe('device');
  });

  it('keeps mixed feed keys unique across repeated pages', () => {
    const duplicate = item('same', 500);
    const result = mergeGalleryFeedSources([
      { id: 'first', hasMore: false, pending: false, items: [duplicate] },
      { id: 'second', hasMore: false, pending: false, items: [duplicate] },
    ]);
    expect(result.items.map((entry) => `${entry.serverId}:${entry.id}`)).toEqual(['server:same']);
  });

  it('matches verified local media to one visible server tile', () => {
    const match = matchDeviceMediaToServerGallery(
      [item('media-1', 100)],
      [{ id: 'local-1' }, { id: 'local-2' }],
      'server',
      { 'local-1': 'checking', 'local-2': 'unchecked' },
      { 'local-1': 'media-1', 'local-2': undefined }
    );

    expect([...match.duplicateDeviceIds]).toEqual(['local-1']);
    expect(match.deviceByServerKey.get('server:media-1')).toBe('local-1');
  });
});
