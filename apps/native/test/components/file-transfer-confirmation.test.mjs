import { en } from '../fixtures/i18n';
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { advance, trackComponent, trackControls, trackText } from '../fixtures/react-root.mjs';
import { createQueryRoot } from '../fixtures/query-root.mjs';

const items = ['one', 'two'].map((shelfId) => ({ serverId: 's', shelfId, uri: 'a', name: 'a' }));
const target = { serverId: 'other', shelfId: 'dest', path: 'dir', writable: true };
const photo = { id: 'media', serverId: 's', shelfId: 'one', name: 'image.jpg', version: 'v' };

async function setup() {
  vi.resetModules();
  const { client, render: mountView } = createQueryRoot({ fakeTimers: true });
  const shelf = (id, name) => ({ id, name, serverId: 's', access: 'edit' });
  const shelves = [shelf('one', 'Shared'), shelf('two', 'Shared'), shelf('dest', 'DEST')];
  const setShelves = (value) => client.setQueryData(['shelves', 's'], value);
  setShelves(shelves);
  const findAll = vi.fn(async () => []);
  const servers = [
    { id: 's', label: 'Local', client: { files: { findAll } } },
    { id: 'other', label: 'Elsewhere', client: { files: { findAll } } },
  ];
  client.setQueryData(
    ['shelves', 'other'],
    [
      { id: 'dest', name: 'Destination', serverId: 'other', access: 'edit', color: '#123456' },
      { id: 'read', name: 'Read only', serverId: 'other', access: 'read' },
    ]
  );
  const closeModal = vi.fn();
  const buttons = trackControls();
  const { Text, labels: text } = trackText();
  const empty = () => null;
  const container = ({ children }) => children;
  const Select = trackComponent();
  const field = (label) => Select.all().find((props) => props.label === label);
  const breadcrumb = trackComponent();
  const note = trackComponent();
  vi.doMock('react-native', () => ({ Platform: { OS: 'web' } }));
  vi.doMock('styled-components/native');
  vi.doMock('react-i18next', () => import('../fixtures/i18n'));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  vi.doMock('@repo/shared/native', async () => ({
    useModal: () => ({ closeModal }),
    ...(await import('../fixtures/theme.mjs')),
    Select,
    InfoNote: note,
    InputInfo: Text,
    ErrorMessage: Text,
    LoadingState: empty,
    EmptyState: empty,
    Modal: container,
    ModalButtons: container,
    Text,
    Button: buttons.Control,
  }));
  const enqueue = vi.fn();
  const move = vi.fn();
  vi.doMock('@/providers/TransferProvider', () => ({ useTransfers: () => ({ enqueue }) }));
  const transfer = { mutateAsync: move };
  vi.doMock('@/hooks/useFileTransfer', () => ({ useFileTransfer: () => ({ transfer }) }));
  vi.doMock('@/components/breadcrumb', () => ({ Breadcrumb: breadcrumb }));
  vi.doMock('@/components/ServerErrors', () => ({ ServerErrors: empty }));
  const { FileMoveCopyModal } = await import('@/components/modals/FileMoveCopy.modal');
  const { GalleryTransferModal } = await import('@/components/gallery/GalleryTransferModal');
  const change = async (action) => {
    await act(action);
    await advance(10);
  };
  return {
    closeModal,
    field,
    buttons,
    findAll,
    move,
    transfer,
    enqueue,
    setShelves,
    shelves,
    client,
    text,
    note,
    breadcrumb,
    change,
    files: (selectedItems, dropTargets) => mountView(createElement(FileMoveCopyModal, { selectedItems, dropTargets })),
    gallery: (onQueued) => mountView(createElement(GalleryTransferModal, { photos: [photo], onQueued })),
    select: (label, value) => change(() => field(label).onValueChange(value)),
    moveHere: () => buttons.press(en.files.moveHere),
    copyHere: () => buttons.press(en.files.copyHere),
  };
}

it.each(['copy', 'move'])('shows progress only on the active %s action', async (action) => {
  const ui = await setup();
  ui.transfer.isPending = true;
  ui.transfer.variables = { action };
  await ui.files(items);
  for (const choice of ['copy', 'move']) {
    const button = ui.buttons.get(en.files[choice + 'Here']);
    expect(button.loading).toBe(choice === action);
    expect(button.disabled).toBe(choice !== action);
  }
  expect(ui.field(en.shelf).disabled).toBe(true);
});

