import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { ArchiveButton } from '../src/components/ArchiveButton';
import { FileOptionsDropdown } from '../src/components/dropdowns/FileOptions.dropdown';

const platform = vi.hoisted(() => ({ OS: 'web' }));
const files = {
  download: vi.fn(async () => new Response('contents')),
  archive: vi.fn(async () => new Response('zip bytes')),
};
const share = vi.fn();
const write = vi.fn();
const view = {};
const item = { serverId: 's', groupId: 'g', name: 'one.txt', uri: 'dir/one.txt' };

vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn() } }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: ({ mutationFn }) => ({
    mutate: (target) => {
      view.pending = mutationFn(target);
    },
  }),
}));
vi.mock('@/providers/ServerProvider', () => ({
  useServerContext: () => ({ servers: [{ id: 's', client: { files } }] }),
}));
vi.mock('@repo/shared/native', () => ({
  Icon: { Download: vi.fn(), Share: vi.fn(), Info: vi.fn() },
  useModal: () => ({}),
  Text: {
    S: ({ children }) => {
      view.hint = children;
      return null;
    },
  },
  theme: { colors: { text: {} } },
  Button: (props) => {
    view.button = props;
    return null;
  },
}));
vi.mock('../src/components/dropdowns/PageOptions.dropdown', () => ({
  MenuAction: (props) => {
    view.button = props;
    return null;
  },
}));
vi.mock('styled-components/native', () => ({ default: (component) => () => component }));
vi.mock('../src/components/modals/FileRename.modal', () => ({}));
vi.mock('../src/components/modals/FileRemove.modal', () => ({}));
vi.mock('../src/components/modals/FileMoveCopy.modal', () => ({}));
vi.mock('../src/components/drawers/FileInfo.drawer', () => ({ FileInfoDrawer: () => null }));
vi.mock('../src/components/dropdowns/ItemActions.dropdown', () => ({
  ItemActionsDropdown: ({ items }) => {
    view.menu = items;
    return null;
  },
}));
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: share }));
vi.mock('expo-file-system', () => ({
  Paths: { cache: 'cache' },
  Directory: class {
    create() {}
  },
  File: class {
    constructor(_dir, name) {
      this.uri = 'cache/' + name;
    }
    create() {}
    writableStream() {
      return new WritableStream({ write });
    }
  },
}));

it('downloads a file or a folder ZIP from the read-only dropdown on web', async () => {
  platform.OS = 'web';
  const root = createTestRoot();
  const link = { click: vi.fn(), remove: vi.fn(), style: {} };
  vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } });
  for (const isDirectory of [false, true]) {
    const file = isDirectory ? { ...item, name: 'dir', uri: 'dir', isDirectory } : item;
    act(() => root.render(createElement(FileOptionsDropdown, { file, canEdit: false })));
    expect(view.menu.map((entry) => entry.label)).toEqual(['info', isDirectory ? 'downloadZip' : 'download']);
    view.menu[1].onPress();
    await view.pending;
    expect(link.download).toBe(isDirectory ? 'dir.zip' : 'one.txt');
  }
  expect(link.click).toHaveBeenCalledTimes(2);
  expect(files.download).toHaveBeenCalledWith({ groupId: 'g', fileUri: item.uri });
  expect(files.archive).toHaveBeenCalledWith({ groupId: 'g', source: 'files', items: ['dir'] });
});

it('streams ZIPs to the web save picker and skips the request when cancelled', async () => {
  platform.OS = 'web';
  const root = createTestRoot();
  const output = vi.fn();
  window.showSaveFilePicker = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
    .mockResolvedValueOnce({ createWritable: () => new WritableStream({ write: output }) });
  act(() => root.render(createElement(ArchiveButton, { closeAndRun: (run) => run(), source: 'files', items: [item] })));
  files.archive.mockClear();
  view.button.onPress();
  await view.pending;
  expect(files.archive).not.toHaveBeenCalled();
  view.button.onPress();
  await view.pending;
  expect(window.showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: 'files.zip' });
  expect(output.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
});

it.each(['files', 'gallery'])('shares a streamed %s ZIP and blocks mixed groups or servers', async (source) => {
  platform.OS = 'android';
  const root = createTestRoot();
  const first = { ...item, id: '1' };
  const second = { ...item, uri: 'dir/two.txt', id: '2' };
  const render = (other) =>
    act(() =>
      root.render(createElement(ArchiveButton, { closeAndRun: (run) => run(), source, items: [first, other] }))
    );
  render(second);
  expect(view.button.disabled).toBe(false);
  view.button.onPress();
  await view.pending;
  expect(files.archive).toHaveBeenLastCalledWith({
    groupId: 'g',
    source,
    items: source === 'files' ? [first.uri, second.uri] : ['1', '2'],
  });
  expect(write.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
  expect(share).toHaveBeenLastCalledWith(
    source === 'files' ? 'cache/files.zip' : 'cache/photos.zip',
    expect.objectContaining({ mimeType: 'application/zip' })
  );
  for (const other of [
    { ...second, groupId: 'other' },
    { ...second, serverId: 'other' },
  ]) {
    render(other);
    expect(view.button.disabled).toBe(true);
    expect(view.hint).toBe('downloadOneGroup');
  }
});
