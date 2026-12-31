import { act, createContext, createElement, Fragment, useContext, useState } from 'react';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { expect, it, vi } from 'vitest';

it('maps detail pages to their parent and limits platform-specific destinations', async () => {
  vi.stubGlobal('__DEV__', false);
  vi.doMock('@repo/shared/native', () => ({ Icon: {} }));
  const { activeRoute, managementRoutes, isTvRoute, routes } = await import('@/constants/routes');
  const { i18n } = await import('../fixtures/i18n');
  for (const route of routes) expect(i18n.exists(`nav.${route}`), route).toBe(true);
  expect(activeRoute('/shelf/abc')).toBe('sharing');
  expect(activeRoute('/connections/abc')).toBe('connections');
  expect(activeRoute('/sharing-extra')).toBeUndefined();
  expect(managementRoutes(false)).not.toContain('sync');
  expect(managementRoutes(true)).toContain('sync');
  expect(isTvRoute('/notifications')).toBe(false);
  expect(isTvRoute('/connections')).toBe(true);
  expect(isTvRoute('/connections/abc')).toBe(false);
  expect(isTvRoute('/files')).toBe(false);
  vi.resetModules();
});

it('preserves the current tab and keeps the drawer open while photos and sync progress update', async () => {
  const root = createTestRoot();

  const Sync = createContext(null);
  let pathname = '/gallery';
  let unread = 0;
  const navigate = vi.fn();
  vi.stubGlobal('__DEV__', true);
  let button;
  const items = new Map();
  const setServerVisible = vi.fn(async () => {});
  const visibility = vi.fn(() => null);
  const Container = ({ children }) => children;
  const styled = (component) => () => component;
  styled.View = styled(Container);
  styled.ScrollView = styled(Container);
  let drawer, badge, publishPhoto, publishProgress;
  styled.Pressable = styled((props) => {
    if (props.accessibilityLabel) items.set(props.accessibilityLabel, props);
    if (props.accessibilityLabel?.startsWith('nav.more')) button = props;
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
  vi.doMock('react-i18next');
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../../../shared/src/components/tv-focus.tsx')),
    useModal: () => ({}),
    ...(await import('../fixtures/theme.mjs')),
    Text: Object.assign(() => null, { Caption: () => null, L: () => null, Label: () => null }),
    Switch: visibility,
    IconButton: () => null,
    Badge: ({ children }) => {
      badge = children;
      return null;
    },
    SideDrawer: (props) => {
      drawer = props;
      return createElement(Fragment, null, props.children, props.open && props.panel);
    },
  }));
  vi.doMock('@/components/page-refresh', () => ({ usePageRefresh: () => ({}) }));
  const { ClientStatus } = await import('@/api/_client');
  const allServers = [
    { id: 'a', label: 'Home', client: { status: ClientStatus.ERROR } },
    { id: 'b', label: 'Work', client: { status: ClientStatus.LOGGED_IN, serverDisabled: true } },
    { id: 'c', label: 'Family', client: { status: ClientStatus.LOGGED_OUT } },
    { id: 'd', label: 'NAS', client: { status: ClientStatus.LOGGED_IN } },
  ];
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ allServers, defaultServer: allServers[1], setServerVisible }),
  }));
  vi.doMock('@/providers/DeviceMediaSyncProvider', () => ({ useDeviceMediaSync: () => useContext(Sync) }));
  vi.doMock('@/hooks/useNotifications', () => ({
    useNotifications: () => ({ unread }),
  }));
  vi.doMock('@repo/shared/native/toast', () => ({}));
  vi.doMock('expo-router', () => ({
    router: { navigate },
    usePathname: () => pathname,
    useIsFocused: () => true,
    Tabs: () => createElement(Photos),
  }));
  const { BaseLayout } = await import('@/components/base-layout');
  const Layout = (await import('@/app/(tabs)/_layout')).default;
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

  await root.render(createElement(Progress, null, createElement(Layout)));
  expect(drawer.open).toBe(false);
  expect([...items.keys()]).toEqual(['nav.gallery', 'nav.files', 'nav.notes', 'nav.sharing', 'nav.more']);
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
  expect([...items.keys()].filter((label) => label.includes('connections.status.'))).toEqual([
    'nav.defaultServer, connections.status.disabled',
    'Family, connections.status.signedOut',
    'Home, connections.status.offline',
    'NAS, connections.status.online',
  ]);
  expect(visibility).toHaveBeenCalledOnce();
  expect(visibility.mock.lastCall[0].checked).toBe(true);
  await act(async () => visibility.mock.lastCall[0].onValueChange(false));
  expect(setServerVisible).toHaveBeenCalledExactlyOnceWith('d', false);
  await act(async () => publishProgress('waiting'));
  expect(badge).toBe('sync.nav.waiting');
  badge = undefined;
  await act(async () => publishProgress('idle'));
  expect(badge).toBeUndefined();
  expect(drawer.open).toBe(true);
  expect(Photo.mock.lastCall[0].count).toBe(1);
  // A second press delivered before the native overlay covers the button must not close it.
  await act(async () => button.onPress());
  expect(drawer.open).toBe(true);
  await act(async () => items.get('nav.sync').onPress());
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/sync');
  expect(drawer.open).toBe(false);
  pathname = '/connections/d';
  unread = 2;
  await act(async () => button.onPress());
  expect(items.get('nav.connections').accessibilityState.selected).toBe(false);
  expect(items.get('NAS, connections.status.online').accessibilityState.selected).toBe(true);
  expect(items.get('NAS, connections.status.online')['aria-selected']).toBe(true);
  expect(items.get('Home, connections.status.offline').accessibilityState.selected).toBe(false);
  expect(button.accessibilityState.selected).toBe(true);
  expect(badge).toBe(2);
  expect(items.has('nav.notifications, 2 notifications.unread')).toBe(true);
  await act(async () => publishPhoto(2));
  expect(Photo.mock.lastCall[0].count).toBe(2);
  expect(drawer.open).toBe(true);
  await act(async () => drawer.onClose());
  expect(button.accessibilityState.expanded).toBe(false);
  pathname = '/connections';
  await act(async () => button.onPress());
  expect(items.get('nav.connections').accessibilityState.selected).toBe(true);
  expect(items.get('NAS, connections.status.online').accessibilityState.selected).toBe(false);
  expect(Photo.mock.lastCall[0].count).toBe(2);
});
