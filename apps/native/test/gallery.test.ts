import { describe, expect, it } from 'vitest';
import { matchDeviceMediaToServerGallery, mergeGalleryFeedSources } from '../src/utils/gallery-feed-merge';
import { getGalleryUploadEntry } from '../src/utils/gallery-upload';
import { getGalleryRowWindow, getVisibleDeviceIds } from '../src/utils/gallery-window';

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
      { 'local-1': 'on-server', 'local-2': 'stale' },
      { 'local-1': 'media-1', 'local-2': 'media-1' }
    );

    expect([...match.duplicateDeviceIds]).toEqual(['local-1']);
    expect(match.deviceByServerKey.get('server:media-1')).toBe('local-1');
  });
});

describe('native gallery row window', () => {
  const items = Array.from({ length: 100 }, (_, index) => ({ type: 'device-photo', id: String(index) }));
  it.each([3, 4])('checks exactly seven visible rows at %i columns without rendering overscan', (columns) => {
    const groups = [{ key: 'day', items }];
    const layouts = { day: { width: 100 * columns, y: 30, gridY: 20 } };
    const visible = (offsetY: number) =>
      getVisibleDeviceIds(groups, layouts, columns, 50, { offsetY, viewportHeight: 700 });
    expect(visible(200)).toEqual(items.slice(columns, columns * 8).map((item) => item.id));
    expect(visible(201)).toEqual(items.slice(columns, columns * 9).map((item) => item.id));
    expect(visible(199)).toEqual(items.slice(0, columns * 8).map((item) => item.id));
  });

  it('uses measured date group origins, partial rows and merged local IDs across layout changes', () => {
    const groups = [
      { key: 'one', items: items.slice(0, 4) },
      {
        key: 'two',
        items: [
          { type: 'photo', id: 'server' },
          { type: 'photo', id: 'matched', deviceId: 'local' },
          ...items.slice(4),
        ],
      },
    ];
    const layouts = { one: { width: 300, y: 0, gridY: 20 }, two: { width: 300, y: 230, gridY: 30 } };
    const viewport = { offsetY: 229, viewportHeight: 70 };
    expect(getVisibleDeviceIds(groups, layouts, 3, 10, viewport)).toEqual(['3', 'local', '4']);
    expect(getVisibleDeviceIds(groups, layouts, 4, 10, viewport)).toEqual(['local', '4', '5']);
    expect(getVisibleDeviceIds(groups, layouts, 4, null, viewport)).toEqual([]);
    expect(getVisibleDeviceIds(groups, {}, 3, 10, viewport)).toEqual([]);
    expect(getVisibleDeviceIds(groups, layouts, 3, 10, { ...viewport, offsetY: 230, viewportHeight: 40 })).toEqual([]);
  });
  it('keeps mounted tiles bounded as more photos are loaded', () => {
    for (const count of [100, 1000, 10000]) {
      expect(getGalleryRowWindow(count, 2, 100, 300, 2300, 1000), `${count} photos`).toEqual({
        start: 16,
        end: 34,
        height: Math.ceil(count / 2) * 100,
      });
    }
  });

  it('does not mount distant groups above or below the viewport', () => {
    expect(getGalleryRowWindow(100, 2, 100, 5000, 0, 1000)).toEqual({ start: 0, end: 0, height: 5000 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 7000, 1000)).toEqual({ start: 50, end: 50, height: 5000 });
  });

  it('preserves partial final rows and recalculates after rotation', () => {
    expect(getGalleryRowWindow(21, 2, 100, 0, 900, 1000)).toEqual({ start: 5, end: 11, height: 1100 });
    expect(getGalleryRowWindow(21, 3, 80, 0, 400, 1000)).toEqual({ start: 1, end: 7, height: 560 });
  });

  it('waits for layout before mounting images', () => {
    expect(getGalleryRowWindow(100, 2, 0, 0, 0, 1000)).toEqual({ start: 0, end: 0, height: 0 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 0, 0)).toEqual({ start: 0, end: 0, height: 5000 });
  });
});

it('uses the Gallery upload shortcut only for selected phone photos', () => {
  for (const [platform, count] of [
    ['android', 2],
    ['ios', 1],
  ] as const) {
    expect(getGalleryUploadEntry(platform, count), platform).toBe('device-selection');
    expect(getGalleryUploadEntry(platform, 0), platform).toBe('picker');
  }
  expect(getGalleryUploadEntry('web', 2)).toBe('picker');
});
