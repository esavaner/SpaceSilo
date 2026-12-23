import { describe, expect, it } from 'vitest';
import { mediaViewerSourceKey } from '../src/components/media/MediaViewer.types';
import { trashKey, trashRefreshKeys, trashRequests, trashViewer, type TrashEntry } from '../src/utils/trash';

const photo: TrashEntry = {
  serverId: 'home',
  groupId: 'family',
  kind: 'photo',
  id: 'one',
  name: 'one.jpg',
  isDirectory: false,
  deletedAt: new Date(),
};

describe('Trash viewer', () => {
  it('navigates only photos and opens the right server when IDs coincide', () => {
    const tile = {
      type: 'photo' as const,
      id: photo.id,
      name: photo.name,
      groupId: photo.groupId,
      groupName: 'Family',
      createdAt: new Date(),
      baseUrl: 'https://work.test',
      label: 'Work',
      imagePath: '/file',
      previewPath: '/preview',
      serverId: 'work',
    };
    const work = { ...photo, serverId: 'work', tile };
    const album: TrashEntry = { ...photo, kind: 'album' };
    const entries = [album, photo, work];
    expect(trashViewer(entries, work)).toEqual({
      items: [
        { kind: 'media', serverId: 'home', mediaId: 'one' },
        { kind: 'media', serverId: 'work', mediaId: 'one', gallery: tile },
      ],
      index: 1,
    });
    expect(trashViewer(entries, album)).toBeNull();
  });

  it('skips folders and keeps different trashed copies and the live file distinct', () => {
    const file: TrashEntry = { ...photo, kind: 'file', name: 'folder/report.pdf' };
    const folder = { ...file, isDirectory: true, id: 'folder' };
    const second = { ...file, id: 'two' };
    const viewer = trashViewer([file, folder, second], second)!;
    expect(viewer.index).toBe(1);
    expect(viewer.items).toHaveLength(2);
    const live = { kind: 'file' as const, serverId: 'home', groupId: 'family', fileUri: file.name };
    expect(viewer.items[1]).toEqual({ ...live, trashId: second.id });
    expect(new Set([...viewer.items, live].map(mediaViewerSourceKey)).size).toBe(3);
    expect(trashViewer([folder], folder)).toBeNull();
  });
});

describe('Trash actions', () => {
  it('only refreshes affected sections and servers, once for photos and albums together', () => {
    const keys = trashRefreshKeys(
      trashRequests('restore', [
        photo,
        { ...photo, kind: 'album' },
        { ...photo, serverId: 'work', kind: 'note' },
        { ...photo, serverId: 'work', kind: 'file' },
      ])
    );
    expect(keys.filter(([key]) => key === 'trash')).toEqual([
      ['trash', 'home', 'photos'],
      ['trash', 'work', 'notes'],
      ['trash', 'work', 'files'],
    ]);
    expect(keys.filter(([key]) => key === 'gallery')).toEqual([['gallery', 'home']]);
    expect(keys.filter(([key]) => key === 'files')).toEqual([['files', 'work']]);
    expect(keys.filter(([key]) => key === 'notes')).toEqual([['notes', 'work']]);
  });

  it('keeps mixed selections scoped by server and type, even with repeated IDs', () => {
    const selection: TrashEntry[] = [
      photo,
      { ...photo, kind: 'album' },
      { ...photo, kind: 'file' },
      { ...photo, kind: 'note' },
      { ...photo, serverId: 'work' },
      { ...photo, groupId: 'private', id: 'two' },
    ];
    expect(new Set(selection.map(trashKey)).size).toBe(selection.length);
    expect(trashRequests('purge', selection)).toEqual([
      { serverId: 'home', kind: 'photo', action: 'purge', groupIds: ['family', 'private'], ids: ['one', 'two'] },
      ...['album', 'file', 'note'].map((kind) => ({
        serverId: 'home',
        kind,
        action: 'purge',
        groupIds: ['family'],
        ids: ['one'],
      })),
      { serverId: 'work', kind: 'photo', action: 'purge', groupIds: ['family'], ids: ['one'] },
    ]);
  });

  it('uses explicit all-page requests for each included group and kind, never for an empty selection', () => {
    expect(trashRequests('restore', [])).toEqual([]);
    const scope = { serverId: 'home', groupId: 'family' };
    expect(
      trashRequests('restore', [
        { ...scope, kind: 'photo', count: 1000 },
        { ...scope, kind: 'album', count: 1 },
      ])
    ).toEqual(
      ['photo', 'album'].map((kind) => ({
        serverId: 'home',
        kind,
        action: 'restore',
        groupIds: ['family'],
        ids: 'all',
      }))
    );
  });
});
