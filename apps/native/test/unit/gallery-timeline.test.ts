import { describe, expect, it } from 'vitest';
import { galleryDateFormatter } from '@/utils/dates';
import {
  createGalleryTimeline,
  galleryChecks,
  galleryDemand,
  viewerWindow,
  type ServerPosition,
} from '@/utils/gallery-timeline';
import {
  galleryDatePosition,
  galleryDragOffset,
  galleryPositionAt,
  getAnchoredGalleryOffset,
  getGalleryTilePosition,
  layoutGalleryGroups,
} from '@/utils/gallery-window';

const server = (id: string, time: number, serverId = 'home'): ServerPosition => ({
  id,
  time,
  type: 'photo',
  serverId,
  shelfId: 'personal',
});
const device = (id: string, time: number) => ({ id, assetId: 'asset-' + id, time });
const newer = +new Date(2026, 1, 7, 18);
const older = +new Date(2010, 7, 1, 10);
const day = galleryDateFormatter('day', 'en');

describe('full Gallery timeline', () => {
  it('reuses day headings when checks resolve without changing the previous timeline', () => {
    let headings = 0;
    const build = createGalleryTimeline([server('copy', newer)], [device('one', older)], 'home', (date) => {
      headings++;
      return day!(date);
    });
    const hidden = build(new Map(), new Set(['copy']));
    const released = build(new Map());
    const paired = build(new Map([['one', 'copy']]));
    expect(headings).toBe(2);
    expect(hidden.pending).toEqual([{ position: 0, id: 'copy' }]);
    expect(hidden.groups).toHaveLength(1);
    expect(released.groups).toHaveLength(2);
    expect(released.index.get('device:one')).toBe(1);
    expect(released.entries[1]).not.toHaveProperty('pairedId', 'copy');
    expect(paired.pending).toEqual([]);
    expect(paired.index.get('home:copy')).toBe(0);
    expect(paired.entries[0]).toHaveProperty('pairedId', 'copy');
  });

  it('places a verified pair on the phone day and only removes that copy in the visible target', () => {
    const remote = [server('copy', newer), server('copy', newer, 'away'), server('other', newer)];
    const roll = [device('one', older), device('two', older)];
    const pairs = new Map([
      ['one', 'copy'],
      ['two', 'copy'],
    ]);
    const build = createGalleryTimeline(remote, roll, 'home', day);
    const timeline = build(pairs);
    expect(timeline.groups.map(({ items }) => items.length)).toEqual([2, 2]);
    expect(timeline.index.get('home:copy')).toBe(2);
    expect(timeline.index.get('device:one')).toBe(2);
    expect(timeline.index.get('device:two')).toBe(3);
    expect(timeline.index.get('away:copy')).toBe(1);
    expect(galleryDemand(timeline, 2).servers.get('home')?.flat()).toEqual([
      { id: 'other', type: 'photo' },
      { id: 'copy', type: 'photo' },
    ]);
    const filtered = createGalleryTimeline(remote.slice(1), roll, 'home', day)(pairs);
    expect(filtered.index.has('home:copy')).toBe(false);
    expect(galleryDemand(filtered, 2).device).toEqual(['asset-one', 'asset-two']);
    expect(build(new Map()).entries).toHaveLength(5);
  });

  it('maps every pixel in both directions across uneven dates, headings and partial rows', () => {
    const remote = Array.from({ length: 10 }, (_, i) => server(String(i), i < 7 ? newer : older));
    const { groups } = createGalleryTimeline(remote, [], '', day)(new Map());
    const { layouts, height } = layoutGalleryGroups(groups, 300, 3, 24, 16);
    expect(height).toBe(3 * 100 + 100 + 2 * 24 + 16);
    const layout = { groups, layouts, origin: 20, columns: 3 };
    expect(galleryPositionAt(layout, 19)).toMatchObject({ index: 0, sticky: false });
    expect(galleryPositionAt(layout, 250)).toMatchObject({ index: 0, tile: 6, sticky: true });
    expect(galleryPositionAt(layout, 350)).toMatchObject({ index: 0, push: -14 });
    expect(galleryPositionAt(layout, 361)).toMatchObject({ index: 1, tile: 0 });
    expect(galleryDatePosition(layout, 0, height + 20, 300)).toMatchObject({ index: 0, tile: 0 });
    expect(galleryDatePosition(layout, height + 20 - 300, height + 20, 300)).toMatchObject({ index: 1, tile: 2 });
    const offsets = [0, 1, 2, 101, 2, -10, -500, 300].map((dy) => galleryDragOffset(45.25, dy, 200, 300));
    expect(offsets).toEqual([45.25, 46.75, 48.25, 196.75, 48.25, 30.25, 0, 300]);
  });

  it('loads neighbors of a deep jump without walking the intervening pages or bridging a viewer gap', () => {
    const remote = Array.from({ length: 20000 }, (_, i) => server('p' + i, newer - i));
    const timeline = createGalleryTimeline(remote, [], '')(new Map());
    const demand = galleryDemand(timeline, 17048).servers.get('home')!.flat();
    expect(demand).toHaveLength(180);
    expect(demand[0].id).toBe('p16980');
    expect(demand.at(-1)?.id).toBe('p17159');
    const loaded = [...remote.slice(0, 60), ...remote.slice(16980, 17160)];
    expect(viewerWindow(timeline, loaded, 'home:p17048')).toEqual(remote.slice(16980, 17160));
    expect(galleryDemand(timeline, 0).servers.get('home')![0][0].id).toBe('p0');
    expect(galleryDemand(timeline, 19999).servers.get('home')!.flat().at(-1)?.id).toBe('p19999');
  });

  it('anchors an unloaded phone row as a delayed server joins with a displaced match', () => {
    const roll = Array.from({ length: 600 }, (_, i) => device(String(i), older - i));
    const layout = (remote: ServerPosition[]) => {
      const { groups } = createGalleryTimeline(remote, roll, 'home', day)(new Map([['300', 'copy']]));
      return { groups, origin: 0, columns: 3, ...layoutGalleryGroups(groups, 300, 3, 24, 16) };
    };
    const before = layout([]);
    const after = layout([server('copy', newer), server('new', newer)]);
    expect(getAnchoredGalleryOffset(before, after, 10043.25)).toBe(10183.25);
    expect(before.height + 140).toBe(after.height);
  });

  it('keeps a server anchor when its photo moves to the phone position', () => {
    const photo = server('copy', newer);
    const roll = [device('one', older)];
    const timeline = createGalleryTimeline(
      [photo, server('other', newer)],
      roll,
      'home',
      day
    )(new Map([['one', 'copy']]));
    const { groups } = timeline;
    const layout = {
      timeline,
      groups,
      origin: 0,
      columns: 3,
      ...layoutGalleryGroups(groups, 300, 3, 24, 16),
    };
    expect(getGalleryTilePosition(layout, photo)).toEqual({ top: 164, height: 100 });
    expect(getGalleryTilePosition(layout, server('missing', newer))).toBeUndefined();
  });

  it('seeks to a deep viewport and checks every hidden candidate at its first position', () => {
    const timeline = createGalleryTimeline([], [], 'home')(new Map());
    let reads = 0;
    timeline.pending = Array.from({ length: 20000 }, (_, i) => ({
      id: String(i),
      get position() {
        reads++;
        return Math.floor(i / 2);
      },
    }));
    const candidates = new Map(['17999', '18000', '18001', '18002'].map((id) => [id, [device(id, older)]]));
    expect([...galleryChecks(candidates, timeline, 9000).keys()]).toEqual(['18000', '18001']);
    expect(reads).toBeLessThan(40);
  });
});
