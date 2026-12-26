import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { useShelfActions } from '../src/hooks/useShelfActions';
import { useUserSearch } from '../src/hooks/useUserSearch';
import { advance } from './react-root.mjs';
import { createQueryRoot } from './query-root.mjs';

const servers = vi.hoisted(() =>
  ['home', 'work'].map((id) => ({
    id,
    client: { shelves: { create: vi.fn() }, users: { search: vi.fn(async () => []) } },
  }))
);
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers, allServers: servers }) }));
vi.mock('react-i18next');
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal: vi.fn() }) }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

it('searches and creates on the selected server without sending server IDs or falling back to another account', async () => {
  const { render } = createQueryRoot({ fakeTimers: true });
  let actions;
  let search;
  function Probe({ serverId }) {
    actions = useShelfActions();
    search = useUserSearch(serverId);
    return null;
  }
  const find = servers[1].client.users.search;
  find.mockResolvedValueOnce([{ id: 'sam' }]);
  await render(createElement(Probe, { serverId: 'work' }));
  await act(async () => search.setQuery('s'));
  await advance(200);
  await act(async () => search.setQuery(' sam '));
  await advance(299);
  expect(find).not.toHaveBeenCalled();
  expect(search.isLoading).toBe(true);
  await advance(1);
  expect(find).toHaveBeenCalledExactlyOnceWith('sam', expect.any(AbortSignal));
  await advance(1);
  expect(search.results).toMatchObject([{ id: 'sam' }]);
  await act(async () => search.setQuery('samantha'));
  expect(search.results).toEqual([]);
  await act(async () => search.clearSearch());
  await advance(300);
  expect(find).toHaveBeenCalledTimes(1);
  const shelf = { name: 'Team', members: [{ userId: 'sam', access: 'read' }] };
  await act(async () => actions.createShelf({ ...shelf, serverId: 'work' }));
  expect(servers[1].client.shelves.create).toHaveBeenCalledExactlyOnceWith(shelf);
  expect(servers[0].client.shelves.create).not.toHaveBeenCalled();

  await render(createElement(Probe, { serverId: 'disconnected' }));
  await act(async () => search.setQuery('sam'));
  await advance(300);
  expect(servers[0].client.users.search).not.toHaveBeenCalled();
  expect(search.results).toEqual([]);
});
