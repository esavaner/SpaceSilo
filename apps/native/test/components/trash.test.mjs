import { act, createElement, useImperativeHandle } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { setupGalleryPage } from '../fixtures/gallery-page.mjs';
import { advance, stubDragEvents } from '../fixtures/react-root.mjs';

async function setupTrash() {
  const gallery = setupGalleryPage('web');
  const { rows } = gallery;
  const styled = (Component) => () => Component;
  styled.View = () =>
    function View({ ref, children }) {
      const top = rows.length * 50;
      useImperativeHandle(ref, () => ({ getBoundingClientRect: () => ({ top, bottom: top + 50, height: 50 }) }));
      return children;
    };
  styled.Pressable = () => (props) => {
    if (props.onPointerDown || props.accessibilityRole === 'button') rows.push(props);
    return props.children;
  };
  vi.doMock('styled-components/native', () => ({ default: styled, css: () => '' }));
  const items = { photos: [], files: [], notes: [] };
  vi.doMock('react-native-gesture-handler', () => ({}));
  vi.doMock('expo-localization', () => ({}));
  vi.doMock('@/components/dropdowns/FileOptions.dropdown', () => ({}));
  vi.doMock('@/components/modals/FileName.modal', () => ({}));
  vi.doMock('@/components/modals/NoteDetails.modal', () => ({ TrashedNoteDetailsModal: () => null }));
  vi.doMock('@/hooks/useTrashSection', () => ({
    useTrashSection: (section) => ({
      section,
      items: items[section],
      total: items[section].length,
      pagination: { currentPage: 0 },
      counts: [],
      errors: [],
    }),
  }));
  const { default: TrashPage } = await import('@/app/(tabs)/trash');
  const show = () => gallery.root.render(createElement(TrashPage));
  return { ...gallery, items, show };
}

it('keeps Trash file names separate from their folders and leaves slashes in note titles', async () => {
  const { items, labels, show } = await setupTrash();
  const entry = { serverId: 's', shelfId: 'personal', deletedAt: new Date(2026, 11, 25, 16, 30) };
  items.files.push(
    { ...entry, id: '1', kind: 'file', name: 'work/taxes/report.pdf', size: 1024 },
    { ...entry, id: '2', kind: 'file', name: 'archive', isDirectory: true }
  );
  items.notes.push({ ...entry, id: '3', kind: 'note', name: 'Ideas / plans' });
  show();
  expect(labels).toEqual([
    'report.pdf',
    'Personal',
    '/work/taxes',
    '1.0 KB · 25 Dec 2026',
    'archive',
    'Personal',
    '/',
    '25 Dec 2026',
    'Ideas / plans',
    'Personal',
    '25 Dec 2026',
  ]);
});

