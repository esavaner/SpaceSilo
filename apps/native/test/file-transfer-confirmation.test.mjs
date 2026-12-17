import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { act, Children, createElement, createRef, Fragment, isValidElement, useState } from 'react';
import { expect, it, vi } from 'vitest';
import en from '../src/i18n/locales/en.json';
import { createTestRoot } from './react-root.mjs';

const items = ['one', 'two'].map((groupId) => ({ serverId: 's', groupId, uri: 'a', name: 'a' }));
const target = { serverId: 'other', groupId: 'dest', path: 'dir', writable: true };

async function setup() {
  vi.resetModules();
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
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
  const copy = vi.fn(move.getMockImplementation());
  const servers = [
    { id: 's', label: 'Local', client: { files: { move, copy, findAll } } },
    { id: 'other', label: 'Elsewhere', client: { files: { findAll } } },
  ];
  client.setQueryData(
    ['groups', 'other'],
    [
      { id: 'dest', name: 'Destination', serverId: 'other', access: 'edit', color: '#123456' },
      { id: 'read', name: 'Read only', serverId: 'other', access: 'read' },
    ]
  );
  const modal = {};
  const buttons = new Map();
  const text = [];
  const empty = () => null;
  const container = ({ children }) => children;
  const fields = {};
  const breadcrumb = vi.fn(empty);
  const drag = { overlay: createRef() };
  const capture = ({ children }) =>
    Children.map(children, (child) => {
      if (isValidElement(child)) return child;
      text.push(child);
      return null;
    });
  const screen = { width: 900, fontScale: 1 };
  const note = vi.fn(empty);
  const folderRow = vi.fn(empty);
  vi.doMock('react-native', () => ({
    Platform: { OS: 'web' },
    useWindowDimensions: () => screen,
    StyleSheet: {},
    View: container,
  }));
  vi.doMock('styled-components/native', () => ({
    default: Object.assign(() => () => container, { View: () => container, ScrollView: () => container }),
  }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: i18n.t.bind(i18n) }) }));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  vi.doMock('@repo/shared/native', () => ({
    useModal: () => modal,
    theme: {
      breakpointNumbers: { sm: 768 },
      spacing: {},
      radius: {},
      borderWeight: {},
      colors: { surface: {}, text: {}, error: {} },
    },
    useThemeColors: () => ({ primary: {}, text: {}, error: {} }),
    Select: (props) => {
      fields[props.label] = props;
      return props.options.find((option) => option.value === props.value)?.content ?? null;
    },
    Icon: { Folder: empty, FolderInput: empty, ChevronRight: empty, Cloud: empty },
    InfoNote: note,
    ListRow: folderRow,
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
  vi.doMock('../src/components/layout', () => ({
    CompactStack: container,
    Row: container,
    Section: container,
    WrappingGrid: container,
    WrappingRow: container,
  }));
  vi.doMock('../src/components/breadcrumb', () => ({ Breadcrumb: breadcrumb }));
  vi.doMock('../src/components/ServerErrors', () => ({ ServerErrors: empty }));
  vi.doMock('@/components/modals/UploadCollision.modal', () => ({ UploadCollisionModal: empty }));
  for (const name of [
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
  const { FileDragOverlay } = await import('../src/components/FileDragOverlay');
  const { FileMoveCopyModal } = await import('../src/components/modals/FileMoveCopy.modal');
  const { GalleryTransferModal } = await import('../src/components/gallery/GalleryTransferModal');
  function Probe() {
    const [current, openModal] = useState();
    Object.assign(modal, { current, openModal, closeModal: () => openModal(null) });
    return createElement(Fragment, null, createElement(FileDragOverlay, { drag }), current);
  }
  async function change(action) {
    await act(async () => {
      action();
    });
    await act(async () => vi.advanceTimersByTimeAsync(10));
  }
  await change(() => root.render(createElement(QueryClientProvider, { client }, createElement(Probe))));
  const press = (label) => {
    const button = buttons.get(label);
    expect(button.disabled).toBeFalsy();
    expect(button.loading).toBeFalsy();
    return change(button.onPress);
  };
  return {
    modal,
    fields,
    buttons,
    findAll,
    move,
    copy,
    toast,
    enqueue,
    setGroups,
    groups,
    client,
    text,
    note,
    folderRow,
    screen,
    breadcrumb,
    change,
    files: (selectedItems, path) =>
      change(() => modal.openModal(createElement(FileMoveCopyModal, { selectedItems, path }))),
    gallery: (photos, onQueued) =>
      change(() => modal.openModal(createElement(GalleryTransferModal, { photos, onQueued }))),
    drop: (items, targets, onSuccess) => change(() => drag.overlay.current.drop({ items, targets, onSuccess })),
    select: (field, value) => change(() => fields[field].onValueChange(value)),
    moveHere: () => press(en.files.moveHere),
    copyHere: () => press(en.files.copyHere),
    cancel: () => press(en.cancel),
  };
}

it('validates Gallery fields on submit, shows group badges and queues the selected action once', async () => {
  const ui = await setup();
  const { fields, enqueue, groups } = ui;
  const photos = [{ id: 'media', serverId: 's', groupId: 'one', name: 'image.jpg', version: 'v' }];
  const onQueued = vi.fn();
  await ui.gallery(photos, onQueued);
  expect(ui.text).toEqual(
    expect.arrayContaining([en.transfers.sources, 'Local', 'ONE', 'image.jpg', en.transfers.destination])
  );
  expect(ui.note.mock.lastCall[0].children).toBe(en.gallery.transfer.help);
  expect(fields.Server.value).toBe('');
  expect(fields.Group.value).toBe('');
  expect(fields.Server.error).toBeUndefined();
  expect(fields.Group.error).toBeUndefined();
  await ui.moveHere();
  expect(fields.Server.error).toBe(en.transfers.selectServer);
  expect(fields.Group.error).toBeUndefined();
  await ui.select(en.server, 's');
  expect(fields.Server.error).toBeUndefined();
  expect(fields.Group.options.map((o) => o.value)).toEqual(['s:dest', 's:two']);
  await ui.copyHere();
  expect(fields.Group.error).toBe(en.groups.select);
  await ui.select(en.group, 's:dest');
  expect(fields.Group.error).toBeUndefined();
  await ui.select(en.server, 'other');
  expect(fields.Group.value).toBe('');
  expect(fields.Group.options.map((o) => o.value)).toEqual(['other:dest']);
  const badge = fields.Group.options[0].content;
  expect(badge.type.name).toBe('GroupBadge');
  expect(badge.props.group.color).toBe('#123456');
  await ui.select(en.group, 'other:dest');
  expect(ui.text).toContain('Destination');
  await ui.change(() => ui.setGroups([{ ...groups[0], access: 'read' }, ...groups.slice(1)]));
  await ui.copyHere();
  expect(ui.text).toContain(en.gallery.transfer.edit);
  expect(enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setGroups(groups));
  await ui.copyHere();
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: 'gallery',
      action: 'copy',
      target: { serverId: 'other', groupId: 'dest' },
      items: photos.map(({ id, ...photo }) => ({ ...photo, mediaId: id })),
    })
  );
  expect(onQueued).toHaveBeenCalledOnce();
  expect(ui.modal.current).toBeNull();
});

it('preselects the current folder in Files and reports invalid moves and failed copies there', async () => {
  const ui = await setup();
  const { fields, copy } = ui;
  await ui.files([{ ...items[0], uri: 'work/a' }], 'work');
  expect(fields.Server.value).toBe('s');
  expect(fields.Group.value).toBe('s:one');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['work']);
  expect(ui.note).not.toHaveBeenCalled();
  expect(ui.text).not.toContain(en.files.sameDirectory);
  await ui.moveHere();
  expect(ui.text).toContain(en.files.sameDirectory);
  expect(ui.move).not.toHaveBeenCalled();
  copy.mockRejectedValueOnce(new Error('failed'));
  await ui.copyHere();
  expect(ui.text).toContain(en.files.copyFailed);
  expect(ui.toast.error).not.toHaveBeenCalled();
  expect(ui.modal.current).not.toBeNull();
  await ui.select(en.group, 's:two');
  expect(ui.findAll).toHaveBeenLastCalledWith(expect.objectContaining({ items: [{ groupId: 'two', path: '' }] }));
  await ui.copyHere();
  expect(copy.mock.lastCall[0]).toMatchObject({
    fileUri: 'work/a',
    destinationGroupId: 'two',
    newPath: '',
    conflict: 'rename',
  });
  expect(ui.modal.current).toBeNull();
});

