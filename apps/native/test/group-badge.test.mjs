import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

it('shows just a wrapped dot in compact mode and keeps group choices readable without a dot', async () => {
  const root = createTestRoot();
  const view = vi.fn(({ children }) => children);
  const text = vi.fn(() => null);
  vi.doMock('styled-components/native', () => ({ default: { View: () => view } }));
  vi.doMock('../src/components/layout', () => ({ Row: ({ children }) => children }));
  vi.doMock('@repo/shared/native', () => ({
    theme: { spacing: {}, radius: {}, colors: { surface: {}, text: {} } },
    Text: { Caption: text, S: text },
  }));
  const { GroupBadge, groupOption } = await import('../src/components/GroupBadge');
  const group = { name: 'Family', color: '#198754' };
  const personal = { ...group, name: 'Personal', personal: true };

  await act(() => root.render(createElement(GroupBadge, { group, compact: true })));
  expect(view).toHaveBeenCalledTimes(2);
  expect(view.mock.lastCall[0].$color).toBe(group.color);
  expect(text).not.toHaveBeenCalled();

  view.mockClear();
  await act(() => root.render(createElement(GroupBadge, { group: personal, compact: true })));
  await act(() => root.render(createElement(GroupBadge, { group: { name: 'No color' }, compact: true })));
  expect(view).not.toHaveBeenCalled();
  expect(text).not.toHaveBeenCalled();

  await act(() => root.render(groupOption(personal, 'id', personal.name).content));
  expect(view).not.toHaveBeenCalled();
  expect(text.mock.lastCall[0].children).toBe('Personal');

  await act(() => root.render(createElement(GroupBadge, { group })));
  expect(text.mock.lastCall[0].children).toBe('Family');
});
