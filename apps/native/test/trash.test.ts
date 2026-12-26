import { QueryClient } from '@tanstack/react-query';
import { invalidateTrash } from '../src/utils/list-state';
import { describe, expect, it, vi } from 'vitest';
import { trashKey, trashRequests, type TrashEntry } from '../src/utils/trash';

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
  it('refreshes only the affected server and section, once for photos and albums together', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await invalidateTrash(client, photo, { serverId: 'home', kind: 'album' }, { serverId: 'work', kind: 'file' });
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys.filter((key) => key?.[0] === 'trash')).toEqual([
      ['trash', 'home', 'photos'],
      ['trash', 'work', 'files'],
    ]);
    expect(keys).toContainEqual(['gallery', 'home']);
    expect(keys).toContainEqual(['viewer-file-siblings', 'work']);
  });

  it('keeps mixed selections scoped by server and type, even with repeated IDs', () => {
    const single = { serverId: 'home', action: 'purge', shelfIds: ['family'], ids: ['one'] };
    const selection: TrashEntry[] = [
      photo,
      { ...photo, kind: 'album' },
      { ...photo, kind: 'file' },
      { ...photo, kind: 'note' },
      { ...photo, serverId: 'work' },
      { ...photo, shelfId: 'private', id: 'two' },
    ];
    expect(new Set(selection.map(trashKey)).size).toBe(selection.length);
    expect(trashRequests('purge', selection)).toEqual([
      { serverId: 'home', kind: 'photo', action: 'purge', shelfIds: ['family', 'private'], ids: ['one', 'two'] },
      ...['album', 'file', 'note'].map((kind) => ({ ...single, kind })),
      { ...single, serverId: 'work', kind: 'photo' },
    ]);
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