it('summarizes a selection once and keeps the breadcrumb in sync with the folder list', async () => {
  const ui = await setup();
  const folder = { ...items[0], name: 'work', uri: 'work', isDirectory: true };
  ui.findAll.mockResolvedValueOnce([folder]);
  await ui.files([items[0], { ...items[0], name: 'b', uri: 'b' }]);
  expect(ui.text).toContain('2 items');
  const row = ui.folderRow.mock.lastCall[0];
  expect(row.title.props.children).toBe('work');
  await ui.change(row.onPress);
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['work']);
  expect(ui.text).toContain(en.files.noFolders);
  await ui.change(() => ui.breadcrumb.mock.lastCall[0].handlePathClick(''));
  expect(ui.fields.Group.value).toBe('s:one');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['']);
});

it('opens a preselected picker for a drop and rechecks edit access before moving on one server', async () => {
  const ui = await setup();
  const { fields, groups, move, toast } = ui;
  ui.screen.width = 360;
  const onSuccess = vi.fn();
  const drop = () => ui.drop(items, [{ ...target, serverId: 's' }], onSuccess);
  await drop();
  expect(ui.text).toEqual(expect.arrayContaining(['ONE', 'TWO', 'DEST']));
  expect(ui.note.mock.lastCall[0].children).toBe([en.transfers.access, en.files.keepExisting].join('\n'));
  expect(fields.Server.value).toBe('s');
  expect(fields.Group.value).toBe('s:dest');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['dir']);
  await ui.cancel();
  expect(move).not.toHaveBeenCalled();
  await drop();
  await ui.change(() => ui.setGroups([groups[0], { ...groups[1], access: 'read' }, groups[2]]));
  await ui.moveHere();
  expect(ui.text).toContain(en.transfers.readOnly);
  expect(move).not.toHaveBeenCalled();
  await ui.change(() => ui.setGroups(groups));
  const invalidate = vi.spyOn(ui.client, 'invalidateQueries');
  await ui.moveHere();
  expect(move.mock.calls.map(([dto]) => dto)).toMatchObject([
    { groupId: 'one', destinationGroupId: 'dest', newPath: 'dir' },
    { groupId: 'two', destinationGroupId: 'dest', newPath: 'dir' },
  ]);
  expect(onSuccess).toHaveBeenCalledOnce();
  for (const key of ['files', 'file-search', 'server-file-storage'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [key, 's'] });
  expect(ui.modal.current).toBeNull();
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('2 files moved to Local · DEST /dir');
});

