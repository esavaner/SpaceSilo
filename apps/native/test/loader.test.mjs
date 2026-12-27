import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Modal } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Loader } from '../../shared/src/components/loader';
import { BrandMark } from '../../shared/src/components/brand-mark';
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

it.each([lightColors, darkColors])('covers system bars with a themed, labeled progress bar', (colors) => {
  using error = vi.spyOn(console, 'error');
  const html = renderToStaticMarkup(
    createElement(
      ThemeModeContext.Provider,
      { value: { colors } },
      createElement(Loader, { fullPage: true, accessibilityLabel: 'Loading gallery' })
    )
  );
  expect(error).not.toHaveBeenCalled();
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Loading gallery"');
  const [modal] = Modal.mock.lastCall;
  expect(modal).toMatchObject({ statusBarTranslucent: true, navigationBarTranslucent: true });
  expect(html).toContain(colors.surface.gradient.start);
  expect(html).toContain(colors.surface.gradient.end);
  expect(html).toContain(`fill="${lightColors.perch.shelf}"`);
});

it.each([lightColors, darkColors])('renders the decorative Perch mark in the active palette', (colors) => {
  const html = renderToStaticMarkup(
    createElement(ThemeModeContext.Provider, { value: { colors } }, createElement(BrandMark, { size: 28 }))
  );
  expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  for (const fill of Object.values(colors.perch)) expect(html).toContain(`fill="${fill}"`);
});
