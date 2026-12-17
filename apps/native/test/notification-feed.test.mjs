import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

it('keeps unread counts and toast delivery scoped to each visible account and retries only the failing server', async () => {
  const invite = { id: 'invite:1', createdAt: 1, read: false, event: { kind: 'invite' } };
  const home = { list: vi.fn(async () => [invite]), setRead: vi.fn() };
  const work = { list: vi.fn(async () => []).mockRejectedValueOnce(new Error('Offline')), setRead: vi.fn() };
  const servers = [home, work].map((notifications, index) => ({
    id: String(index),
    label: index ? 'Work' : 'Home',
    client: { notifications, account: { id: 'alice' } },
  }));
  const connections = { filteredServers: servers };
  const toast = { info: vi.fn(), error: vi.fn() };
  const navigate = vi.fn();
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));
  vi.doMock('react-native', () => ({
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  }));
  vi.doMock('expo-router', () => ({ router: { navigate }, usePathname: () => '/gallery' }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native/toast', () => ({ toast, serverToast: toast }));
  vi.doMock('../src/hooks/useToastHistory', () => ({ useToastHistory: () => ({ entries: [] }) }));
  vi.doMock('@/utils/notifications', () => ({
    notificationSummary: () => ({ title: 'Group invitation', tone: 'info' }),
  }));
  const { NotificationsProvider, useNotifications } = await import('../src/hooks/useNotifications');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const root = createTestRoot(() => client.clear());
  let feed;
  function Read() {
    feed = useNotifications();
    return null;
  }
  const render = () =>
    act(async () =>
      root.render(
        createElement(QueryClientProvider, { client }, createElement(NotificationsProvider, null, createElement(Read)))
      )
    );
  const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  await render();
  await flush();
  expect(feed.unread).toBe(1);
  expect(feed.errors.map(({ label }) => label)).toEqual(['Work']);
  expect(toast.info).not.toHaveBeenCalled();
  await act(async () => feed.errors[0].refetch());
  await flush();
  expect(home.list).toHaveBeenCalledOnce();
  expect(work.list).toHaveBeenCalledTimes(2);
  expect(feed.errors).toEqual([]);

  work.list.mockResolvedValue([invite]);
  await act(async () => client.invalidateQueries({ queryKey: ['notifications', '1'] }));
  await flush();
  expect(feed.unread).toBe(2);
  expect(toast.info).toHaveBeenCalledExactlyOnceWith(
    'Group invitation',
    expect.objectContaining({ description: 'Work' })
  );
  toast.info.mock.calls[0][1].action.onClick();
  expect(navigate).toHaveBeenCalledWith('/notifications');
  work.list.mockResolvedValue([{ ...invite, read: true }]);
  await act(async () => feed.setRead('1', true, invite.id));
  await flush();
  expect(work.setRead).toHaveBeenCalledExactlyOnceWith({ id: invite.id, read: true });
  expect(home.setRead).not.toHaveBeenCalled();
  expect(feed.unread).toBe(1);
  expect(toast.info).toHaveBeenCalledOnce();

  connections.filteredServers = [servers[1]];
  servers[1].client.account = { id: 'bob' };
  work.list.mockResolvedValue([{ ...invite, createdAt: 2 }]);
  await render();
  await flush();
  expect(feed.data).toEqual([{ ...invite, serverId: '1', createdAt: 2 }]);
  expect(toast.info).toHaveBeenCalledOnce();
});
