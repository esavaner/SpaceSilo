import { en, t } from './i18n';
import { act, Children, createElement, createRef, Fragment, isValidElement, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { advance } from './react-root.mjs';
import { createQueryRoot } from './query-root.mjs';

const items = ['one', 'two'].map((shelfId) => ({ serverId: 's', shelfId, uri: 'a', name: 'a' }));
const target = { serverId: 'other', shelfId: 'dest', path: 'dir', writable: true };

async function setup() {
  vi.resetModules();
  const { client, render: mountView } = createQueryRoot({ fakeTimers: true });
  const shelves = ['one', 'two', 'dest'].map((id) => ({ id, name: id.toUpperCase(), serverId: 's', access: 'edit' }));
  const setShelves = (value) => client.setQueryData(['shelves', 's'], value);
  setShelves(shelves);
  const move = vi.fn(async ({ shelfId, fileUri, destinationShelfId }) => ({
    shelfId,
    fileUri,
    destinationShelfId,
    filePath: shelfId === 'one' ? 'dir/a' : 'dir/a (1)',
  }));
  const findAll = vi.fn(async () => []);
  const copy = vi.fn(move.getMockImplementation());
  const servers = [
    { id: 's', label: 'Local', client: { files: { move, copy, findAll } } },
    { id: 'other', label: 'Elsewhere', client: { files: { findAll } } },
  ];
  client.setQueryData(
    ['shelves', 'other'],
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
  vi.doMock('styled-components/native');
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t }) }));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  vi.doMock('@repo/shared/native', async () => ({
    useModal: () => modal,
    ...(await import('./theme.mjs')),
    Select: (props) => {
      fields[props.label] = props;
      return props.options.find((option) => option.value === props.value)?.content ?? null;
    },
    InfoNote: note,
    ListRow: folderRow,
    EmptyState: empty,
    Modal: container,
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
    InsetPanel: container,
    Row: container,
    SecondaryText: capture,
    Section: container,
    WrappingGrid: container,
    WrappingRow: container,
  }));
  vi.doMock('../src/components/breadcrumb', () => ({ Breadcrumb: breadcrumb }));
  vi.doMock('../src/components/ServerErrors', () => ({ ServerErrors: empty }));
  vi.doMock('@/components/modals/UploadCollision.modal', () => ({ UploadCollisionModal: empty }));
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
    await advance(10);
  }
  await mountView(createElement(Probe));
  await advance(10);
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
    setShelves,
    shelves,
    client,
    text,
    note,
    folderRow,
    screen,
    breadcrumb,
    change,
    files: (selectedItems) => change(() => modal.openModal(createElement(FileMoveCopyModal, { selectedItems }))),
    gallery: (photos, onQueued) =>
      change(() => modal.openModal(createElement(GalleryTransferModal, { photos, onQueued }))),
    drop: (items, targets, onSuccess) => change(() => drag.overlay.current.drop({ items, targets, onSuccess })),
    select: (field, value) => change(() => fields[field].onValueChange(value)),
    moveHere: () => press(en.files.moveHere),
    copyHere: () => press(en.files.copyHere),
    cancel: () => press(en.cancel),
  };
}

