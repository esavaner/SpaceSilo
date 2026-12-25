import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Modal } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Loader } from '../../shared/src/components/loader';
import { BrandMark } from '../../shared/src/components/brand-mark';
import { perch } from '../../shared/src/assets/perch';
import { darkColors, lightColors } from '../../shared/src/config/colors';
import { ThemeModeContext } from '../../shared/src/config/theme';

vi.mock('react-native', async () => ({
  ...(await import('react-native-web')),
  Modal: vi.fn(({ children }) => children),
}));
vi.mock('react-native-svg', () => ({
  default: 'svg',
  Circle: 'circle',
  Defs: 'defs',
  LinearGradient: 'linearGradient',
  Path: 'path',
  Rect: 'rect',
  Stop: 'stop',
}));

it('covers the system bars and exposes a labeled progress bar in the active theme', () => {
  const html = renderToStaticMarkup(
    createElement(
      ThemeModeContext.Provider,
      { value: { colors: darkColors } },
      createElement(Loader, { fullPage: true, accessibilityLabel: 'Loading gallery' })
    )
  );
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Loading gallery"');
  const [modal] = Modal.mock.calls[0];
  expect(modal).toMatchObject({ statusBarTranslucent: true, navigationBarTranslucent: true });
});

it.each([lightColors, darkColors])('layers the orbits and Perch logo over the full-page gradient', (colors) => {
  const html = renderToStaticMarkup(
    createElement(ThemeModeContext.Provider, { value: { colors } }, createElement(Loader, { fullPage: true }))
  );
  expect(html).toContain('<linearGradient');
  expect(html).toContain(colors.surface.gradient.start);
  expect(html).toContain(colors.surface.gradient.end);
  expect(html).toMatch(/<svg[^>]*position:relative[^>]*><circle/);
  for (const radius of [150, 228, 336]) expect(html).toContain(`<circle r="${radius}"`);
  expect(html).toContain(`fill="${lightColors.perch.body}" d="${perch.body}"`);
  expect(html).toContain(`fill="${lightColors.perch.shelf}" d="${perch.shelf}"`);
});

it.each([lightColors, darkColors])('renders the decorative Perch mark in the active palette', (colors) => {
  const html = renderToStaticMarkup(
    createElement(ThemeModeContext.Provider, { value: { colors } }, createElement(BrandMark, { size: 28 }))
  );
  expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  expect(html).toContain(`fill="${lightColors.perch.body}" d="${perch.body}"`);
  for (const fill of Object.values(colors.perch)) expect(html).toContain(`fill="${fill}"`);
});
