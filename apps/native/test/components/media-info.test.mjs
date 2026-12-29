import { act, createElement } from 'react';
import { en } from '../fixtures/i18n';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { MediaViewerInfo } from '@/components/media/MediaViewerInfo';

const file = {
  name: 'photo.jpg',
  size: 1024,
  createdAt: new Date(),
  uri: 'photo.jpg',
  md5: 'md5',
  shelf: { id: 'g', name: 'Trip', access: 'owner', owner: { name: 'Hidden owner' } },
};
const main = { id: 'main', originalName: file.name, isMain: true, available: true, extension: '.jpg' };
const server = {
  id: 's',
  label: 'Home',
  baseUrl: 'https://hidden.example',
  client: { files: { download: vi.fn() }, photo: { download: vi.fn() } },
};
const view = {};
function capture(key) {
  return (props) => {
    view[key] = props;
    return null;
  };
}
vi.mock('react-i18next', () => import('../fixtures/i18n'));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [server] }) }));
vi.mock('@/lib/device-media-library', () => ({ resolveDeviceMediaItemVersionDetails: vi.fn() }));
vi.mock('@/i18n/translate', () => ({}));
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, ScrollView: ({ children }) => children }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => ({ data: queryKey[0] === 'file-info' ? file : view.media }),
  useQueryClient: () => ({}),
  useMutation: () => ({}),
}));
vi.mock('@/components/media/ViewerFileActions', () => ({ ViewerFileActions: capture('actions') }));
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => {
  const Text = ({ children }) => {
    view.labels.push(children);
    return null;
  };
  return {
    Text: Object.assign(Text, { H3: Text, L: Text, S: Text, Caption: Text }),
    ...(await import('../fixtures/theme.mjs')),
    IconButton: ({ accessibilityLabel }) => {
      if (accessibilityLabel) view.labels.push(accessibilityLabel);
      return null;
    },
    Tabs: capture('tabs'),
    Select: capture('select'),
  };
});

function mountDrawer() {
  const root = createTestRoot();
  return async (kind, { files = [main], gallery } = {}) => {
    view.labels = [];
    view.media = { id: 'p', shelfId: 'g', shelfName: 'Trip', access: 'read', capturedAt: file.createdAt, files };
    view.actions = view.tabs = view.select = undefined;
    await root.render(
      createElement(MediaViewerInfo, {
        key: kind,
        source: { kind, serverId: 's', mediaId: 'p', shelfId: 'g', fileUri: file.uri, gallery },
        onSelectComponent: vi.fn(),
      })
    );
  };
}

it('shows the destination and the separate Personal backup state in photo details', async () => {
  const render = mountDrawer();
  await render('media', { gallery: { personalStatus: 'in-server-trash' } });
  expect(view.labels.join(' ')).toContain('Shelf Trip Phone Stored on another shelf Personal backup In server Trash');
});

it('shows access and downloads for single files and photos without exposing private details', async () => {
  const render = mountDrawer();
  for (const kind of ['file', 'media']) {
    await render(kind);
    expect(view.labels.join(' ')).toContain('Server Home Shelf Trip Your access');
    expect(view.labels.join(' ')).not.toMatch(/Hidden owner|hidden.example|files\.access\.|gallery\.info\./);
    expect(view.labels).toContain(kind === 'file' ? 'Full access' : 'Read only');
    expect(view.labels).not.toContain('Edit capture date');
    expect(view.labels).not.toContain('Camera settings');
    expect(view.tabs).toBeUndefined();
    expect(view.select).toBeUndefined();
    expect(view.actions.onSelect).toBeUndefined();
    expect(view.actions.media.name).toBe(file.name);
    await view.actions.media.download();
  }
  expect(server.client.files.download).toHaveBeenCalledWith({ shelfId: 'g', fileUri: file.uri });
  expect(server.client.photo.download).toHaveBeenCalledWith('p', 'main');
});

it('distinguishes matching sidecar types by filename and hides actions for unavailable files', async () => {
  const render = mountDrawer();
  const sidecar = { id: 'side', originalName: 'photo.xmp', extension: '.xmp', available: true };
  const other = { ...sidecar, id: 'other', originalName: 'edited.xmp', available: false };
  await render('media', { files: [main, sidecar, other] });
  expect(view.select.options.map(({ label }) => label)).toEqual([
    'Main · photo.jpg',
    'Related file · photo.xmp',
    'Related file · edited.xmp',
  ]);
  view.actions = undefined;
  await act(async () => view.select.onValueChange('other'));
  expect(view.select.value).toBe('other');
  expect(view.labels).toContain(en.gallery.info.unavailable);
  expect(view.actions).toBeUndefined();
});
