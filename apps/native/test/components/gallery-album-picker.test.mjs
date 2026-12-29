import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { t } from '../fixtures/i18n';

it('explains unavailable album destinations while keeping the root and valid choices selectable', async () => {
  const root = createTestRoot();
  const empty = vi.fn(() => null);
  const loading = vi.fn(() => null);
  const choices = [];
  const choice = (name) => choices.find(({ accessibilityLabel }) => accessibilityLabel.startsWith(name));
  const onValueChange = vi.fn();
  const container = ({ children }) => children;
  vi.doMock('react-native', () => ({ View: container, ScrollView: container }));
  vi.doMock('react-i18next', () => import('../fixtures/i18n'));
  vi.doMock('styled-components/native');
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../fixtures/theme.mjs')),
    EmptyState: empty,
    LoadingState: loading,
    Button: (props) => {
      choices.push(props);
      return null;
    },
    Text: { S: () => null, M: container, FormLabel: container, Caption: container },
  }));
  const { GalleryAlbumTreePicker } = await import('@/components/gallery/GalleryAlbumTreePicker');
  const render = async (props) => {
    empty.mockClear();
    choices.length = 0;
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
    { id: 'a', name: 'Family', photoCount: 1, subalbumCount: 2 },
    { id: 'b', name: 'Beach', parentId: 'a' },
  ];
  await render({ albums, disabledAlbumIds: ['a'] });
  expect(empty.mock.lastCall[0].description).toBe('No valid albums');
  expect(choices).toHaveLength(0);
  await render({ rootOption: { label: 'No parent', description: 'Top level' }, value: null });
  expect(empty).not.toHaveBeenCalled();
  const rootChoice = choice('No parent');
  expect(rootChoice.disabled).toBe(false);
  rootChoice.onPress();
  expect(onValueChange).toHaveBeenLastCalledWith(null);
  await render({ albums, disabledAlbumIds: ['b'] });
  expect(empty).not.toHaveBeenCalled();
  const parent = choice('Family');
  expect(parent).toMatchObject({ accessibilityHint: '2 albums / 1 photo', disabled: false });
  expect(choice('Beach')).toMatchObject({
    accessibilityLabel: expect.stringContaining('Family / Beach'),
    disabled: true,
  });
  parent.onPress();
  expect(onValueChange).toHaveBeenLastCalledWith('a');
  await render({ albums: [...albums, { id: 'c', name: 'Travel', parentId: 'missing' }], excludedAlbumIds: ['a'] });
  expect(choices).toHaveLength(1);
  choice('Travel').onPress();
  expect(onValueChange).toHaveBeenLastCalledWith('c');
});
