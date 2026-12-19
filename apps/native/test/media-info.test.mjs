import { act, createElement } from 'react';
import { en, i18n, t } from './i18n';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { MediaViewerInfo } from '../src/components/media/MediaViewerInfo';

const file = {
  name: 'photo.jpg',
  size: 1024,
  createdAt: new Date(),
  uri: 'photo.jpg',
  md5: 'md5',
  group: { id: 'g', name: 'Trip', access: 'owner', owner: { name: 'Hidden owner' } },
};
const media = {
  id: 'p',
  groupId: 'g',
  groupName: 'Trip',
  access: 'read',
  files: [
    {
      id: 'main',
      originalName: file.name,
      createdAt: file.createdAt,
      isMain: true,
      available: true,
      extension: '.jpg',
      size: 1024,
      hash: 'sha',
      path: 'g/photo.jpg',
    },
    {
      id: 'side',
      originalName: 'photo.xmp',
      createdAt: file.createdAt,
      extension: '.xmp',
      available: true,
      size: 12,
      hash: 'side-hash',
      path: 'g/photo.xmp',
    },
  ],
};
const server = {
  id: 's',
  label: 'Home',
  baseUrl: 'https://hidden.example',
  client: { files: { download: vi.fn() }, photo: { download: vi.fn() } },
};
const view = {};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n }) }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [server] }) }));
vi.mock('@/lib/device-media-library', () => ({ resolveDeviceMediaItemVersionDetails: vi.fn() }));
vi.mock('@/utils/gallery-actions', () => ({}));
vi.mock('@/i18n/translate', () => ({}));
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, ScrollView: ({ children }) => children }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => ({ data: queryKey[0] === 'file-info' ? file : view.media }),
  useQueryClient: () => ({}),
  useMutation: () => ({}),
}));
vi.mock('../src/components/media/ViewerFileActions', () => ({
  ViewerFileActions: (props) => {
    view.actions = props;
    return null;
  },
}));
vi.mock('styled-components/native', () => import('./styled.mjs'));
vi.mock('@repo/shared/native', () => {
  const Text = ({ children }) => {
    view.labels.push(children);
    return null;
  };
  const colors = { surface: {}, primary: {}, text: {}, neutral: {} };
  const Empty = () => null;
  return {
    Text: Object.assign(Text, { H3: Text, L: Text, S: Text, Caption: Text }),
    Icon: {
      FileText: Empty,
      Image: Empty,
      Camera: Empty,
      CalendarDays: Empty,
      Fingerprint: Empty,
      Folder: Empty,
      Info: Empty,
      X: Empty,
    },
    theme: { spacing: {}, radius: {}, borderWeight: {}, colors },
    useThemeColors: () => colors,
    Button: ({ accessibilityLabel }) => {
      if (accessibilityLabel) view.labels.push(accessibilityLabel);
      return null;
    },
    Tabs: (props) => {
      view.tabs = props;
      return null;
    },
    Select: (props) => {
      view.select = props;
      return null;
    },
  };
});

function mountDrawer() {
  const root = createTestRoot();
  const onSelectComponent = vi.fn();
  const render = async (kind, files = media.files, gallery) => {
    view.labels = [];
    view.media = { ...media, files };
    view.actions = view.tabs = view.select = undefined;
    await act(async () =>
      root.render(
        createElement(MediaViewerInfo, {
          key: kind,
          source: { kind, serverId: 's', mediaId: 'p', groupId: 'g', fileUri: file.uri, gallery },
          onSelectComponent,
        })
      )
    );
  };
  return { render, onSelectComponent };
}

it('shows the destination and the separate Personal backup state in photo details', async () => {
  const { render } = mountDrawer();
  await render('media', media.files, { personalStatus: 'in-server-trash' });
  expect(view.labels.join(' ')).toContain('Group Trip Phone Stored in another group Personal backup In server Trash');
});

it('keeps downloads for single files and photos without showing Select', async () => {
  const { render } = mountDrawer();
  for (const kind of ['file', 'media']) {
    await render(kind, [media.files[0]]);
    expect(view.tabs).toBeUndefined();
    expect(view.select).toBeUndefined();
    expect(view.actions.onSelect).toBeUndefined();
    expect(view.actions.media.name).toBe(file.name);
    await view.actions.media.download();
  }
  expect(server.client.files.download).toHaveBeenCalledWith({ groupId: 'g', fileUri: file.uri });
  expect(server.client.photo.download).toHaveBeenCalledWith('p', 'main');
});

it('shares the order and translated labels across drawers and targets the selected component', async () => {
  const { render, onSelectComponent } = mountDrawer();
  for (const kind of ['file', 'media']) {
    await render(kind);
    expect(view.labels.filter((label) => ['Dates', 'Storage', 'Identifiers'].includes(label))).toEqual([
      'Dates',
      'Storage',
      'Identifiers',
    ]);
    expect(view.labels.join(' ')).toContain('Server Home Group Trip Your access');
    expect(view.labels.join(' ')).not.toMatch(/Hidden owner|hidden.example|files\.access\.|gallery\.info\./);
    expect(view.labels).toContain(kind === 'file' ? 'Full access' : 'Read only');
  }
  expect(view.labels).not.toContain('Edit capture date');
  expect(view.labels).not.toContain('Camera settings');
  expect(view.tabs.items.map(({ label }) => label)).toEqual(['Main · JPG', 'Sidecar · XMP']);
  expect(view.tabs.value).toBe('main');
  expect(view.actions.media.name).toBe('photo.jpg');
  await act(async () => view.tabs.onValueChange('side'));
  expect(view.tabs.value).toBe('side');
  view.actions.onSelect();
  await view.actions.media.download();
  expect(onSelectComponent).toHaveBeenCalledWith('side');
  expect(server.client.photo.download).toHaveBeenCalledWith('p', 'side');
  expect(view.labels).toContain('side-hash');
});

it('distinguishes matching sidecar types by filename and hides actions for unavailable files', async () => {
  const { render } = mountDrawer();
  const other = { ...media.files[1], id: 'other', originalName: 'edited.xmp', available: false };
  await render('media', [...media.files, other]);
  expect(view.select.options.map(({ label }) => label)).toEqual([
    'Main · photo.jpg',
    'Sidecar · photo.xmp',
    'Sidecar · edited.xmp',
  ]);
  view.actions = undefined;
  await act(async () => view.select.onValueChange('other'));
  expect(view.select.value).toBe('other');
  expect(view.labels).toContain(en.gallery.info.unavailable);
  expect(view.actions).toBeUndefined();
});