it('previews files and notes, sweeps only editable rows and restores one item without clearing the others', async () => {
  const { buttons, checks, shelves, items, layout, openModal, rows, server, show, viewer } = await setupTrash();
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  stubDragEvents();
  server.client.trash.change = vi.fn(async () => ({ count: 1 }));
  shelves.push({ id: 'shared', serverId: 's', name: 'Shared', access: 'read' });
  const file = {
    serverId: 's',
    shelfId: 'personal',
    deletedAt: new Date(),
    kind: 'file',
    id: 'a',
    name: 'work/a.html',
  };
  items.files.push(file, { ...file, id: 'b', shelfId: 'shared' }, { ...file, id: 'c', isDirectory: true });
  const note = { ...file, kind: 'note', name: 'Plans' };
  items.notes.push(note, { ...note, id: 'd', name: 'Shopping' });
  show();
  const viewport = {
    scrollTop: 0,
    scrollHeight: 300,
    getBoundingClientRect: () => ({ top: 0, bottom: 300, height: 300 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
  };
  layout().scrollerRef.current = { getNativeScrollRef: () => viewport };
  const restores = () => buttons.filter((button) => button.accessibilityLabel === 'trash.restoreItem');
  expect(checks).toHaveLength(5);
  expect(checks[1].disabled).toBe(true);
  expect(restores()).toHaveLength(4);
  const click = (index) => act(() => rows[index].onPress({ nativeEvent: { detail: 1 } }));
  click(1);
  expect(viewer.current()).toMatchObject({
    index: 1,
    items: [
      { fileUri: file.name, trashId: 'a' },
      { fileUri: file.name, trashId: 'b' },
    ],
  });
  act(() => viewer.current().onClose());
  click(3);
  expect(openModal.mock.lastCall[0].props.noteId).toBe('a');

  const sweep = async (start, end) => {
    const pointer = { isPrimary: true, button: 0, buttons: 1, pointerId: 1, clientX: 20, clientY: start * 50 + 25 };
    rows[start].onPointerDown({ nativeEvent: pointer });
    await advance(330);
    act(() => {
      for (const type of ['pointermove', 'pointerup'])
        window.dispatchEvent(Object.assign(new Event(type), pointer, { clientY: end * 50 + 25 }));
    });
    click(start);
  };
  await sweep(0, 4);
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, false, false]);
  await sweep(4, 3);
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, true, true]);
  const restore = { action: 'restore', ids: ['a'], shelfIds: ['personal'] };
  await act(async () => restores()[2].onPress());
  expect(server.client.trash.change).toHaveBeenCalledExactlyOnceWith({ ...restore, kind: 'note' });
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, false, true]);
  await act(async () => restores()[0].onPress());
  expect(server.client.trash.change).toHaveBeenLastCalledWith({ ...restore, kind: 'file' });
  expect(checks.map((check) => check.checked)).toEqual([false, false, true, false, true]);
});

it('groups by deletion day and previews only photos, even with repeated IDs across servers and albums', async () => {
  const { photo, grid, shelves, items, server, servers, show, viewer } = await setupTrash();
  servers.push({ ...server, id: 'work' });
  shelves.push({ ...shelves[0], serverId: 'work' });
  const album = { ...photo, type: 'album', name: 'Trips' };
  const work = { ...photo, serverId: 'work', capturedAt: new Date(2024, 4, 1) };
  for (const gallery of [album, photo, work]) {
    items.photos.push({ ...gallery, gallery, kind: gallery.type, deletedAt: new Date(2026, 11, 25) });
  }
  show();
  expect(grid().galleryGroups).toHaveLength(1);
  act(() => grid().onSelectPhoto('work:copy'));
  expect(viewer.current()).toMatchObject({
    index: 1,
    items: [
      { kind: 'media', serverId: 's', mediaId: 'copy', gallery: { id: 'copy' } },
      { serverId: 'work', mediaId: 'copy', gallery: { capturedAt: work.capturedAt } },
    ],
  });
});

it('uses Gallery shelf labels and marks for the current page of Trash photos', async () => {
  const { action, photo, grid, shelves, items, labels, show } = await setupTrash();
  shelves.push({ id: 'family', name: 'Family', serverId: 's', color: '#123456', access: 'edit' });
  const addPhoto = (gallery) => {
    items.photos.push({ ...gallery, gallery, kind: 'photo', deletedAt: new Date(2) });
    show();
  };
  addPhoto(photo);
  expect(grid().showSourceMarks).toBe(false);
  expect(labels).toEqual(['HP', 'Home / Personal']);
  addPhoto({ ...photo, id: 'other', shelfId: 'family', shelfName: 'Family' });
  expect(grid().showSourceMarks).toBe(true);
  expect(grid().sources.get('s:family')).toMatchObject({ mark: 'HF', shelf: { color: '#123456' } });
  expect(labels).toEqual(['HP', 'Home / Personal', 'HF', 'Home / Family']);
  const [personal, family] = grid().galleryGroups[0].items;
  act(() => grid().onToggleItemSelection(personal));
  act(() => grid().onToggleItemSelection(personal, 'add'));
  expect(grid().selectedItemKeys.has('s:copy')).toBe(true);
  expect(action('trash.delete').disabled).toBe(false);
  act(() => grid().onToggleItemSelection(family));
  expect(action('trash.delete').disabled).toBe(true);
  expect(action('trash.restoreSelected').disabled).toBe(false);
});
