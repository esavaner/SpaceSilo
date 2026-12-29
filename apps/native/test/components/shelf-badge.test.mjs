import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';

it('labels a compact color marker and keeps shelf choices readable without one', async () => {
  const root = createTestRoot();
  const view = vi.fn(({ children }) => children);
  const text = vi.fn(() => null);
  vi.doMock('styled-components/native', () => ({ default: { View: () => view } }));
  vi.doMock('@/components/layout', () => ({ Row: ({ children }) => children }));
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../fixtures/theme.mjs')),
    Text: { Caption: text, S: text },
  }));
  const { ShelfBadge, shelfOption } = await import('@/components/ShelfBadge');
  const shelf = { name: 'Family', color: '#198754' };
  const personal = { ...shelf, name: 'Personal', personal: true };

  await root.render(createElement(ShelfBadge, { shelf, compact: true }));
  const views = view.mock.calls.map(([props]) => props);
  expect(views).toContainEqual(expect.objectContaining({ accessibilityLabel: shelf.name }));
  expect(views).toContainEqual(expect.objectContaining({ 'aria-hidden': true }));
  expect(text).not.toHaveBeenCalled();

  view.mockClear();
  await root.render(createElement(ShelfBadge, { shelf: personal, compact: true }));
  await root.render(createElement(ShelfBadge, { shelf: { name: 'No color' }, compact: true }));
  expect(view).not.toHaveBeenCalled();
  expect(text).not.toHaveBeenCalled();

  await root.render(shelfOption(personal, 'id', personal.name).content);
  expect(view).not.toHaveBeenCalled();
  expect(text.mock.lastCall[0].children).toBe('Personal');
});
