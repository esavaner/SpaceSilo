import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

it('shows just a wrapped dot in compact mode and keeps shelf choices readable without a dot', async () => {
  const root = createTestRoot();
  const view = vi.fn(({ children }) => children);
  const text = vi.fn(() => null);
  vi.doMock('styled-components/native', () => ({ default: { View: () => view } }));
  vi.doMock('../src/components/layout', () => ({ Row: ({ children }) => children }));
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('./theme.mjs')),
    Text: { Caption: text, S: text },
  }));
  const { ShelfBadge, shelfOption } = await import('../src/components/ShelfBadge');
  const shelf = { name: 'Family', color: '#198754' };
  const personal = { ...shelf, name: 'Personal', personal: true };

  await act(() => root.render(createElement(ShelfBadge, { shelf, compact: true })));
  expect(view.mock.calls[0][0].accessibilityLabel).toBe(shelf.name);
  expect(view.mock.lastCall[0].$color).toBe(shelf.color);
  expect(text).not.toHaveBeenCalled();

  view.mockClear();
  await act(() => root.render(createElement(ShelfBadge, { shelf: personal, compact: true })));
  await act(() => root.render(createElement(ShelfBadge, { shelf: { name: 'No color' }, compact: true })));
  expect(view).not.toHaveBeenCalled();
  expect(text).not.toHaveBeenCalled();

  await act(() => root.render(shelfOption(personal, 'id', personal.name).content));
  expect(view).not.toHaveBeenCalled();
  expect(text.mock.lastCall[0].children).toBe('Personal');
});
