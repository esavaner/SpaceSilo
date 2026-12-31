import { createElement } from 'react';
import { hash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { transferChunkSize } from '@repo/shared/common';
import { toast } from '@repo/shared/native/toast';
import { beforeEach, expect, it, vi } from 'vitest';
import { stubNativeModule } from '../fixtures/native-module.mjs';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { ArchiveButton } from '@/components/ArchiveButton';
import { ViewerFileActions } from '@/components/media/ViewerFileActions';
import { useDownload } from '@/hooks/useDownload';
import { galleryArchive } from '@/utils/gallery-archive';

const platform = vi.hoisted(() => ({ OS: 'web' }));
const files = { archive: vi.fn(async () => new Response('zip bytes')) };
const share = vi.fn();
const alert = vi.hoisted(() => vi.fn());
const copy = vi.fn();
const removeDirectory = vi.fn();
const write = vi.fn();
const closeFile = vi.fn();
const view = {};
const item = { serverId: 's', shelfId: 'g', uri: 'dir/one.txt' };

vi.mock('react-native', () => ({ Platform: platform, Alert: { alert } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('react-i18next');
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
vi.mock('@repo/shared/native', async () => ({
  Text: { S: () => null },
  ...(await import('../fixtures/theme.mjs')),
  Button: captureButton,
  IconButton: captureButton,
}));
vi.mock('@/components/dropdowns/PageOptions.dropdown', () => ({
  MenuAction: captureButton,
}));
vi.mock('styled-components/native');

const fileSystem = {
  Paths: { cache: 'cache' },
  FileMode: { WriteOnly: 'write' },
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
    open() {
      // Capture the bytes when written. The stream can reuse its buffer afterwards.
      return { writeBytes: (bytes) => write(bytes.slice()), close: closeFile };
    }
  },
};

function captureButton(props) {
  view.button = props;
  return null;
}

function press() {
  view.button.onPress();
  return view.pending;
}

beforeEach(() => {
  vi.clearAllMocks();
  stubNativeModule('expo-sharing', { isAvailableAsync: async () => true, shareAsync: share });
  stubNativeModule('expo-file-system', fileSystem);
});

it.each([
  ['android', 'content://media/external/images/media/42', 'cache/camera.jpg'],
  ['ios', 'file:///camera.jpg', 'file:///camera.jpg'],
])(
  'shares the %s device original without a download and allows retry after dismissal',
  async (os, localUri, sharedUri) => {
    platform.OS = os;
    const media = {
      name: 'camera.jpg',
      mimeType: 'image/jpeg',
      localUri,
      download: vi.fn(),
    };
    createTestRoot().render(createElement(ViewerFileActions, { media, iconOnly: true }));
    for (let attempt = 1; attempt <= 2; attempt++) {
      await press();
      expect(share).toHaveBeenCalledTimes(attempt);
      expect(share).toHaveBeenLastCalledWith(sharedUri, { mimeType: 'image/jpeg', dialogTitle: 'downloads.saveShare' });
    }
    if (os === 'android') expect(copy).toHaveBeenLastCalledWith(localUri, sharedUri);
    else expect(copy).not.toHaveBeenCalled();
    expect(media.download).not.toHaveBeenCalled();
  }
);

it('shows a native error over the photo viewer and shares the streamed original on retry', async () => {
  platform.OS = 'android';
  const bytes = new Uint8Array([255, 216, 255, 217]);
  const download = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(bytes));
  const media = { name: 'original.jpg', mimeType: 'image/jpeg', download };
  createTestRoot().render(createElement(ViewerFileActions, { media, iconOnly: true }));
  await press();
  expect(removeDirectory).toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('downloads.saveShare', 'viewer.downloadFailed');
  await press();
  expect(write.mock.lastCall[0]).toEqual(bytes);
  expect(share).toHaveBeenCalledWith('cache/original.jpg', {
    mimeType: 'image/jpeg',
    dialogTitle: 'downloads.saveShare',
  });
});

it('batches small native writes and preserves large chunks and the final partial buffer', async () => {
  platform.OS = 'android';
  const chunks = [
    ...Array.from({ length: 40 }, (_, i) => new Uint8Array(8192).fill(i)),
    new Uint8Array(256 * 1024).fill(42),
    new Uint8Array([9, 8, 7]),
  ];
  const download = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      })
    );
  const media = { name: 'movie.mp4', mimeType: 'video/mp4', download };
  createTestRoot().render(createElement(ViewerFileActions, { media, iconOnly: true }));
  await press();
  expect(write.mock.calls.length).toBeLessThan(10);
  expect(Buffer.concat(write.mock.calls.map(([bytes]) => bytes)).equals(Buffer.concat(chunks))).toBe(true);
  expect(closeFile).toHaveBeenCalledOnce();
  expect(share).toHaveBeenCalledOnce();
});

