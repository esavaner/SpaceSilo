import { QueryClient } from '@tanstack/react-query';
import { invalidateTrash } from '@/utils/list-state';
import { describe, expect, it, vi } from 'vitest';
import { trashKey, trashRequests, type TrashEntry } from '@/utils/trash';

const photo: TrashEntry = {
  serverId: 'home',
  shelfId: 'family',
  kind: 'photo',
  id: 'one',
  name: 'one.jpg',
  isDirectory: false,
  deletedAt: new Date(),
};

describe('Trash actions', () => {
  it('purges repeated IDs by server and type and refreshes each affected section once', async () => {
    const single = { serverId: 'home', action: 'purge', shelfIds: ['family'], ids: ['one'] };
    const selection: TrashEntry[] = [
      photo,
      { ...photo, kind: 'album' },
      { ...photo, kind: 'file', serverId: 'work' },
      { ...photo, kind: 'note' },
      { ...photo, serverId: 'work' },
      { ...photo, shelfId: 'private', id: 'two' },
    ];
    expect(new Set(selection.map(trashKey)).size).toBe(selection.length);
    const requests = trashRequests('purge', selection);
    expect(requests).toEqual([
      { serverId: 'home', kind: 'photo', action: 'purge', shelfIds: ['family', 'private'], ids: ['one', 'two'] },
      { ...single, kind: 'album' },
      { ...single, serverId: 'work', kind: 'file' },
      { ...single, kind: 'note' },
      { ...single, serverId: 'work', kind: 'photo' },
    ]);
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await invalidateTrash(client, ...requests);
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys.filter((key) => key?.[0] === 'trash')).toEqual([
      ['trash', 'home', 'photos'],
      ['trash', 'work', 'files'],
      ['trash', 'home', 'notes'],
      ['trash', 'work', 'photos'],
    ]);
    expect(keys).toContainEqual(['gallery', 'home']);
    expect(keys).toContainEqual(['viewer-file-siblings', 'work']);
  });

  it('uses explicit all-page requests for each included shelf and kind, never for an empty selection', () => {
    expect(trashRequests('restore', [])).toEqual([]);
    const scope = { serverId: 'home', shelfId: 'family' };
    const requests = trashRequests('restore', [
      { ...scope, kind: 'photo', count: 1000 },
      { ...scope, kind: 'album', count: 1 },
    ]);
    const all = { serverId: 'home', action: 'restore', shelfIds: ['family'], ids: 'all' };
    expect(requests).toEqual([
      { ...all, kind: 'photo' },
      { ...all, kind: 'album' },
    ]);
  });
});