it('offers writable Gallery destinations, rechecks access and queues the selected action once', async () => {
  const ui = await setup();
  const { field, enqueue, shelves } = ui;
  const onQueued = vi.fn();
  await ui.gallery(onQueued);
  expect(ui.text()).toEqual(
    expect.arrayContaining([en.transfers.sources, 'Local', 'Shared (one)', 'image.jpg', en.transfers.destination])
  );
  expect(ui.note.current().children).toBe(en.gallery.transfer.help);
  for (const label of [en.server, en.shelf]) expect(field(label)).toMatchObject({ value: '', error: undefined });
  await ui.moveHere();
  expect(field(en.server).error).toBe(en.transfers.selectServer);
  expect(field(en.shelf).error).toBeUndefined();
  await ui.select(en.server, 's');
  expect(field(en.server).error).toBeUndefined();
  expect(field(en.shelf).options.map((o) => o.value)).toEqual(['s:dest', 's:two']);
  await ui.copyHere();
  expect(field(en.shelf).error).toBe(en.shelves.select);
  await ui.select(en.shelf, 's:dest');
  expect(field(en.shelf).error).toBeUndefined();
  await ui.select(en.server, 'other');
  expect(field(en.shelf).value).toBe('');
  expect(field(en.shelf).options).toMatchObject([{ value: 'other:dest', label: 'Destination' }]);
  await ui.select(en.shelf, 'other:dest');
  expect(field(en.shelf).value).toBe('other:dest');
  await ui.change(() => ui.setShelves([{ ...shelves[0], access: 'read' }, ...shelves.slice(1)]));
  await ui.copyHere();
  expect(ui.text()).toContain(en.gallery.transfer.edit);
  expect(enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(shelves));
  await ui.copyHere();
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: 'gallery',
      action: 'copy',
      target: { serverId: 'other', shelfId: 'dest' },
      items: [{ mediaId: 'media', serverId: 's', shelfId: 'one', name: 'image.jpg', version: 'v' }],
    })
  );
  expect(onQueued).toHaveBeenCalledOnce();
  expect(ui.closeModal).toHaveBeenCalledOnce();
});

it('rechecks source access and clears the dropped folder before validating another server', async () => {
  const ui = await setup();
  const { shelves } = ui;
  await ui.files(items, [{ ...target, serverId: 's' }]);
  expect(ui.text()).toEqual(expect.arrayContaining(['Shared (one)', 'Shared (two)']));
  await ui.change(() => ui.setShelves([shelves[0], { ...shelves[1], access: 'read' }, shelves[2]]));
  await ui.moveHere();
  expect(ui.text()).toContain(en.transfers.readOnly);
  expect(ui.move).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(shelves));

  await ui.select(en.server, 'other');
  expect(ui.field(en.shelf).value).toBe('');
  ui.findAll.mockRejectedValueOnce(new Error('unavailable'));
  await ui.select(en.shelf, 'other:dest');
  expect(ui.findAll).toHaveBeenLastCalledWith(expect.objectContaining({ items: [{ shelfId: 'dest', path: '' }] }));
  await ui.moveHere();
  expect(ui.text()).toContain(en.files.unavailable);
  expect(ui.enqueue).not.toHaveBeenCalled();
});

it('keeps the dropped path for a remote copy and rejects a move from a read-only source', async () => {
  const ui = await setup();
  const { field, shelves, enqueue } = ui;
  const mixed = [items[0], { ...items[0], serverId: 'other', shelfId: 'dest' }];
  await ui.files(mixed, [target]);
  expect(field(en.server).value).toBe('other');
  expect(field(en.shelf).value).toBe('other:dest');
  expect(ui.breadcrumb.current().pathItems).toEqual(['dir']);
  const { children, details } = ui.note.current();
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
  expect(ui.closeModal).toHaveBeenCalledOnce();
});

it('limits ambiguous Home drops to the receiving pane and clears the previous folder on server changes', async () => {
  const ui = await setup();
  const { field } = ui;
  const home = { ...target, path: '' };
  await ui.files([items[0]], [{ ...home, serverId: 's' }, home]);
  expect(field(en.server).value).toBe('s');
  expect(field(en.shelf).value).toBe('s:dest');
  expect(field(en.shelf).options.map((o) => o.value)).toEqual(['s:dest']);
  await ui.select(en.server, 'other');
  expect(field(en.shelf).value).toBe('');
  await ui.moveHere();
  expect(field(en.shelf).error).toBe(en.shelves.select);
  await ui.select(en.shelf, 'other:dest');
  await ui.moveHere();
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'move', target: home }));
});

it('preselects a writable shelf on another server when the file is read-only', async () => {
  const ui = await setup();
  ui.setShelves([{ ...ui.shelves[0], access: 'read' }, ...ui.shelves.slice(1)]);
  const other = ui.client.getQueryData(['shelves', 'other']);
  ui.client.setQueryData(['shelves', 'other'], []);
  await ui.files([items[0]]);
  await ui.change(() => ui.client.setQueryData(['shelves', 'other'], other));
  await advance(10);
  expect(ui.field(en.server).value).toBe('other');
  expect(ui.field(en.shelf).value).toBe('other:dest');
  await ui.moveHere();
  expect(ui.text()).toContain(en.transfers.readOnly);
  expect(ui.enqueue).not.toHaveBeenCalled();
  await ui.copyHere();
  expect(ui.enqueue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ action: 'copy', target: { ...target, path: '' } })
  );
});

it('rejects a stale destination, then queues one move even if another server is refreshing and Move is tapped twice', async () => {
  const ui = await setup();
  await ui.gallery(vi.fn());
  await ui.select(en.server, 's');
  await ui.select(en.shelf, 's:dest');
  await ui.change(() => ui.setShelves(ui.shelves.slice(0, 2)));
  await ui.moveHere();
  expect(ui.field(en.shelf).error).toBe(en.transfers.unavailable);
  expect(ui.enqueue).not.toHaveBeenCalled();
  await ui.change(() => ui.setShelves(ui.shelves));
  const refresh = Promise.withResolvers();
  await ui.change(() => {
    void ui.client.fetchQuery({ queryKey: ['shelves', 'other'], staleTime: 0, queryFn: () => refresh.promise });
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
  await ui.change(() => refresh.resolve([]));
});
