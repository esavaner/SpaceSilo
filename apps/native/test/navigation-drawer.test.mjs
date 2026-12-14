import { act, createContext, createElement, Fragment, useContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

it('keeps the native tab tree stable and opens the overlay once while photos and sync progress update', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  const Sync = createContext(null);
  const navigate = vi.fn();
  const tabs = vi.fn();
  let button;
  const routeIcon = vi.fn(() => null);
  const Container = ({ children }) => children;
  const styled = (component) => () => component;
  styled.View = styled(Container);
  styled.ScrollView = styled(Container);
  let drawer, select, badge, publishPhoto, publishProgress;
  styled.Pressable = styled(({ children, onPress, accessibilityState }) => {
    if (accessibilityState?.selected === false) select = onPress;
    return children;
  });
  vi.doMock('styled-components/native', () => ({ default: styled }));
  vi.doMock('react-native', () => ({
    Platform: { OS: 'android' },
    ScrollView: Container,
    View: Container,
    useWindowDimensions: () => ({ width: 390 }),
  }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native', () => ({
    theme: {
      breakpointNumbers: { md: 768 },
      colors: { surface: {}, neutral: {}, tertiary: {} },
      spacing: {},
      radius: {},
      borderWeight: {},
      zIndex: {},
    },
    useThemeColors: () => ({ text: {}, primary: {} }),
    Text: () => null,
    Icon: { X: () => null, Menu: () => null },
    outlineOffset: () => '',
    Button: (props) => {
      button = props;
      return null;
    },
    Badge: ({ children }) => {
      badge = children;
      return null;
    },
    SideDrawer: (props) => {
      drawer = props;
      return createElement(Fragment, null, props.children, props.open && props.panel);
    },
  }));
  vi.doMock('@/constants/routes', () => ({
    routes: { gallery: 'gallery', sync: 'sync' },
    visibleRoutes: () => ['gallery', 'sync'],
    routeHref: (route) => '/' + route,
    routeIcons: { gallery: routeIcon, sync: routeIcon },
    routeLabels: {},
  }));
  vi.doMock('@/components/page-refresh', () => ({ usePageRefresh: () => ({}) }));
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ allServers: [] }) }));
  vi.doMock('@/providers/DeviceMediaSyncProvider', () => ({ useDeviceMediaSync: () => useContext(Sync) }));
  for (const name of ['@/api/_client', '@/constants/server-icons', '@repo/shared/native/toast'])
    vi.doMock(name, () => ({}));
  vi.doMock('@/utils/drawer-navigation', () => vi.importActual('../src/utils/drawer-navigation'));
  vi.doMock('@/components/navigation', () => vi.importActual('../src/components/navigation'));
  vi.doMock('expo-router', () => ({
    router: { navigate },
    usePathname: () => '/gallery',
    Tabs: () => {
      tabs();
      return createElement(Photos);
    },
  }));
  const { BaseLayout } = await import('../src/components/base-layout');
  const Layout = (await import('../src/app/(tabs)/_layout')).default;
  function Photos() {
    const [count, setCount] = useState(0);
    publishPhoto = setCount;
    return createElement(BaseLayout, null, createElement(Photo, { count }));
  }
  const Photo = vi.fn(() => null);
  function Progress({ children }) {
    const [status, setStatus] = useState('running');
    publishProgress = setStatus;
    return createElement(Sync.Provider, { value: { profile: { enabled: true }, runtime: { status } } }, children);
  }

  await act(async () => root.render(createElement(Progress, null, createElement(Layout))));
  expect(drawer.open).toBe(false);
  await act(async () => publishPhoto(1));
  expect(Photo.mock.lastCall[0].count).toBe(1);
  await act(async () => button.onPress());
  expect(drawer.open).toBe(true);
  expect(button.accessibilityState.expanded).toBe(true);
  expect(badge).toBe('deviceMedia.sync.navigation.running');
  await act(async () => publishProgress('waiting'));
  expect(badge).toBe('deviceMedia.sync.navigation.waiting');
  badge = undefined;
  await act(async () => publishProgress('idle'));
  expect(badge).toBeUndefined();
  expect(routeIcon).toHaveBeenCalledTimes(2);
  // A second press delivered before the native overlay covers the button must not close it.
  await act(async () => button.onPress());
  expect(drawer.open).toBe(true);
  await act(async () => select());
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/sync');
  expect(drawer.open).toBe(false);
  await act(async () => button.onPress());
  await act(async () => publishPhoto(2));
  expect(Photo.mock.lastCall[0].count).toBe(2);
  expect(drawer.open).toBe(true);
  await act(async () => drawer.onClose());
  expect(button.accessibilityState.expanded).toBe(false);
  expect(tabs).toHaveBeenCalledOnce();
});
