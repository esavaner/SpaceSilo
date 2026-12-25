import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createQueryRoot } from './query-root.mjs';

it('keeps unread counts and toast delivery scoped to each visible account and retries only the failing server', async () => {
  const invite = { id: 'invite:1', createdAt: 1, read: false, event: { kind: 'invite' } };
  const home = { list: vi.fn(async () => ({ revision: 'home', items: [invite] })), setRead: vi.fn() };
  const work = {
    list: vi.fn(async () => ({ revision: 'empty', items: [] })).mockRejectedValueOnce(new Error('Offline')),
    setRead: vi.fn(),
  };
  const servers = [home, work].map((notifications, index) => ({
    id: String(index),
    label: index ? 'Work' : 'Home',
    client: { notifications, account: { id: 'alice' } },
  }));
  const connections = { filteredServers: servers };
  const toast = { info: vi.fn(), error: vi.fn() };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => connections }));
  vi.doMock('react-native', () => ({
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  }));
  vi.doMock('expo-router', () => ({ usePathname: () => '/gallery' }));
  vi.doMock('react-i18next');
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  vi.doMock('../src/hooks/useToastHistory', () => ({ useToastHistory: () => ({ entries: [] }) }));
  vi.doMock('@/utils/notifications', () => ({
    notificationSummary: () => ({ title: 'Alex invited you to Family', tone: 'info' }),
  }));
  const { NotificationsProvider, useNotifications } = await import('../src/hooks/useNotifications');
  const { client, render: mountView } = createQueryRoot();
  let feed;
  function Read() {
    feed = useNotifications();
    return null;
  }
  const render = () => mountView(createElement(NotificationsProvider, null, createElement(Read)));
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

  work.list.mockResolvedValue({ revision: 'added', items: [invite] });
  await act(async () => client.invalidateQueries({ queryKey: ['notifications', '1'] }));
  await flush();
  expect(feed.unread).toBe(2);
  expect(toast.info).toHaveBeenCalledExactlyOnceWith('Alex invited you to Family', { description: 'Work' });
  work.list.mockResolvedValueOnce(undefined);
  await act(async () => client.invalidateQueries({ queryKey: ['notifications', '1'] }));
  await flush();
  expect(work.list).toHaveBeenLastCalledWith('added');
  expect(feed.unread).toBe(2);
  expect(toast.info).toHaveBeenCalledOnce();
  work.list.mockResolvedValue({ revision: 'read', items: [{ ...invite, read: true }] });
  await act(async () => feed.setRead('1', true, invite.id));
  await flush();
  expect(work.setRead).toHaveBeenCalledExactlyOnceWith({ id: invite.id, read: true });
  expect(home.setRead).not.toHaveBeenCalled();
  expect(feed.unread).toBe(1);
  expect(toast.info).toHaveBeenCalledOnce();

  connections.filteredServers = [servers[1]];
  servers[1].client.account = { id: 'bob' };
  work.list.mockResolvedValue({ revision: 'bob', items: [{ ...invite, createdAt: 2 }] });
  await render();
  await flush();
  expect(feed.data).toEqual([{ ...invite, serverId: '1', createdAt: 2 }]);
  expect(work.list).toHaveBeenLastCalledWith(undefined);
  expect(toast.info).toHaveBeenCalledOnce();
});