it('closes the native file and discards the download if flushing the last bytes fails', async () => {
  platform.OS = 'android';
  write.mockRejectedValueOnce(new Error('disk full'));
  const media = { name: 'small.txt', mimeType: 'text/plain', download: async () => new Response('tail') };
  createTestRoot().render(createElement(ViewerFileActions, { media, iconOnly: true }));
  await press();
  expect(closeFile).toHaveBeenCalledOnce();
  expect(removeDirectory).toHaveBeenCalledOnce();
  expect(share).not.toHaveBeenCalled();
});

it('streams ZIPs to the web save picker and skips the request when cancelled', async () => {
  platform.OS = 'web';
  const root = createTestRoot();
  const output = vi.fn();
  window.showSaveFilePicker = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
    .mockResolvedValueOnce({ createWritable: () => new WritableStream({ write: output }) });
  root.render(createElement(ArchiveButton, { items: [item] }));
  await press();
  expect(files.archive).not.toHaveBeenCalled();
  await press();
  expect(window.showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: 'files.zip' });
  expect(output.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
});

it('shares a streamed Files ZIP and blocks mixed shelves or servers', async () => {
  platform.OS = 'android';
  const root = createTestRoot();
  const first = { ...item, id: '1' };
  const second = { ...item, uri: 'dir/two.txt', id: '2' };
  const render = (other) => root.render(createElement(ArchiveButton, { items: [first, other] }));
  render(second);
  expect(view.button.disabled).toBe(false);
  await press();
  expect(files.archive).toHaveBeenLastCalledWith({
    shelfId: 'g',
    source: 'files',
    items: [first.uri, second.uri],
  });
  expect(write.mock.lastCall[0]).toEqual(new TextEncoder().encode('zip bytes'));
  expect(share).toHaveBeenLastCalledWith('cache/files.zip', expect.objectContaining({ mimeType: 'application/zip' }));
  for (const other of [
    { ...second, shelfId: 'other' },
    { ...second, serverId: 'other' },
  ]) {
    render(other);
    expect(view.button.disabled).toBe(true);
    expect(view.button.hint).toBe('downloads.oneShelf');
  }
});

