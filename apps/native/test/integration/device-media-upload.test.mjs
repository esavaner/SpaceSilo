import {
  bytesByUri,
  galleryFixture,
  getAllAsync,
  nativeHash,
  readInfo,
  readsOf,
} from '../fixtures/device-media-ledger.mjs';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { uploadSession } from '../fixtures/device-media-sync.mjs';
import { startDeviceMediaBaseline } from '@/lib/device-media-baseline';
import { hashDeviceMediaItem } from '@/lib/device-media-library';
import { transferDeviceMediaItem } from '@/lib/device-media-sync-runner';
import { writeDeviceMediaChunk } from '@/lib/device-media-upload';

it('validates prepared components before transfer and resolves edits, manual uploads and restarts safely', async () => {
  const [main, companion] = galleryFixture(2);
  const item = { ...main, components: [...main.components, { ...companion.components[0], role: 'raw' }] };
  readInfo.mockReturnValue(42);
  const hashed = await hashDeviceMediaItem(item);
  const start = vi.fn(async () => ({ outcome: 'committed', mediaId: 'id', receiptId: 'receipt' }));
  const options = {
    client: { gallery: { startDeviceMediaUpload: start } },
    installationId: 'test',
    clientUploadId: 'same',
  };
  getAllAsync.mockClear();
  const prepared = { ...options, item: hashed.item, hashed };
  nativeHash.mockClear();
  expect(await transferDeviceMediaItem(prepared)).toMatchObject({ receiptId: 'receipt', mediaId: 'id' });
  expect(readsOf('hashes')).toHaveLength(0);
  expect(nativeHash).not.toHaveBeenCalled();
  bytesByUri.set(companion.uri, Uint8Array.of(5, 6, 7, 8));
  await transferDeviceMediaItem(prepared);
  expect(nativeHash).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[1][0].components[1].size).toBe(4);
  expect(start.mock.calls[1][0].components[1].sha256).not.toBe(start.mock.calls[0][0].components[1].sha256);
  await transferDeviceMediaItem({ ...options, item: structuredClone(item) });
  expect(nativeHash).toHaveBeenCalledTimes(4);
  expect(readsOf('hashes')).toHaveLength(0);
  expect(start.mock.calls[2][0]).toEqual(start.mock.calls[1][0]);
  readInfo.mockReturnValue(3000);
  await expect(transferDeviceMediaItem(prepared)).rejects.toThrow('phone.upload.missing');
  expect(start).toHaveBeenCalledTimes(3);
});

