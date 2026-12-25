import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Modal } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Loader } from '../../shared/src/components/loader';
import { darkColors } from '../../shared/src/config/colors';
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
  expect(html).toContain(darkColors.surface.gradient.start);
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Loading gallery"');
  const [modal] = Modal.mock.calls[0];
  expect(modal).toMatchObject({ statusBarTranslucent: true, navigationBarTranslucent: true });
});

it('keeps the orbits above the absolutely positioned gradient on web', () => {
  const html = renderToStaticMarkup(createElement(Loader, { fullPage: true }));
  const orbits = html.match(/<svg[^>]*><circle/)?.[0];
  expect(orbits).toContain('position:relative');
});