async function galleryDownload(os) {
  platform.OS = os;
  await createTestRoot().renderHook(() => {
    view.download = useDownload();
  })();
  const abort = vi.fn();
  const close = vi.fn();
  window.showSaveFilePicker = vi.fn(async () => ({
    createWritable: () => new WritableStream({ write, close, abort }),
  }));
  const selected = [
    ['a', 'g'],
    ['b', 'g'],
    ['a', 'other'],
  ].map(([serverId, shelfId]) => {
    const photo = { serverId, shelfId, baseUrl: serverId, accountId: serverId, id: 'same' };
    return { label: 'Home / Family', shelf: { access: 'read' }, items: [photo, photo] };
  });
  const data = { ag: Buffer.from('one'), bg: Buffer.alloc(transferChunkSize + 1, 42), aother: Buffer.from('three') };
  const servers = ['a', 'b'].map((id) => {
    const archiveOriginals = vi.fn(async ({ shelfId }) => {
      const bytes = data[id + shelfId];
      return [
        {
          mediaId: 'same',
          fileId: 'main',
          name: id === 'b' ? 'IMG.jpg' : 'img.jpg',
          size: bytes.length,
          sha256: hash('sha256', bytes),
        },
      ];
    });
    const readArchiveChunk = vi.fn(async ({ shelfId, offset }) => {
      const bytes = data[id + shelfId].subarray(offset, offset + transferChunkSize);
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

it.each(['success', 'read error', 'account switch'])(
  'reads one photo ahead while preserving ZIP order and access (%s)',
  async (outcome) => {
    const { selected, servers, save, abort } = await galleryDownload('web');
    const first = selected[0];
    const ids = outcome === 'success' ? ['one', 'two', 'three'] : ['one', 'two'];
    const photos = ids.map((id) => ({ ...first.items[0], id }));
    const source = servers[0].client.files;
    source.archiveOriginals.mockResolvedValueOnce(
      photos.map(({ id }) => ({
        mediaId: id,
        fileId: id,
        name: id + '.jpg',
        size: id.length,
        sha256: hash('sha256', id),
      }))
    );
    const slow = Promise.withResolvers();
    source.readArchiveChunk.mockImplementation(async ({ mediaId }) => {
      if (mediaId === 'one') await slow.promise;
      if (mediaId === 'two' && outcome === 'read error') throw new Error('offline');
      return new Response(mediaId, { headers: { 'Content-Length': String(mediaId.length) } });
    });
    const pending = save([{ ...first, items: photos }, selected[1]]);
    try {
      await vi.waitFor(() => expect(source.readArchiveChunk).toHaveBeenCalledTimes(2));
      if (outcome === 'account switch') servers[0].client.account = { id: 'another' };
    } finally {
      slow.resolve();
      await pending;
    }
    if (outcome === 'success') {
      const entries = unzipSync(Buffer.concat(write.mock.calls.map(([bytes]) => bytes)));
      expect(Object.keys(entries)).toEqual(['one.jpg', 'two.jpg', 'three.jpg', 'IMG.jpg']);
    } else {
      expect(abort).toHaveBeenCalledOnce();
      expect(toast.success).not.toHaveBeenCalled();
    }
  }
);

it('preserves the single-source Gallery ZIP on mobile', async () => {
  const { selected, save } = await galleryDownload('android');
  await save([selected[0]]);
  expect(files.archive).toHaveBeenCalledWith(
    { shelfId: 'g', source: 'gallery', items: ['same'] },
    expect.any(AbortSignal)
  );
  expect(share).toHaveBeenCalledWith('cache/photos.zip', expect.objectContaining({ mimeType: 'application/zip' }));
});

it.each(['android', 'web'])(
  'writes one verified %s ZIP across read-only sources with identical labels and IDs',
  async (os) => {
    const { save, close, data, second } = await galleryDownload(os);
    await save();
    expect(second.archiveOriginals).toHaveBeenCalledWith({ shelfId: 'g', items: ['same'] }, expect.any(AbortSignal));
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
    const { save, abort, close, second } = await galleryDownload(os);
    second.readArchiveChunk.mockRejectedValueOnce(new Error('access revoked'));
    await save();
    expect(share).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    if (os === 'web') {
      expect(write).toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('downloads.archive.failed');
      expect(abort).toHaveBeenCalledOnce();
    } else {
      expect(closeFile).toHaveBeenCalledOnce();
      expect(alert).toHaveBeenCalledWith('downloads.saveShare', 'downloads.archive.failed');
      expect(removeDirectory).toHaveBeenCalledOnce();
    }
    await save();
    expect(os === 'web' ? close : share).toHaveBeenCalledOnce();
  }
);

it.each(['android', 'web'])('cancels the in-flight source and discards the partial %s ZIP', async (os) => {
  const { save, abort, close, second } = await galleryDownload(os);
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
    const { save, second, servers, abort, close } = await galleryDownload('web');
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
    expect(toast.error).toHaveBeenCalledWith('downloads.archive.failed');
    if (problem === 'changed account') expect(second.archiveOriginals).not.toHaveBeenCalled();
    if (problem === 'unsafe name') expect(second.readArchiveChunk).not.toHaveBeenCalled();
    if (problem === 'wrong hash') expect(second.readArchiveChunk).toHaveBeenCalledTimes(2);
  }
);

it('cleans up a failed browser staging file without starting a download', async () => {
  const { save, second } = await galleryDownload('web');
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