it('keeps the dropped path for a remote copy and rejects a move from a read-only source', async () => {
  const ui = await setup();
  const { fields, groups, enqueue } = ui;
  const mixed = [items[0], { ...items[0], serverId: 'other', groupId: 'dest' }];
  await ui.drop(mixed, [target]);
  expect(fields.Server.value).toBe('other');
  expect(fields.Group.value).toBe('other:dest');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['dir']);
  const { children, details } = ui.note.mock.lastCall[0];
  expect(children).toBe([en.transfers.access, en.transfers.keepOpen].join('\n'));
  expect(details.text).toContain(en.transfers.session);
  expect(details.text).toContain(en.transfers.trash);
  expect(details.text).toContain(en.transfers.conflicts);
  expect(enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setGroups([{ ...groups[0], access: 'read' }, ...groups.slice(1)]));
  await ui.moveHere();
  expect(enqueue).not.toHaveBeenCalled();
  await ui.copyHere();
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: mixed, action: 'copy', target }));
  expect(ui.modal.current).toBeNull();
});

it('limits ambiguous Home drops to the receiving pane and clears the previous folder on server changes', async () => {
  const ui = await setup();
  const { fields } = ui;
  const home = { ...target, path: '' };
  await ui.drop([items[0]], [{ ...home, serverId: 's' }, home]);
  expect(fields.Server.value).toBe('s');
  expect(fields.Group.value).toBe('s:dest');
  expect(fields.Group.options.map((o) => o.value)).toEqual(['s:dest']);
  await ui.select(en.server, 'other');
  expect(fields.Group.value).toBe('');
  await ui.moveHere();
  expect(fields.Group.error).toBe(en.groups.select);
  await ui.select(en.group, 'other:dest');
  await ui.moveHere();
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'move', target: home }));
});

