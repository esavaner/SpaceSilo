import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useGroupActions } from '../src/hooks/useGroupActions';
import { useUserSearch } from '../src/hooks/useUserSearch';
import { createTestRoot } from './react-root.mjs';

const servers = vi.hoisted(() =>
  ['home', 'work'].map((id) => ({
    id,
    client: { groups: { create: vi.fn() }, users: { search: vi.fn(async () => []) } },
  }))
);
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers, allServers: servers }) }));
vi.mock('react-i18next');
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal: vi.fn() }) }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

it('searches and creates on the selected server without sending server IDs or falling back to another account', async () => {
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  const client = new QueryClient();
  const root = createTestRoot(() => client.clear());
  let actions;
  let search;
  function Probe({ serverId }) {
    actions = useGroupActions();
    search = useUserSearch(serverId);
    return null;
  }
  const render = (serverId) =>
    act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Probe, { serverId }))));
  const advance = (ms) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const find = servers[1].client.users.search;
  find.mockResolvedValueOnce([{ id: 'sam' }]);
  await render('work');
  await act(async () => search.searchUsers('s'));
  await advance(200);
  await act(async () => search.searchUsers(' sam '));
  await advance(299);
  expect(find).not.toHaveBeenCalled();
  expect(search.isSearchLoading).toBe(true);
  await advance(1);
  expect(find).toHaveBeenCalledExactlyOnceWith('sam');
  await advance(1);
  expect(search.results).toMatchObject([{ id: 'sam' }]);
  await act(async () => search.searchUsers('samantha'));
  expect(search.results).toEqual([]);
  await act(async () => search.searchUsers(''));
  await advance(300);
  expect(find).toHaveBeenCalledTimes(1);
  const group = { name: 'Team', members: [{ userId: 'sam', access: 'read' }] };
  await act(async () => actions.createGroup({ ...group, serverId: 'work' }));
  expect(servers[1].client.groups.create).toHaveBeenCalledExactlyOnceWith(group);
  expect(servers[0].client.groups.create).not.toHaveBeenCalled();

  await render('disconnected');
  await act(async () => search.searchUsers('sam'));
  await advance(300);
  expect(servers[0].client.users.search).not.toHaveBeenCalled();
  expect(search.results).toEqual([]);
});
