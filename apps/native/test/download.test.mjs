import { act, createElement } from 'react';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { transferChunkSize } from '@repo/shared/common';
import { toast } from '@repo/shared/native/toast';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { stubNativeModule } from './native-module.mjs';
import { createTestRoot } from './react-root.mjs';
import { ArchiveButton } from '../src/components/ArchiveButton';
import { FileOptionsDropdown } from '../src/components/dropdowns/FileOptions.dropdown';
import { ViewerFileActions } from '../src/components/media/ViewerFileActions';
import { useDownload } from '../src/hooks/useDownload';
import { galleryArchive } from '../src/utils/gallery-archive';

const platform = vi.hoisted(() => ({ OS: 'web' }));
const files = {
  download: vi.fn(async () => new Response('contents')),
  archive: vi.fn(async () => new Response('zip bytes')),
};
const share = vi.fn();
const alert = vi.hoisted(() => vi.fn());
const copy = vi.fn();
const removeDirectory = vi.fn();
const write = vi.fn();
const view = {};
const item = { serverId: 's', groupId: 'g', name: 'one.txt', uri: 'dir/one.txt' };

vi.mock('react-native', () => ({ Platform: platform, Alert: { alert } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('../src/components/layout', () => ({}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@repo/shared/native/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: ({ mutationFn, onError }) => ({
    mutate: (target) => {
      view.pending = mutationFn(target).catch(onError);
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
const fileSystem = {
  Paths: { cache: 'cache' },
  Directory: class {
    create() {}
    delete = removeDirectory;
  },
  File: class {
    constructor(_dir, name) {
      this.uri = name ? 'cache/' + name : _dir;
    }
    copy(destination) {
      return copy(this.uri, destination.uri);
    }
    create() {}
    writableStream() {
      return new WritableStream({ write });
    }
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  onTestFinished(stubNativeModule('expo-sharing', { isAvailableAsync: async () => true, shareAsync: share }));
  onTestFinished(stubNativeModule('expo-file-system', fileSystem));
});

it.each([
  ['android', 'content://media/external/images/media/42', 'cache/camera.jpg'],
  ['ios', 'file:///camera.jpg', 'file:///camera.jpg'],
])(
  'shares the %s device original without a download and allows retry after dismissal',
  async (os, localUri, sharedUri) => {
    platform.OS = os;
    const root = createTestRoot();
    const media = {
      name: 'camera.jpg',
      mimeType: 'image/jpeg',
      localUri,
      download: vi.fn(),
    };
    act(() => root.render(createElement(ViewerFileActions, { media, iconOnly: true })));
    for (let attempt = 1; attempt <= 2; attempt++) {
      view.button.onPress();
      await view.pending;
      expect(share).toHaveBeenCalledTimes(attempt);
      expect(share).toHaveBeenLastCalledWith(sharedUri, { mimeType: 'image/jpeg', dialogTitle: 'saveShare' });
    }
    if (os === 'android') expect(copy).toHaveBeenLastCalledWith(localUri, sharedUri);
    else expect(copy).not.toHaveBeenCalled();
    expect(media.download).not.toHaveBeenCalled();
  }
);

it('shows a native error over the photo viewer and shares the streamed original on retry', async () => {
  platform.OS = 'android';
  const root = createTestRoot();
  const bytes = new Uint8Array([255, 216, 255, 217]);
  const download = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(bytes));
  const media = { name: 'original.jpg', mimeType: 'image/jpeg', download };
  act(() => root.render(createElement(ViewerFileActions, { media, iconOnly: true })));
  view.button.onPress();
  await view.pending;
  expect(removeDirectory).toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('saveShare', 'viewer.downloadFailed');
  view.button.onPress();
  await view.pending;
  expect(write.mock.lastCall[0]).toEqual(bytes);
  expect(share).toHaveBeenCalledWith('cache/original.jpg', { mimeType: 'image/jpeg', dialogTitle: 'saveShare' });
});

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
  act(() => root.render(createElement(ArchiveButton, { closeAndRun: (run) => run(), items: [item] })));
  files.archive.mockClear();
  view.button.onPress();
  await view.pending;
  expect(files.archive).not.toHaveBeenCalled();
  view.button.onPress();
  await view.pending;
  expect(window.showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: 'files.zip' });
  expect(output.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
});

it('shares a streamed Files ZIP and blocks mixed groups or servers', async () => {
  platform.OS = 'android';
  const root = createTestRoot();
  const first = { ...item, id: '1' };
  const second = { ...item, uri: 'dir/two.txt', id: '2' };
  const render = (other) =>
    act(() => root.render(createElement(ArchiveButton, { closeAndRun: (run) => run(), items: [first, other] })));
  render(second);
  expect(view.button.disabled).toBe(false);
  view.button.onPress();
  await view.pending;
  expect(files.archive).toHaveBeenLastCalledWith({
    groupId: 'g',
    source: 'files',
    items: [first.uri, second.uri],
  });
  expect(write.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
  expect(share).toHaveBeenLastCalledWith('cache/files.zip', expect.objectContaining({ mimeType: 'application/zip' }));
  for (const other of [
    { ...second, groupId: 'other' },
    { ...second, serverId: 'other' },
  ]) {
    render(other);
    expect(view.button.disabled).toBe(true);
    expect(view.hint).toBe('downloadOneGroup');
  }
});

function galleryDownload(os) {
  platform.OS = os;
  const root = createTestRoot();
  function Download() {
    view.download = useDownload();
    return null;
  }
  act(() => root.render(createElement(Download)));
  const abort = vi.fn();
  const close = vi.fn();
  window.showSaveFilePicker = vi.fn(async () => ({
    createWritable: () => new WritableStream({ write, close, abort }),
  }));
  const selected = [
    ['a', 'g'],
    ['b', 'g'],
    ['a', 'other'],
  ].map(([serverId, groupId]) => {
    const photo = { serverId, groupId, baseUrl: serverId, accountId: serverId, id: 'same' };
    return { label: 'Home / Family', group: { access: 'read' }, items: [photo, photo] };
  });
  const data = { ag: Buffer.from('one'), bg: Buffer.alloc(transferChunkSize + 1, 42), aother: Buffer.from('three') };
  const servers = ['a', 'b'].map((id) => {
    const archiveOriginals = vi.fn(async ({ groupId }) => {
      const bytes = data[id + groupId];
      return [
        {
          mediaId: 'same',
          fileId: 'main',
          name: id === 'b' ? 'IMG.jpg' : 'img.jpg',
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      ];
    });
    const readArchiveChunk = vi.fn(async ({ groupId, offset }) => {
      const bytes = data[id + groupId].subarray(offset, offset + transferChunkSize);
      return new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } });
    });
    return { id, baseUrl: id, client: { account: { id }, files: { ...files, archiveOriginals, readArchiveChunk } } };
  });
  const save = (sources = selected) => {
    view.download.mutate(galleryArchive(sources, servers));
    return view.pending;
  };
  return { selected, servers, data, save, abort, close, second: servers[1].client.files };
}

it('preserves the single-source Gallery ZIP on mobile', async () => {
  const { selected, save } = galleryDownload('android');
  await save([selected[0]]);
  expect(files.archive).toHaveBeenCalledWith(
    { groupId: 'g', source: 'gallery', items: ['same'] },
    expect.any(AbortSignal)
  );
  expect(share).toHaveBeenCalledWith('cache/photos.zip', expect.objectContaining({ mimeType: 'application/zip' }));
});

it.each(['android', 'web'])(
  'writes one verified %s ZIP across read-only sources with identical labels and IDs',
  async (os) => {
    const { save, close, data, second } = galleryDownload(os);
    await save();
    expect(second.archiveOriginals).toHaveBeenCalledWith({ groupId: 'g', items: ['same'] }, expect.any(AbortSignal));
    expect(second.readArchiveChunk.mock.calls.map(([dto]) => dto.offset)).toEqual([0, transferChunkSize]);
    const entries = unzipSync(Buffer.concat(write.mock.calls.map(([bytes]) => bytes)));
    expect(Object.keys(entries)).toEqual(['img.jpg', 'IMG (1).jpg', 'img (2).jpg']);
    for (const [i, bytes] of Object.values(entries).entries()) {
      expect(Buffer.from(bytes).equals(Object.values(data)[i])).toBe(true);
    }
    if (os === 'web') {
      expect(close).toHaveBeenCalledOnce();
      expect(toast.success).toHaveBeenCalledOnce();
    } else expect(share).toHaveBeenCalledOnce();
  }
);

it.each(['android', 'web'])(
  'aborts incomplete %s output on denied access, then retries the same selection',
  async (os) => {
    const { save, abort, close, second } = galleryDownload(os);
    second.readArchiveChunk.mockRejectedValueOnce(new Error('access revoked'));
    await save();
    expect(write).toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    if (os === 'web') {
      expect(toast.error).toHaveBeenCalledWith('gallery.archive.failed');
      expect(abort).toHaveBeenCalledOnce();
    } else {
      expect(alert).toHaveBeenCalledWith('saveShare', 'gallery.archive.failed');
      expect(removeDirectory).toHaveBeenCalledOnce();
    }
    await save();
    expect(os === 'web' ? close : share).toHaveBeenCalledOnce();
  }
);

it.each(['android', 'web'])('cancels the in-flight source and discards the partial %s ZIP', async (os) => {
  const { save, abort, close, second } = galleryDownload(os);
  second.readArchiveChunk.mockImplementationOnce(
    (_dto, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('canceled'))))
  );
  const pending = save();
  await vi.waitFor(() => expect(second.readArchiveChunk).toHaveBeenCalled());
  view.download.cancel();
  await pending;
  expect(os === 'web' ? abort : removeDirectory).toHaveBeenCalledOnce();
  expect(share).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});

it.each(['changed account', 'missing ID', 'unsafe name', 'truncated chunk', 'wrong hash'])(
  'discards the ZIP on failure (%s)',
  async (problem) => {
    const { save, second, servers, abort, close } = galleryDownload('web');
    if (problem === 'changed account') servers[1].client.account = { id: 'another' };
    if (problem === 'missing ID') second.archiveOriginals.mockResolvedValueOnce([]);
    if (problem === 'unsafe name')
      second.archiveOriginals.mockResolvedValueOnce([
        { mediaId: 'same', fileId: 'main', name: '../photo.jpg', size: 12 },
      ]);
    if (problem === 'truncated chunk')
      second.readArchiveChunk.mockResolvedValueOnce(
        new Response('cut', { headers: { 'Content-Length': String(transferChunkSize) } })
      );
    if (problem === 'wrong hash')
      second.readArchiveChunk.mockResolvedValueOnce(
        new Response(Buffer.alloc(transferChunkSize), { headers: { 'Content-Length': String(transferChunkSize) } })
      );
    await save();
    expect(abort).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('gallery.archive.failed');
    if (problem === 'changed account') expect(second.archiveOriginals).not.toHaveBeenCalled();
    if (problem === 'unsafe name') expect(second.readArchiveChunk).not.toHaveBeenCalled();
    if (problem === 'wrong hash') expect(second.readArchiveChunk).toHaveBeenCalledTimes(2);
  }
);

it('cleans up a failed browser staging file without starting a download', async () => {
  const { save, second } = galleryDownload('web');
  window.showSaveFilePicker = undefined;
  const removeEntry = vi.fn(async () => {});
  const getFile = vi.fn();
  const getFileHandle = vi.fn(async () => ({ getFile, createWritable: () => new WritableStream({ write }) }));
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => ({ getFileHandle, removeEntry }) } });
  second.readArchiveChunk.mockRejectedValueOnce(new Error('interrupted'));
  await save();
  expect(write).toHaveBeenCalled();
  expect(removeEntry).toHaveBeenCalledWith(getFileHandle.mock.calls[0][0]);
  expect(getFile).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
});