it('still moves a direct same-group drop without a picker', async () => {
  const ui = await setup();
  await ui.drop([items[0]], [{ ...target, serverId: 's', groupId: 'one' }]);
  expect(ui.move).toHaveBeenCalledOnce();
  expect(ui.modal.current).toBeUndefined();
});

it('preselects a writable group on another server when the file is read-only', async () => {
  const ui = await setup();
  ui.setGroups([{ ...ui.groups[0], access: 'read' }, ...ui.groups.slice(1)]);
  const other = ui.client.getQueryData(['groups', 'other']);
  ui.client.setQueryData(['groups', 'other'], []);
  await ui.files([items[0]]);
  await ui.change(() => ui.client.setQueryData(['groups', 'other'], other));
  expect(ui.fields.Server.value).toBe('other');
  expect(ui.fields.Group.value).toBe('other:dest');
  await ui.moveHere();
  expect(ui.text).toContain(en.transfers.readOnly);
  expect(ui.enqueue).not.toHaveBeenCalled();
  await ui.copyHere();
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: 'copy',
      target: { ...target, path: '' },
    })
  );
});

it('rejects a stale destination, then queues one move even if another server is refreshing and Move is tapped twice', async () => {
  const ui = await setup();
  await ui.gallery([{ id: 'media', serverId: 's', groupId: 'one', name: 'image.jpg', version: 'v' }], vi.fn());
  await ui.select(en.server, 's');
  await ui.select(en.group, 's:dest');
  await ui.change(() => ui.setGroups(ui.groups.slice(0, 2)));
  await ui.moveHere();
  expect(ui.fields.Group.error).toBe(en.transfers.unavailable);
  expect(ui.enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setGroups(ui.groups));
  let finish;
  const refresh = new Promise((resolve) => {
    finish = resolve;
  });
  await ui.change(() => {
    void ui.client.fetchQuery({ queryKey: ['groups', 'other'], staleTime: 0, queryFn: () => refresh });
  });
  const button = ui.buttons.get(en.files.moveHere);
  await ui.change(() => {
    button.onPress();
    button.onPress();
  });
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: 'gallery',
      action: 'move',
      target: { serverId: 's', groupId: 'dest' },
    })
  );
  await ui.change(() => finish([]));
});

it('clears a dropped subfolder on a server change and reports an unavailable folder inline', async () => {
  const ui = await setup();
  await ui.drop([items[0]], [target]);
  await ui.select(en.server, 's');
  expect(ui.fields.Group.value).toBe('');
  ui.findAll.mockRejectedValueOnce(new Error('unavailable'));
  await ui.select(en.group, 's:dest');
  expect(ui.findAll).toHaveBeenLastCalledWith(expect.objectContaining({ items: [{ groupId: 'dest', path: '' }] }));
  await ui.moveHere();
  expect(ui.text).toContain(en.files.unavailable);
  expect(ui.move).not.toHaveBeenCalled();
  expect(ui.enqueue).not.toHaveBeenCalled();
});
