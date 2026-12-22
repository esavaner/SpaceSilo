import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { recordToast, subscribeToasts, toast } from '../src/lib/toast';
import { ClientStatus } from '../src/api/_client';
import { createTestRoot } from './react-root.mjs';

const show = vi.hoisted(() => vi.fn((_, options) => options?.id ?? 42));
vi.mock('@repo/shared/native/toast', () => ({
  toast: { info: show, success: show, warning: show, error: show },
}));

it('shows routine feedback without creating device history, even for errors', () => {
  const listener = vi.fn();
  const stop = subscribeToasts(listener);
  toast.info('transferStarted', 'Starting', { id: 'batch' });
  toast.success('linkCopied', 'Copied');
  toast.error('readStatusFailed', 'Failed');
  stop();
  expect(show).toHaveBeenCalledWith('Starting', { id: 'batch' });
  expect(show).toHaveBeenCalledWith('Copied');
  expect(show).toHaveBeenCalledWith('Failed');
  expect(listener).not.toHaveBeenCalled();
});

it('records only the result of a transfer, preserving the live ID and keeping server results separate', () => {
  const listener = vi.fn();
  const stop = subscribeToasts(listener);
  const options = { id: 'batch', description: '3 files' };
  expect(toast.info('transferStarted', 'Starting', options)).toBe('batch');
  expect(toast.success('transferFinished', 'Done', options)).toBe('batch');
  expect(show).toHaveBeenLastCalledWith('Done', options);
  toast.info('serverInvitation', 'New invitation');
  toast.error('serverScan', 'Scan failed');
  toast.warning('serverUpload', 'Skipped');
  stop();
  toast.info('backupPartiallyUnlinked', 'After unmount');
  expect(listener).toHaveBeenCalledExactlyOnceWith({ title: 'Done', description: '3 files', tone: 'success' });
});

async function mount(os = 'web', initial) {
  let saved = initial;
  const server = { id: 'home', client: { account: { id: 'alex' } } };
  const context = { allServers: [server], filteredServers: [server] };
  vi.resetModules();
  vi.doMock('react-native', () => ({ Platform: { OS: os } }));
  vi.doMock('@/lib/toast', () => ({ subscribeToasts }));
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => context }));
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
    toast.info('backupPartiallyUnlinked', 'Partial');
    toast.success('signedIn', 'Welcome');
    toast.error('gallerySelectionInvalid', 'One group only');
    toast.info('uploadStarted', 'Started', { id: 'batch' });
  });
  expect(saved()).toHaveLength(1);
  await render('/notes');
  await act(async () => {
    toast.error('transferFailed', 'Failed', { id: 'batch', description: 'Offline' });
  });
  const [last, first] = current().entries;
  expect(last).toMatchObject({
    title: 'Failed',
    description: 'Offline',
    tone: 'error',
    source: 'nav.notes',
    read: false,
  });
  expect(first).toMatchObject({ title: 'Partial', source: 'nav.files', read: false });
  expect(last.id).not.toEqual(first.id);
  await act(async () => current().setRead(true, last.id));
  await render('/files', 'reloaded');
  expect(current().entries.map((entry) => entry.read)).toEqual([true, false]);
  await act(async () => current().setRead(true));
  expect(saved().map((entry) => entry.read)).toEqual([true, true]);
  await act(async () => current().setRead(false, first.id));
  expect(saved().map((entry) => entry.read)).toEqual([true, false]);
  await act(async () => {
    for (let i = 0; i <= 50; i++) toast.success('snapshotRestored', String(i));
    toast.success('noteSaved', 'Saved');
  });
  expect(saved()).toHaveLength(50);
  expect(saved()[0].title).toBe('50');
  expect(saved().at(-1).title).toBe('1');
});

it('keeps delayed results with the accounts that ran the operation when another server is visible', async () => {
  const { render, current, context, server } = await mount();
  const other = { id: 'work', client: { account: { id: 'sam' } } };
  context.allServers = [server, other];
  context.filteredServers = [other];
  await render();
  await act(async () => {
    recordToast('uploadFallback', { title: 'Uploaded', tone: 'success', accounts: ['home:alex'] });
    toast.error('transferFailed', 'Failed', { id: 'batch', accounts: ['work:sam', 'home:alex'] });
  });
  expect(current().entries).toEqual([]);
  expect(show).toHaveBeenLastCalledWith('Failed', { id: 'batch' });
  context.filteredServers = [server];
  await render();
  expect(current().entries.map((item) => item.title)).toEqual(['Uploaded']);
  context.filteredServers = [server, other];
  await render();
  expect(current().entries.map((item) => item.title)).toEqual(['Failed', 'Uploaded']);
});

it('hides messages while offline or hidden, then removes them when the account changes or signs out', async () => {
  const { render, current, context, server, saved } = await mount();
  await act(async () => {
    toast.info('transferFinished', 'Private');
  });
  context.filteredServers = [];
  await render();
  await act(async () => {
    toast.info('transferFinished', 'Hidden');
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
    toast.info('transferFinished', 'Sam');
  });
  server.client = { status: ClientStatus.LOGGED_OUT };
  context.filteredServers = [];
  await render();
  await act(async () => {
    toast.error('noteSaveFailed', 'Late response');
  });
  server.client = { account: { id: 'next' } };
  context.filteredServers = [server];
  await render();
  expect(current().entries).toEqual([]);
  expect(saved()).toEqual([]);
});
