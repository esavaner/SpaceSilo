import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Image, Modal } from 'react-native';
import '../fixtures/styled-web.mjs';
import { expect, it, vi } from 'vitest';
import perch from '../../../shared/src/assets/brand/perch.png';
import { Loader } from '../../../shared/src/components/loader';
import { BrandMark } from '../../../shared/src/components/brand-mark';
import { darkColors, lightColors } from '../../../shared/src/config/colors';
import { ThemeModeContext } from '../../../shared/src/config/theme';

vi.mock('react-native', async () => {
  const web = await import('react-native-web');
  return {
    ...web,
    Image: vi.fn((props) => createElement(web.Image, props)),
    Modal: vi.fn(({ children }) => children),
  };
});
vi.mock('expo-blur', () => ({ BlurTargetView: 'div' }));
vi.mock('react-native-svg', () => ({
  default: 'svg',
  Circle: 'circle',
  Defs: 'defs',
  LinearGradient: 'linearGradient',
  Rect: 'rect',
  Stop: 'stop',
}));

it.each([
  ['light', lightColors],
  ['dark', darkColors],
])('covers system bars with a labeled progress bar in %s mode', (_, colors) => {
  using error = vi.spyOn(console, 'error');
  const loader = createElement(Loader, { fullPage: true, accessibilityLabel: 'Loading gallery' });
  const tree = createElement(ThemeModeContext.Provider, { value: { colors } }, loader);
  const html = renderToStaticMarkup(tree);
  expect(error).not.toHaveBeenCalled();
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Loading gallery"');
  const [modal] = Modal.mock.lastCall;
  expect(modal).toMatchObject({ statusBarTranslucent: true, navigationBarTranslucent: true });
  // Android can cache percentage-based rect bounds before the modal expands under the system bars.
  expect(html).toContain('viewBox="0 0 1 1"');
  expect(html).toContain('preserveAspectRatio="none"');
  expect(html).toContain('<rect width="1" height="1"');
  expect(html).toContain(colors.surface.gradient.start);
  expect(html).toContain(colors.surface.gradient.end);
  expect(Image.mock.lastCall[0].source).toBe(perch);
});

it('renders the decorative Perch image without a theme provider', () => {
  const html = renderToStaticMarkup(createElement(BrandMark, { size: 28 }));
  expect(html).toContain('aria-hidden="true"');
  expect(Image.mock.lastCall[0]).toMatchObject({ source: perch, style: { width: 28, height: 28 } });
});