it('validates Gallery fields on submit, shows shelf badges and queues the selected action once', async () => {
  const ui = await setup();
  const { fields, enqueue, shelves } = ui;
  const photos = [{ id: 'media', serverId: 's', shelfId: 'one', name: 'image.jpg', version: 'v' }];
  const onQueued = vi.fn();
  await ui.gallery(photos, onQueued);
  expect(ui.text).toEqual(
    expect.arrayContaining([en.transfers.sources, 'Local', 'ONE', 'image.jpg', en.transfers.destination])
  );
  expect(ui.note.mock.lastCall[0].children).toBe(en.gallery.transfer.help);
  expect(fields.Server.value).toBe('');
  expect(fields[en.shelf].value).toBe('');
  expect(fields.Server.error).toBeUndefined();
  expect(fields[en.shelf].error).toBeUndefined();
  await ui.moveHere();
  expect(fields.Server.error).toBe(en.transfers.selectServer);
  expect(fields[en.shelf].error).toBeUndefined();
  await ui.select(en.server, 's');
  expect(fields.Server.error).toBeUndefined();
  expect(fields[en.shelf].options.map((o) => o.value)).toEqual(['s:dest', 's:two']);
  await ui.copyHere();
  expect(fields[en.shelf].error).toBe(en.shelves.select);
  await ui.select(en.shelf, 's:dest');
  expect(fields[en.shelf].error).toBeUndefined();
  await ui.select(en.server, 'other');
  expect(fields[en.shelf].value).toBe('');
  expect(fields[en.shelf].options.map((o) => o.value)).toEqual(['other:dest']);
  const badge = fields[en.shelf].options[0].content;
  expect(badge.type.name).toBe('ShelfBadge');
  expect(badge.props.shelf.color).toBe('#123456');
  await ui.select(en.shelf, 'other:dest');
  expect(ui.text).toContain('Destination');
  await ui.change(() => ui.setShelves([{ ...shelves[0], access: 'read' }, ...shelves.slice(1)]));
  await ui.copyHere();
  expect(ui.text).toContain(en.gallery.transfer.edit);
  expect(enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(shelves));
  await ui.copyHere();
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: 'gallery',
      action: 'copy',
      target: { serverId: 'other', shelfId: 'dest' },
      items: photos.map(({ id, ...photo }) => ({ ...photo, mediaId: id })),
    })
  );
  expect(onQueued).toHaveBeenCalledOnce();
  expect(ui.modal.current).toBeNull();
});

it('preselects the current folder in Files and reports invalid moves and failed copies there', async () => {
  const ui = await setup();
  const { fields, copy } = ui;
  await ui.files([{ ...items[0], uri: 'work/a' }]);
  expect(fields.Server.value).toBe('s');
  expect(fields[en.shelf].value).toBe('s:one');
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
  await ui.select(en.shelf, 's:two');
  expect(ui.findAll).toHaveBeenLastCalledWith(expect.objectContaining({ items: [{ shelfId: 'two', path: '' }] }));
  await ui.copyHere();
  expect(copy.mock.lastCall[0]).toMatchObject({
    fileUri: 'work/a',
    destinationShelfId: 'two',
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
  expect(ui.fields[en.shelf].value).toBe('s:one');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['']);
});

it('opens a preselected picker for a drop and rechecks edit access before moving on one server', async () => {
  const ui = await setup();
  const { fields, shelves, move, toast } = ui;
  ui.screen.width = 360;
  const onSuccess = vi.fn();
  const drop = () => ui.drop(items, [{ ...target, serverId: 's' }], onSuccess);
  await drop();
  expect(ui.text).toEqual(expect.arrayContaining(['ONE', 'TWO', 'DEST']));
  expect(ui.note.mock.lastCall[0].children).toBe([en.transfers.access, en.files.keepExisting].join('\n'));
  expect(fields.Server.value).toBe('s');
  expect(fields[en.shelf].value).toBe('s:dest');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['dir']);
  await ui.cancel();
  expect(move).not.toHaveBeenCalled();
  await drop();
  await ui.change(() => ui.setShelves([shelves[0], { ...shelves[1], access: 'read' }, shelves[2]]));
  await ui.moveHere();
  expect(ui.text).toContain(en.transfers.readOnly);
  expect(move).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(shelves));
  const invalidate = vi.spyOn(ui.client, 'invalidateQueries');
  await ui.moveHere();
  expect(move.mock.calls.map(([dto]) => dto)).toMatchObject([
    { shelfId: 'one', destinationShelfId: 'dest', newPath: 'dir' },
    { shelfId: 'two', destinationShelfId: 'dest', newPath: 'dir' },
  ]);
  expect(onSuccess).toHaveBeenCalledOnce();
  for (const key of ['files', 'file-search', 'server-file-storage'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [key, 's'] });
  expect(ui.modal.current).toBeNull();
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('2 files moved to Local · DEST /dir');
});

