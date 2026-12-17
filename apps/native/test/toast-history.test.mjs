import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { subscribeToasts, withToastHistory } from '../../shared/src/components/toast-history';
import { ClientStatus } from '../src/api/_client';
import { createTestRoot } from './react-root.mjs';

const show = vi.fn((_, options) => options?.id ?? 42);
const serverToast = Object.assign(show, {
  info: show,
  success: show,
  warning: show,
  error: show,
  loading: show,
  dismiss: vi.fn(),
});
const toast = withToastHistory(serverToast);

it('keeps toast IDs, options and dismissal while recording only displayed text, including updates', () => {
  const listener = vi.fn();
  const stop = subscribeToasts(listener);
  const options = { id: 'batch', description: '3 files', action: { label: 'Details', onClick: vi.fn() } };
  expect(toast('Ready')).toBe(42);
  for (const tone of ['loading', 'info', 'success', 'warning', 'error']) {
    expect(toast[tone]('Transfer', options)).toBe('batch');
    expect(show).toHaveBeenLastCalledWith('Transfer', options);
    expect(listener).toHaveBeenLastCalledWith({ title: 'Transfer', description: '3 files', tone });
  }
  expect(toast.dismiss).toBe(serverToast.dismiss);
  serverToast.success('Already in the server results');
  stop();
  toast.info('After unmount');
  expect(listener).toHaveBeenCalledTimes(6);
  expect(listener).toHaveBeenNthCalledWith(1, { title: 'Ready', tone: 'info' });
});

async function mount(os = 'web', initial) {
  let saved = initial;
  const server = { id: 'home', client: { account: { id: 'alex' } } };
  const context = { allServers: [server], filteredServers: [server] };
  vi.resetModules();
  vi.doMock('react-native', () => ({ Platform: { OS: os } }));
  vi.doMock('@repo/shared/native/toast', () => ({ subscribeToasts }));
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => context }));
  vi.doMock('@/utils/common', () => import('../src/utils/common'));
  vi.doMock('@/constants/routes', () => ({
    activeRoute: (path) => path.slice(1),
    routeLabels: { files: 'nav.files', notes: 'nav.notes' },
  }));
  vi.doMock('@/utils/storage', () => ({
    storage: {
      getSync: () => saved,
      set: async (_, value) => {
        saved = value;
      },
    },
  }));
  vi.doMock('@/lib/document-store', () => ({
    readAppDocumentTextSync: () => saved,
    writeAppDocumentText: (_, value) => {
      saved = value;
    },
  }));
  const { useToastHistory } = await import('../src/hooks/useToastHistory');
  const root = createTestRoot();
  let history;
  function Probe({ path }) {
    history = useToastHistory(path);
    return null;
  }
  const render = (path = '/files', key = 'app') => act(async () => root.render(createElement(Probe, { path, key })));
  await render();
  return { render, context, server, current: () => history, saved: () => JSON.parse(saved) };
}

it.each(['android', 'web'])('shows newest messages first and persists read status per device on %s', async (os) => {
  const { render, current, saved } = await mount(os, 'not JSON');
  await act(async () => {
    toast.info('Started', { id: 'batch' });
  });
  await render('/notes');
  await act(async () => {
    toast.error('Failed', { id: 'batch', description: 'Offline' });
  });
  const [last, first] = current().entries;
  expect(last).toMatchObject({
    title: 'Failed',
    description: 'Offline',
    tone: 'error',
    source: 'nav.notes',
    read: false,
  });
  expect(first).toMatchObject({ title: 'Started', source: 'nav.files', read: false });
  expect(last.id).not.toEqual(first.id);
  await act(async () => current().setRead(true, last.id));
  await render('/files', 'reloaded');
  expect(current().entries.map((entry) => entry.read)).toEqual([true, false]);
  await act(async () => current().setRead(true));
  expect(saved().map((entry) => entry.read)).toEqual([true, true]);
  await act(async () => current().setRead(false, first.id));
  expect(saved().map((entry) => entry.read)).toEqual([true, false]);
  await act(async () => {
    for (let i = 0; i <= 50; i++) toast.success(String(i));
  });
  expect(saved()).toHaveLength(50);
  expect(saved()[0].title).toBe('50');
  expect(saved().at(-1).title).toBe('1');
});

it('hides messages while offline or hidden, then removes them when the account changes or signs out', async () => {
  const { render, current, context, server, saved } = await mount();
  await act(async () => {
    toast.info('Private');
  });
  context.filteredServers = [];
  await render();
  await act(async () => {
    toast.info('Hidden');
  });
  expect(current().entries).toEqual([]);
  await act(async () => current().setRead(true));
  server.client = { status: ClientStatus.ERROR };
  await render();
  expect(saved()[0].read).toBe(false);
  server.client = { account: { id: 'alex' } };
  context.filteredServers = [server];
  await render();
  expect(current().entries.map((item) => item.title)).toEqual(['Hidden', 'Private']);
  server.client.account.id = 'sam';
  await render();
  expect(current().entries).toEqual([]);
  expect(saved()).toEqual([]);
  await act(async () => {
    toast.info('Sam');
  });
  server.client = { status: ClientStatus.LOGGED_OUT };
  context.filteredServers = [];
  await render();
  expect(saved()).toEqual([]);
});
