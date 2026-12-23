import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { useCardGrid } from '../src/components/layout';

vi.mock('styled-components/native', () => import('./styled.mjs'));
vi.mock('@repo/shared/native', async () => {
  const { theme } = await import('./theme.mjs');
  return { theme: { ...theme, spacing: { 300: '12px' } }, Text: {} };
});

it('fits cards to the available pane as the drawer, scrollbar and screen size change', async () => {
  const root = createTestRoot();
  let grid;
  function Probe() {
    grid = useCardGrid(300);
    return null;
  }
  await act(() => root.render(createElement(Probe)));
  const measure = async (width) => {
    await act(() => grid.onLayout({ nativeEvent: { layout: { width } } }));
    return grid.cardWidth;
  };
  expect(await measure(288)).toBe('100%');
  expect(await measure(612)).toBe(300);
  expect(await measure(924)).toBe(300);
  expect(await measure(923.5)).toBe(455);
  expect(await measure(664)).toBe(326);
  expect(await measure(390)).toBe('100%');
});
