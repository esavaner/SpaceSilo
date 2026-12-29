import { Children, createElement, Fragment } from 'react';
import { vi } from 'vitest';
import { createTestRoot, trackComponent } from './react-root.mjs';
import * as theme from './theme.mjs';

export const Container = ({ children }) => children;

export function setupGalleryPage(platform) {
  const root = createTestRoot(() => vi.resetModules());

  const server = {
    id: 's',
    label: 'Home',
    client: {
      account: { id: 'a', email: 'a@example.test' },
      getAuthHeaders: () => ({}),
      trash: { retention: vi.fn().mockResolvedValue({ days: null }) },
    },
  };
  const servers = [server];
  const photo = {
    id: 'copy',
    serverId: 's',
    type: 'photo',
    shelfId: 'personal',
    shelfName: 'Personal',
    version: 'v1',
    imagePath: '/image',
    previewPath: '/preview',
    createdAt: new Date(1),
  };
  const screen = { focused: true };
  const openModal = vi.fn();
  const openSettings = vi.fn().mockResolvedValue(undefined);
  const buttons = [];
  const rows = [];
  const checks = [];
  const labels = [];
  const captureText = ({ children }) => {
    labels.push(Children.toArray(children).join(''));
    return null;
  };
  const loader = trackComponent();
  const loadingState = trackComponent();
  vi.doMock('react-native', () => ({
    ScrollView: Container,
    View: Container,
    AppState: { addEventListener: () => ({ remove() {} }) },
    Pressable: Container,
    Linking: { openSettings },
    Platform: { OS: platform === 'web' ? 'web' : 'android', isTV: platform === 'tv' },
    BackHandler: { addEventListener: () => ({ remove() {} }) },
    useWindowDimensions: () => ({ width: 390 }),
  }));
  function Button(props) {
    buttons.push(props);
    return null;
  }
  vi.doMock('@repo/shared/native', () => ({
    ...theme,
    Loader: loader,
    LoadingState: loadingState,
    ErrorMessage: captureText,
    Pagination: () => null,
    Checkbox: (props) => {
      checks.push(props);
      return null;
    },
    EmptyState: () => null,
    Select: () => null,
    useModal: () => ({ openModal }),
    Text: Object.assign(() => null, {
      Caption: captureText,
      H3: () => null,
      M: captureText,
      S: captureText,
    }),
    Button,
    IconButton: Button,
    ListRow: ({ title, description }) => createElement(Container, null, title, description),
  }));
  vi.doMock('expo-router', () => ({ useIsFocused: () => screen.focused }));
  vi.doMock('expo-constants', () => ({ default: {} }));
  vi.doMock('react-i18next');
  const menuAction = trackComponent();
  const layout = trackComponent(({ children, options, selection, subheader }) => {
    labels.length = buttons.length = rows.length = checks.length = 0;
    return createElement(Fragment, null, options, subheader, selection?.actions, children);
  });
  vi.doMock('@/components/dropdowns/PageOptions.dropdown', () => ({
    PageOptionsDropdown: Container,
    MenuAction: menuAction,
  }));
  vi.doMock('@/components/ServerErrors', () => ({ ServerErrors: Container }));
  vi.doMock('@/components/base-layout', () => ({ BaseLayout: layout }));
  const grid = trackComponent();
  const viewer = trackComponent();
  vi.doMock('@/components/gallery/GalleryBrowserGrid', () => ({ GalleryGrid: grid }));
  vi.doMock('@/components/media/MediaViewer', () => ({ MediaViewer: viewer }));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  const shelves = [{ id: 'personal', serverId: 's', name: 'Personal', personal: true, access: 'owner' }];
  const loadedShelfServers = new Set();
  vi.doMock('@/hooks/useShelfList', () => ({
    useShelfList: () => ({
      shelves,
      shelvesByKey: new Map(shelves.map((shelf) => [shelf.serverId + ':' + shelf.id, shelf])),
      findShelf: (item) => shelves.find((shelf) => shelf.serverId === item.serverId && shelf.id === item.shelfId),
      loadedShelfServers,
      shelfErrors: [],
      includedShelves: shelves,
      isShelfIncluded: (shelf) => !shelf.excluded,
    }),
    getShelfKey: (shelf) => shelf.serverId + ':' + (shelf.shelfId ?? shelf.id),
    canEditShelf: (shelf) => !!shelf && shelf.access !== 'read',
  }));
  const invalidateQueries = vi.fn();
  const invalidateDeviceMediaMatches = vi.fn().mockResolvedValue([]);
  const toast = { success: vi.fn(), error: vi.fn() };
  vi.doMock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useMutation: () => ({}),
  }));
  vi.doMock('@/lib/device-media-refresh', () => ({ publishDeviceMediaStatuses: vi.fn() }));
  vi.doMock('@/lib/device-media-store', () => ({ invalidateDeviceMediaMatches }));
  vi.doMock('@/i18n/translate', () => ({ tApiErr: () => 'genericError' }));
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  vi.doMock('@/components/modals/Confirm.modal', () => ({ ConfirmModal: Container }));
  vi.doMock('@/components/modals/UploadPicker.modal', () => ({}));
  vi.doMock('@/api/_client', () => ({ ClientStatus: { ERROR: 'error' } }));
  return {
    action: (label) =>
      menuAction.all().find((item) => item.label === label) ??
      buttons.find(({ children }) => Children.toArray(children).includes(label)),
    grid: grid.current,
    layout: layout.current,
    viewer,
    photo,
    buttons,
    rows,
    checks,
    shelves,
    invalidateDeviceMediaMatches,
    invalidateQueries,
    loadedShelfServers,
    labels,
    loader,
    loadingState,
    openModal,
    openSettings,
    root,
    screen,
    server,
    servers,
    toast,
  };
}
