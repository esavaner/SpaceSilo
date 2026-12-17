import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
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
vi.mock('@/hooks/useServerQueries', () => import('../src/hooks/useServerQueries'));
vi.mock('@/i18n/translate', () => import('../src/i18n/translate'));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal: vi.fn() }) }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

it('searches and creates on the selected server without sending server IDs or falling back to another account', async () => {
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
  await render('work');
  await act(async () => search.searchUsers(' sam '));
  expect(servers[1].client.users.search).toHaveBeenCalledWith('sam');
  const group = { name: 'Team', members: [{ userId: 'sam', access: 'read' }] };
  await act(async () => actions.createGroup({ ...group, serverId: 'work' }));
  expect(servers[1].client.groups.create).toHaveBeenCalledExactlyOnceWith(group);
  expect(servers[0].client.groups.create).not.toHaveBeenCalled();

  await render('disconnected');
  expect(servers[0].client.users.search).not.toHaveBeenCalled();
  expect(search.results).toEqual([]);
});
