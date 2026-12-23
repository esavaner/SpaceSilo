import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Modal, StyleSheet } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Loader } from '../../shared/src/components/loader';
import { darkColors, lightColors } from '../../shared/src/config/colors';
import { ThemeModeContext } from '../../shared/src/config/theme';

vi.mock('react-native', async () => ({
  ...(await import('react-native-web')),
  Modal: vi.fn(({ children }) => children),
}));
vi.mock('../../shared/src/assets/icons', () => ({ Icon: { Orbit: () => null } }));
vi.mock('react-native-svg', () => ({
  default: 'svg',
  Circle: 'circle',
  Defs: 'defs',
  LinearGradient: 'linearGradient',
  Rect: 'rect',
  Stop: 'stop',
}));

it('anchors the loading surface to all four modal edges, including the system bars', () => {
  const html = renderToStaticMarkup(
    createElement(Loader, { fullPage: true, title: 'SpaceSilo', accessibilityLabel: 'Loading gallery' })
  );
  expect(html).toContain('SpaceSilo');
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Loading gallery"');
  const [modal] = Modal.mock.calls[0];
  expect(modal).toMatchObject({ statusBarTranslucent: true, navigationBarTranslucent: true });
  expect(StyleSheet.flatten(modal.children.props.style)).toMatchObject({
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
});

it.each([lightColors, darkColors])('uses the active theme for the full-screen gradient', (colors) => {
  const html = renderToStaticMarkup(
    createElement(ThemeModeContext.Provider, { value: { colors } }, createElement(Loader, { fullPage: true }))
  );
  expect(html).toContain(`stop-color="${colors.surface.gradient.end}"`);
  expect(html).toContain(`stop-color="${colors.surface.gradient.start}"`);
  expect(html).toContain(`stop-color="${colors.primary.active}"`);
});