it('keeps the dropped path for a remote copy and rejects a move from a read-only source', async () => {
  const ui = await setup();
  const { fields, shelves, enqueue } = ui;
  const mixed = [items[0], { ...items[0], serverId: 'other', shelfId: 'dest' }];
  await ui.drop(mixed, [target]);
  expect(fields.Server.value).toBe('other');
  expect(fields[en.shelf].value).toBe('other:dest');
  expect(ui.breadcrumb.mock.lastCall[0].pathItems).toEqual(['dir']);
  const { children, details } = ui.note.mock.lastCall[0];
  expect(children).toBe([en.transfers.access, en.transfers.keepOpen].join('\n'));
  expect(details.text).toContain(en.transfers.session);
  expect(details.text).toContain(en.transfers.trash);
  expect(details.text).toContain(en.transfers.conflicts);
  expect(enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves([{ ...shelves[0], access: 'read' }, ...shelves.slice(1)]));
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
  expect(fields[en.shelf].value).toBe('s:dest');
  expect(fields[en.shelf].options.map((o) => o.value)).toEqual(['s:dest']);
  await ui.select(en.server, 'other');
  expect(fields[en.shelf].value).toBe('');
  await ui.moveHere();
  expect(fields[en.shelf].error).toBe(en.shelves.select);
  await ui.select(en.shelf, 'other:dest');
  await ui.moveHere();
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'move', target: home }));
});

it('still moves a direct same-shelf drop without a picker', async () => {
  const ui = await setup();
  await ui.drop([items[0]], [{ ...target, serverId: 's', shelfId: 'one' }]);
  expect(ui.move).toHaveBeenCalledOnce();
  expect(ui.modal.current).toBeUndefined();
});

it('preselects a writable shelf on another server when the file is read-only', async () => {
  const ui = await setup();
  ui.setShelves([{ ...ui.shelves[0], access: 'read' }, ...ui.shelves.slice(1)]);
  const other = ui.client.getQueryData(['shelves', 'other']);
  ui.client.setQueryData(['shelves', 'other'], []);
  await ui.files([items[0]]);
  await ui.change(() => ui.client.setQueryData(['shelves', 'other'], other));
  expect(ui.fields.Server.value).toBe('other');
  expect(ui.fields[en.shelf].value).toBe('other:dest');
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
  await ui.gallery([{ id: 'media', serverId: 's', shelfId: 'one', name: 'image.jpg', version: 'v' }], vi.fn());
  await ui.select(en.server, 's');
  await ui.select(en.shelf, 's:dest');
  await ui.change(() => ui.setShelves(ui.shelves.slice(0, 2)));
  await ui.moveHere();
  expect(ui.fields[en.shelf].error).toBe(en.transfers.unavailable);
  expect(ui.enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(ui.shelves));
  let finish;
  const refresh = new Promise((resolve) => {
    finish = resolve;
  });
  await ui.change(() => {
    void ui.client.fetchQuery({ queryKey: ['shelves', 'other'], staleTime: 0, queryFn: () => refresh });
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
      target: { serverId: 's', shelfId: 'dest' },
    })
  );
  await ui.change(() => finish([]));
});

it('clears a dropped subfolder on a server change and reports an unavailable folder inline', async () => {
  const ui = await setup();
  await ui.drop([items[0]], [target]);
  await ui.select(en.server, 's');
  expect(ui.fields[en.shelf].value).toBe('');
  ui.findAll.mockRejectedValueOnce(new Error('unavailable'));
  await ui.select(en.shelf, 's:dest');
  expect(ui.findAll).toHaveBeenLastCalledWith(expect.objectContaining({ items: [{ shelfId: 'dest', path: '' }] }));
  await ui.moveHere();
  expect(ui.text).toContain(en.files.unavailable);
  expect(ui.move).not.toHaveBeenCalled();
  expect(ui.enqueue).not.toHaveBeenCalled();
});