it('retries a proxy-rejected whole photo in bounded chunks without restarting the session', async () => {
  const limit = 4 * 1024 * 1024;
  const item = photo({ size: limit + 9 });
  const attempts = [];
  bytesByUri.set(item.uri, new Uint8Array(item.size));
  readInfo.mockReturnValue(42);
  const gallery = {
    startDeviceMediaUpload: vi.fn(async () => uploadSession(0, 'existing')),
    uploadDeviceMediaChunk: vi.fn(async (_id, _part, offset, file, { direct }) => {
      attempts.push([offset, file.bytes.length, direct]);
      if (file.bytes.length > limit) throw Object.assign(new Error('too large'), { status: 413 });
      return { bytesReceived: offset + file.bytes.length };
    }),
    finalizeDeviceMediaUpload: vi.fn(async () => ({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' })),
  };
  const result = await transferDeviceMediaItem({
    client: { gallery },
    item,
    clientUploadId: 'proxy',
    installationId: 'installation',
  });
  expect(result.outcome).toBe('committed');
  expect(gallery.startDeviceMediaUpload).toHaveBeenCalledOnce();
  expect(gallery.uploadDeviceMediaChunk.mock.calls.map(([, , , file]) => file.exists)).toEqual([true, false, false]);
  expect(attempts).toEqual([
    [0, item.size, true],
    [0, limit, false],
    [limit, 9, false],
  ]);
});

it('resumes at the server offset after a lost response and keeps the collision choice without a prepared hash', async () => {
  const [item] = galleryFixture(1);
  readInfo.mockReturnValue(42);
  const hashed = await hashDeviceMediaItem(item);
  const gallery = {
    startDeviceMediaUpload: vi.fn(async () => uploadSession(3, 'existing')),
    uploadDeviceMediaChunk: vi.fn(),
    finalizeDeviceMediaUpload: vi
      .fn()
      .mockRejectedValueOnce(new Error('interrupted'))
      .mockResolvedValueOnce({ outcome: 'collision', collision: { version: 'v1' } })
      .mockResolvedValueOnce({ outcome: 'committed', mediaId: 'media', receiptId: 'receipt' }),
  };
  const options = {
    client: { gallery },
    item,
    clientUploadId: 'stable',
    installationId: 'installation',
    collisionPolicy: 'rename',
  };
  await expect(transferDeviceMediaItem({ ...options, hashed })).rejects.toThrow('sync.signIn');
  const result = await transferDeviceMediaItem({ ...options, item: structuredClone(item) });
  expect(result).toMatchObject({ outcome: 'committed', collisionAction: 'rename', receiptId: 'receipt' });
  expect(gallery.startDeviceMediaUpload.mock.calls[0][0]).toEqual(gallery.startDeviceMediaUpload.mock.calls[1][0]);
  expect(gallery.uploadDeviceMediaChunk).not.toHaveBeenCalled();
  expect(gallery.finalizeDeviceMediaUpload).toHaveBeenLastCalledWith(
    'existing',
    {
      conflict: 'rename',
      collisionVersion: 'v1',
    },
    expect.any(AbortSignal)
  );
  // Recovery without a live handoff re-reads the bytes even when metadata is unchanged.
  expect(nativeHash).toHaveBeenCalledTimes(2);
});

it('writes the requested byte range before returning a temporary upload chunk', () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  const chunk = writeDeviceMediaChunk(item.components[0], 1, 1, 'upload');

  expect(chunk.temporary).toBe(true);
  expect(chunk.file.bytes).toEqual(Uint8Array.of(2));
});

it('streams complete phone photos and keeps resumed or larger transfers bounded', () => {
  const size = 20 * 1024 * 1024;
  for (const uri of ['file:///camera.jpg', 'content://camera/1']) {
    const part = photo({ uri, size }).components[0];
    bytesByUri.set(uri, new Uint8Array(size + 1));
    const prepare = (component, offset) => writeDeviceMediaChunk(component, offset, component.size - offset, 'upload');
    const whole = prepare(part, 0);
    expect(whole).toMatchObject({ temporary: false, direct: true, length: size });
    expect(whole.file.bytes).toBe(bytesByUri.get(uri));
    const bounded = { temporary: true, direct: false, length: 4 * 1024 * 1024 };
    expect(prepare(part, 1)).toMatchObject(bounded);
    expect(prepare({ ...part, size: size + 1 }, 0)).toMatchObject(bounded);
    expect(prepare({ ...part, type: 'video' }, 0)).toMatchObject(bounded);
  }
});

it.each(['start', 'chunk', 'finalize'])(
  'recovers a lost %s response with the same identity and no duplicate commit',
  async (stage) => {
    vi.stubEnv('EXPO_PUBLIC_DEVICE_MEDIA_BASELINE', '1');
    const [item] = galleryFixture(1);
    readInfo.mockReturnValue(42);
    const hashed = await hashDeviceMediaItem(item);
    let offset = 0;
    let commits = 0;
    let lost = false;
    const reply = (name, value) => {
      if (!lost && name === stage) {
        lost = true;
        return new Promise(() => {});
      }
      return Promise.resolve(value);
    };
    const committed = { outcome: 'committed', mediaId: 'matched', receiptId: 'receipt' };
    const gallery = {
      startDeviceMediaUpload: vi.fn(() => reply('start', commits ? committed : uploadSession(offset))),
      uploadDeviceMediaChunk: vi.fn((_session, _id, from) => {
        expect(from).toBe(offset);
        offset = 3;
        return reply('chunk', { bytesReceived: offset });
      }),
      finalizeDeviceMediaUpload: vi.fn(() => {
        commits++;
        return reply('finalize', committed);
      }),
      cancelDeviceMediaUpload: vi.fn(),
    };
    const options = {
      baseline: startDeviceMediaBaseline(),
      client: { gallery },
      item,
      hashed,
      clientUploadId: 'fixed',
      installationId: 'install',
      collisionPolicy: 'skip',
    };
    const controller = new AbortController();
    const interrupted = expect(transferDeviceMediaItem({ ...options, signal: controller.signal })).rejects.toThrow(
      'sync.signIn'
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(lost).toBe(true);
    if (stage === 'chunk') controller.abort();
    else await vi.advanceTimersByTimeAsync(120_000);
    await interrupted;
    expect(options.baseline.windows()).toMatchObject([{ bytes: stage === 'finalize' ? 3 : 0 }]);
    expect(await transferDeviceMediaItem(options)).toMatchObject(committed);
    expect(options.baseline.windows()).toMatchObject([{ bytes: 3 }]);
    expect(gallery.cancelDeviceMediaUpload).not.toHaveBeenCalled();
    expect(gallery.startDeviceMediaUpload.mock.calls.map(([dto]) => dto.clientUploadId)).toEqual(['fixed', 'fixed']);
    expect(gallery.uploadDeviceMediaChunk).toHaveBeenCalledOnce();
    expect(commits).toBe(1);
  }
);
