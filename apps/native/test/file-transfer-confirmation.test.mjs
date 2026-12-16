import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { act, Children, createElement, isValidElement, useState } from 'react';
import { expect, it, vi } from 'vitest';
import en from '../src/i18n/locales/en.json';
import { createTestRoot } from './react-root.mjs';

it('confirms picker and drag actions, rechecks access and closes with one destination toast', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const root = createTestRoot(() => {
    client.clear();
    vi.useRealTimers();
  });
  const groups = ['one', 'two', 'dest'].map((id) => ({ id, name: id.toUpperCase(), serverId: 's', access: 'edit' }));
  const setGroups = (value) => client.setQueryData(['groups', 's'], value);
  setGroups(groups);
  const move = vi.fn(async ({ groupId, fileUri, destinationGroupId }) => ({
    groupId,
    fileUri,
    destinationGroupId,
    filePath: groupId === 'one' ? 'dir/a' : 'dir/a (1)',
  }));
  const findAll = vi.fn(async () => []);
  const copy = vi.fn();
  const servers = [{ id: 's', label: 'Server', client: { files: { move, copy, findAll } } }];
  const modal = {};
  const buttons = new Map();
  const text = [];
  const empty = () => null;
  const container = ({ children }) => children;
  let picker;
  const capture = ({ children }) =>
    Children.map(children, (child) => {
      if (isValidElement(child)) return child;
      text.push(child);
      return null;
    });
  const screen = { width: 900, fontScale: 1 };
  const arrow = vi.fn(empty);
  vi.doMock('react-native', () => ({ useWindowDimensions: () => screen }));
  vi.doMock('styled-components/native', () => ({ default: { View: () => container, Pressable: () => container } }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: i18n.t.bind(i18n) }) }));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  vi.doMock('@repo/shared/native', () => ({
    useModal: () => modal,
    theme: { spacing: {}, radius: {}, colors: { surface: {}, text: {}, tertiary: {} } },
    useThemeColors: () => ({ primary: {}, text: {} }),
    Select: (props) => {
      picker = props;
      return props.options.find((option) => option.value === props.value)?.content ?? null;
    },
    Icon: { Folder: empty, FolderInput: empty, ArrowRight: arrow, Cloud: empty },
    EmptyState: empty,
    Modal: container,
    ModalTitle: empty,
    ModalButtons: container,
    Text: Object.assign(capture, { S: capture, Label: capture, Caption: capture }),
    Button: (props) => {
      buttons.set(props.children, props);
      return null;
    },
  }));
  const toast = { success: vi.fn(), error: vi.fn() };
  const enqueue = vi.fn();
  vi.doMock('@/providers/TransferProvider', () => ({ useTransfers: () => ({ enqueue }) }));
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  vi.doMock('../src/components/layout', () => ({ Row: container, SecondaryText: empty }));
  vi.doMock('../src/components/breadcrumb', () => ({ Breadcrumb: empty }));
  vi.doMock('../src/components/ServerErrors', () => ({ ServerErrors: empty }));
  vi.doMock('@/components/modals/UploadCollision.modal', () => ({ UploadCollisionModal: empty }));
  for (const name of [
    'components/GroupTransfer',
    'hooks/useFileList',
    'hooks/useFileTransfer',
    'hooks/useGroupList',
    'i18n/translate',
    'utils/file-transfers',
    'utils/file-pages',
    'utils/list-state',
    'utils/group-transfers',
  ])
    vi.doMock('@/' + name, () => vi.importActual('../src/' + name));
  const { useFileTransfer } = await import('../src/hooks/useFileTransfer');
  const { FileDropModal, FileMoveCopyModal } = await import('../src/components/modals/FileMoveCopy.modal');
  let start;
  function Probe() {
    const [current, openModal] = useState();
    Object.assign(modal, { current, openModal, closeModal: () => openModal(null) });
    start = useFileTransfer().start;
    return current;
  }
  async function change(action) {
    await act(async () => {
      action();
    });
    await act(async () => vi.advanceTimersByTimeAsync(10));
  }
  await change(() => root.render(createElement(QueryClientProvider, { client }, createElement(Probe))));
  const onSuccess = vi.fn();
  const items = ['one', 'two'].map((groupId) => ({ serverId: 's', groupId, uri: 'a', name: 'a' }));
  await change(() => modal.openModal(createElement(FileMoveCopyModal, { selectedItems: items })));
  expect(text).toEqual(expect.arrayContaining([en.transfers.sources, 'ONE', 'TWO', 'a', en.transfers.to]));
  expect(arrow.mock.lastCall[0].style).toBeUndefined();
  expect(text).not.toContain('Server');
  expect(picker.value).toBe('');
  expect(buttons.get(en.files.copyHere).disabled).toBe(true);
  expect(findAll).not.toHaveBeenCalled();
  await change(() => picker.onValueChange('s:dest'));
  expect(text).toContain('DEST');
  expect(findAll).toHaveBeenCalledWith(expect.objectContaining({ items: [{ groupId: 'dest', path: '' }] }));
  expect(buttons.get(en.files.copyHere).disabled).toBe(false);
  await change(buttons.get(en.files.copyHere).onPress);
  expect(buttons.get(en.copy).disabled).toBe(false);
  await change(buttons.get(en.cancel).onPress);
  expect(copy).not.toHaveBeenCalled();
  servers.push({ id: 'other', label: 'Elsewhere', client: {} });
  client.setQueryData(
    ['groups', 'other'],
    groups.map((group) => ({ ...group, serverId: 'other' }))
  );
  text.length = 0;
  await change(() =>
    modal.openModal(
      createElement(FileDropModal, {
        items: [{ ...items[0], uri: 'work/a' }],
        targets: [
          { serverId: 's', groupId: 'dest', path: '', label: 'Server · DEST', writable: true },
          { serverId: 'other', groupId: 'dest', path: '', label: 'Elsewhere · DEST', writable: true },
        ],
      })
    )
  );
  expect(text).toEqual(expect.arrayContaining(['Server · ONE', 'work/a', 'Server · DEST', 'Elsewhere · DEST']));
  await change(buttons.get(en.cancel).onPress);
  const mixed = [items[0], { ...items[0], serverId: 'other' }];
  const remoteTarget = { serverId: 'other', groupId: 'dest', path: 'dir', writable: true };
  await change(() => start({ items: mixed, action: 'move', target: remoteTarget }));
  expect(text).toEqual(expect.arrayContaining(['Server · ONE', 'Elsewhere · ONE', 'Elsewhere · DEST', '/dir']));
  expect(enqueue).not.toHaveBeenCalled();
  await change(() => setGroups([{ ...groups[0], access: 'read' }, ...groups.slice(1)]));
  expect(buttons.get(en.move).disabled).toBe(true);
  await change(buttons.get(en.cancel).onPress);
  await change(() => modal.openModal(createElement(FileMoveCopyModal, { selectedItems: mixed })));
  expect(picker.options.map((option) => option.value)).toEqual(expect.arrayContaining(['s:dest', 'other:dest']));
  await change(() => picker.onValueChange('s:dest'));
  expect(buttons.get(en.files.copyHere).disabled).toBe(true);
  servers[1].client.files = { findAll };
  await change(() => picker.onValueChange('other:dest'));
  expect(buttons.get(en.files.moveHere).disabled).toBe(true);
  expect(buttons.get(en.files.copyHere).disabled).toBe(false);
  await change(buttons.get(en.files.copyHere).onPress);
  expect(enqueue).not.toHaveBeenCalled();
  await change(buttons.get(en.copy).onPress);
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      items: mixed,
      action: 'copy',
      target: expect.objectContaining({ serverId: 'other', groupId: 'dest', path: '' }),
    })
  );
  expect(copy).not.toHaveBeenCalled();
  await change(() => setGroups(groups));
  servers.pop();
  const drop = () =>
    start({
      action: 'move',
      items,
      target: { serverId: 's', groupId: 'dest', path: 'dir', writable: true },
      onSuccess,
    });
  screen.width = 360;
  text.length = 0;
  await change(drop);
  expect(text).toEqual(expect.arrayContaining(['ONE', 'TWO', 'DEST', '/dir']));
  expect(arrow.mock.lastCall[0].style.transform).toEqual([{ rotate: '90deg' }]);
  expect(text).not.toContain('Server');
  await change(buttons.get(en.cancel).onPress);
  expect(move).not.toHaveBeenCalled();
  await change(drop);
  await change(() => setGroups([groups[0], { ...groups[1], access: 'read' }, groups[2]]));
  expect(buttons.get(en.move).disabled).toBe(true);
  await change(buttons.get(en.move).onPress);
  expect(move).not.toHaveBeenCalled();
  await change(() => setGroups(groups));
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await change(buttons.get(en.move).onPress);
  expect(move.mock.calls.map(([dto]) => dto)).toMatchObject([
    { groupId: 'one', destinationGroupId: 'dest', newPath: 'dir' },
    { groupId: 'two', destinationGroupId: 'dest', newPath: 'dir' },
  ]);
  expect(onSuccess).toHaveBeenCalledOnce();
  for (const key of ['files', 'file-search', 'server-file-storage'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [key, 's'] });
  expect(modal.current).toBeNull();
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('2 files moved to DEST /dir');
});
