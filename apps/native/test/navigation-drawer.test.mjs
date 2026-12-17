import { act, createContext, createElement, Fragment, useContext, useState } from 'react';
import { createTestRoot } from './react-root.mjs';
import { expect, it, vi } from 'vitest';

it('maps detail pages to their parent and limits platform-specific destinations', async () => {
  vi.stubGlobal('__DEV__', false);
  vi.doMock('@repo/shared/native', () => ({ Icon: {} }));
  const { activeRoute, primaryRoutes, managementRoutes, isTvRoute } = await import('../src/constants/routes');
  expect(activeRoute('/group/abc')).toBe('groups');
  expect(activeRoute('/connections/abc')).toBe('connections');
  expect(activeRoute('/groups-extra')).toBeUndefined();
  expect(primaryRoutes).toEqual(['gallery', 'files', 'notes', 'groups']);
  expect(managementRoutes(false)).toEqual(['notifications', 'trash', 'backups', 'settings']);
  expect(managementRoutes(true)).toContain('sync');
  expect(managementRoutes(true)).toContain('notifications');
  expect(isTvRoute('/notifications')).toBe(false);
  expect(isTvRoute('/connections/abc')).toBe(true);
  expect(isTvRoute('/files')).toBe(false);
  vi.resetModules();
});

it('keeps the native tab tree stable and opens the overlay once while photos and sync progress update', async () => {
  const root = createTestRoot();

  const Sync = createContext(null);
  let unread = 0;
  const navigate = vi.fn();
  const tabs = vi.fn();
  vi.stubGlobal('__DEV__', true);
  let button;
  const items = new Map();
  const routeIcon = vi.fn(() => null);
  const statusIcons = { Unplug: vi.fn(() => null), Ban: vi.fn(() => null), LogIn: vi.fn(() => null) };
  const visibility = vi.fn(() => null);
  const Container = ({ children }) => children;
  const styled = (component) => () => component;
  styled.View = styled(Container);
  styled.ScrollView = styled(Container);
  let drawer, badge, publishPhoto, publishProgress;
  styled.Pressable = styled((props) => {
    if (props.accessibilityLabel) items.set(props.accessibilityLabel, props);
    if (props.accessibilityLabel === 'nav.more') button = props;
    return props.children;
  });
  vi.doMock('styled-components/native', () => ({ default: styled }));
  vi.doMock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24 }) }));
  vi.doMock('react-native', () => ({
    Platform: { OS: 'android' },
    KeyboardAvoidingView: Container,
    ScrollView: Container,
    View: Container,
    useWindowDimensions: () => ({ width: 390, height: 840 }),
  }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native', () => ({
    useModal: () => ({}),
    theme: {
      breakpointNumbers: { md: 768 },
      colors: { surface: {}, neutral: {}, tertiary: {}, text: {}, primary: {} },
      spacing: {},
      radius: {},
      borderWeight: {},
      zIndex: {},
    },
    useThemeColors: () => ({ text: {}, primary: {}, error: { default: 'red' }, warning: { default: 'amber' } }),
    Text: new Proxy(() => null, { get: (target, key) => target[key] ?? (() => null) }),
    Icon: new Proxy(statusIcons, { get: (target, key) => target[key] ?? routeIcon }),
    Switch: visibility,
    outlineOffset: () => '',
    Button: () => null,
    Badge: ({ children }) => {
      badge = children;
      return null;
    },
    SideDrawer: (props) => {
      drawer = props;
      return createElement(Fragment, null, props.children, props.open && props.panel);
    },
  }));
  vi.doMock('@/constants/routes', () => vi.importActual('../src/constants/routes'));
  vi.doMock('@/components/page-refresh', () => ({ usePageRefresh: () => ({}) }));
  vi.doMock('@/api/_client', () => vi.importActual('../src/api/_client'));
  const { ClientStatus } = await import('../src/api/_client');
  const allServers = [
    { id: 'a', label: 'Home', client: { status: ClientStatus.ERROR } },
    { id: 'b', label: 'Work', client: { status: ClientStatus.LOGGED_IN, serverDisabled: true } },
    { id: 'c', label: 'Family', client: { status: ClientStatus.LOGGED_OUT } },
    { id: 'd', label: 'NAS', client: { status: ClientStatus.LOGGED_IN } },
  ];
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ allServers }) }));
  vi.doMock('@/providers/DeviceMediaSyncProvider', () => ({ useDeviceMediaSync: () => useContext(Sync) }));
  vi.doMock('@/hooks/useNotifications', () => ({
    useNotifications: () => ({ unread }),
  }));
  vi.doMock('@/components/general/server-logo', () => ({ ServerLogo: () => null }));
  vi.doMock('@repo/shared/native/toast', () => ({}));
  vi.doMock('@/utils/drawer-navigation', () => vi.importActual('../src/utils/drawer-navigation'));
  vi.doMock('@/components/navigation', () => vi.importActual('../src/components/navigation'));
  vi.doMock('expo-router', () => ({
    router: { navigate },
    usePathname: () => '/gallery',
    useIsFocused: () => true,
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
    return createElement(BaseLayout, { title: 'Gallery' }, createElement(Photo, { count }));
  }
  const Photo = vi.fn(() => null);
  function Progress({ children }) {
    const [status, setStatus] = useState('running');
    publishProgress = setStatus;
    return createElement(Sync.Provider, { value: { profile: { enabled: true }, runtime: { status } } }, children);
  }

  await act(async () => root.render(createElement(Progress, null, createElement(Layout))));
  expect(drawer.open).toBe(false);
  expect([...items.keys()]).toEqual(['nav.gallery', 'nav.files', 'nav.notes', 'nav.groups', 'nav.more']);
  expect(items.get('nav.gallery').accessibilityState.selected).toBe(true);
  await act(async () => items.get('nav.notes').onPress());
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/notes');
  navigate.mockClear();
  await act(async () => publishPhoto(1));
  expect(Photo.mock.lastCall[0].count).toBe(1);
  await act(async () => button.onPress());
  expect(drawer.open).toBe(true);
  expect(button.accessibilityState.expanded).toBe(true);
  expect(badge).toBe('sync.nav.running');
  expect(items.has('Home, connections.status.offline')).toBe(true);
  expect(statusIcons.Unplug.mock.lastCall[0].color).toBe('red');
  expect(statusIcons.Ban.mock.lastCall[0].color).toBe('red');
  expect(statusIcons.LogIn.mock.lastCall[0].color).toBe('amber');
  expect(visibility).toHaveBeenCalledOnce();
  const iconRenders = routeIcon.mock.calls.length;
  await act(async () => publishProgress('waiting'));
  expect(badge).toBe('sync.nav.waiting');
  badge = undefined;
  await act(async () => publishProgress('idle'));
  expect(badge).toBeUndefined();
  expect(routeIcon).toHaveBeenCalledTimes(iconRenders);
  // A second press delivered before the native overlay covers the button must not close it.
  await act(async () => button.onPress());
  expect(drawer.open).toBe(true);
  await act(async () => items.get('nav.sync').onPress());
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/sync');
  expect(drawer.open).toBe(false);
  unread = 2;
  await act(async () => button.onPress());
  expect(badge).toBe(2);
  expect(items.has('nav.notifications, 2 notifications.unread')).toBe(true);
  await act(async () => publishPhoto(2));
  expect(Photo.mock.lastCall[0].count).toBe(2);
  expect(drawer.open).toBe(true);
  await act(async () => drawer.onClose());
  expect(button.accessibilityState.expanded).toBe(false);
  expect(tabs).toHaveBeenCalledOnce();
});
