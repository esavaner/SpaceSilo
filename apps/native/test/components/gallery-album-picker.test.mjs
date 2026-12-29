import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { t } from '../fixtures/i18n';

it('explains unavailable album destinations while keeping the root and valid choices selectable', async () => {
  const root = createTestRoot();
  const empty = vi.fn(() => null);
  const loading = vi.fn(() => null);
  const button = vi.fn(() => null);
  const onValueChange = vi.fn();
  const container = ({ children }) => children;
  vi.doMock('react-native', () => ({ View: container, ScrollView: container }));
  vi.doMock('react-i18next', () => import('../fixtures/i18n'));
  vi.doMock('styled-components/native');
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../fixtures/theme.mjs')),
    EmptyState: empty,
    LoadingState: loading,
    Button: button,
    Text: { S: () => null, M: container, FormLabel: container, Caption: container },
  }));
  const { GalleryAlbumTreePicker } = await import('@/components/gallery/GalleryAlbumTreePicker');
  const render = async (props) => {
    empty.mockClear();
    button.mockClear();
    await root.render(
      createElement(GalleryAlbumTreePicker, {
        albums: [],
        emptyLabel: 'No valid albums',
        onValueChange,
        ...props,
      })
    );
  };
  await render({ loading: true });
  expect(loading.mock.lastCall?.[0].label).toBe(t('albums.loading'));
  expect(empty).not.toHaveBeenCalled();
  await render({});
  expect(empty.mock.lastCall?.[0].description).toBe('No valid albums');
  const albums = [
    { id: 'a', name: 'A', photoCount: 1, subalbumCount: 2 },
    { id: 'b', name: 'B', parentId: 'a' },
  ];
  await render({ albums, disabledAlbumIds: ['a'] });
  expect(empty).toHaveBeenCalledOnce();
  await render({ rootOption: { label: 'No parent', description: 'Top level' }, value: null });
  expect(empty).not.toHaveBeenCalled();
  button.mock.lastCall[0].onPress();
  expect(onValueChange).toHaveBeenLastCalledWith(null);
  await render({ albums, disabledAlbumIds: ['b'] });
  expect(empty).not.toHaveBeenCalled();
  expect(button.mock.calls[0][0].accessibilityHint).toBe('2 albums / 1 photo');
  expect(button.mock.calls[1][0].accessibilityLabel).toContain('A / B');
  expect(button.mock.calls[1][0].disabled).toBe(true);
  button.mock.calls[0][0].onPress();
  expect(onValueChange).toHaveBeenLastCalledWith('a');
  await render({ albums: [...albums, { id: 'c', name: 'C', parentId: 'missing' }], excludedAlbumIds: ['a'] });
  expect(button).toHaveBeenCalledOnce();
  button.mock.lastCall[0].onPress();
  expect(onValueChange).toHaveBeenLastCalledWith('c');
});
