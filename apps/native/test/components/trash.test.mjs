import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { setupGalleryPage } from '../fixtures/gallery-page.mjs';

async function setupTrash() {
  const page = setupGalleryPage('web');
  let photos = [];
  vi.doMock('styled-components/native');
  vi.doMock('@/components/FileList', () => ({}));
  vi.doMock('@/hooks/useFileSelection', () => ({ useTrashRowSelection: () => null }));
  vi.doMock('@/components/modals/NoteDetails.modal', () => ({}));
  vi.doMock('@/hooks/useTrashSection', () => ({
    useTrashSection: (section) => ({
      section,
      items: section === 'photos' ? photos : [],
      total: section === 'photos' ? photos.length : 0,
      counts: [],
      errors: [],
    }),
  }));
  const { default: TrashPage } = await import('@/app/(tabs)/trash');
  const show = (...entries) => {
    photos = entries.map((gallery) => ({ ...gallery, gallery, kind: gallery.type, deletedAt: new Date(2026, 11, 25) }));
    return page.root.render(createElement(TrashPage));
  };
  return { ...page, show };
}

it('groups by deletion day and previews only photos, even with repeated IDs across servers and albums', async () => {
  const { photo, grid, shelves, server, servers, show, viewer } = await setupTrash();
  servers.push({ ...server, id: 'work' });
  shelves.push({ ...shelves[0], serverId: 'work' });
  const album = { ...photo, type: 'album', name: 'Trips' };
  const work = { ...photo, serverId: 'work', capturedAt: new Date(2024, 4, 1) };
  show(album, photo, work);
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
  const { action, photo, grid, shelves, labels, show } = await setupTrash();
  shelves.push({ id: 'family', name: 'Family', serverId: 's', color: '#123456', access: 'edit' });
  show(photo);
  expect(grid().showSourceMarks).toBe(false);
  expect(labels).toEqual(['HP', 'Home / Personal']);
  show(photo, { ...photo, id: 'other', shelfId: 'family', shelfName: 'Family' });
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
