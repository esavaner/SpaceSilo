import {
  bytesByUri,
  cancel,
  contentSize,
  nativeHash,
  openDatabase,
  platform,
  readBytes,
  readInfo,
  withCompanion,
} from '../fixtures/device-media-ledger.mjs';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { photo } from '../fixtures/device-media';
import { hashDeviceMediaItem } from '@/lib/device-media-library';
import { readDeviceMediaHashes, readDeviceMediaUploadQueue } from '@/lib/device-media-store';
import { transferDeviceMediaItem } from '@/lib/device-media-sync-runner';

it('skips native hashes and SQLite on web and TV', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  openDatabase.mockClear();
  platform.OS = 'web';
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  platform.OS = 'android';
  platform.isTV = true;
  await expect(readDeviceMediaUploadQueue()).resolves.toEqual([]);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  expect(nativeHash).not.toHaveBeenCalled();
  expect(openDatabase).not.toHaveBeenCalled();
});

it('reuses hashes across path moves but not in-place edits', async () => {
  const original = photo();
  const moved = photo({ uri: 'file:///moved.jpg' });
  bytesByUri.set(original.uri, Uint8Array.of(1, 2, 3));
  bytesByUri.set(moved.uri, Uint8Array.of(1, 2, 3));
  const first = await hashDeviceMediaItem(original);
  expect(first.complete).toBe(true);
  const getResult = (value) => value.componentResults[0].result;
  expect(getResult(await hashDeviceMediaItem(moved))).toMatchObject({
    status: 'cached',
    sha256: getResult(first).sha256,
  });
  expect(readBytes).toHaveBeenCalledTimes(1);
  bytesByUri.set(moved.uri, Uint8Array.of(1, 2, 3, 4));
  expect(getResult(await hashDeviceMediaItem(moved))).toMatchObject({ status: 'hashed', size: 4 });
  expect(
    getResult(
      await hashDeviceMediaItem({ ...original, components: [{ ...original.components[0], modificationTime: 50 }] })
    )
  ).toMatchObject({ status: 'hashed' });
  expect(readBytes).toHaveBeenCalledTimes(3);
});

it('rejects a stale Android observation before using a same-size cached digest', async () => {
  const item = photo({ modificationTime: 3000 });
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  readInfo.mockReturnValueOnce(3456).mockReturnValueOnce(4000);
  expect((await hashDeviceMediaItem(item)).complete).toBe(true);
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  expect(nativeHash).toHaveBeenCalledTimes(1);
});

it('uses provider metadata without opening content through JS, including empty and warm files', async () => {
  const item = photo({ uri: 'content://media/1', size: null });
  bytesByUri.set(item.uri, new Uint8Array());
  readInfo.mockClear();
  const hash = createHash('sha256').digest('hex');
  for (const status of ['hashed', 'cached']) {
    expect(await hashDeviceMediaItem(item)).toMatchObject({
      complete: true,
      componentResults: [{ result: { status, size: 0, sha256: hash } }],
    });
  }
  expect(readInfo).not.toHaveBeenCalled();
  expect(nativeHash).toHaveBeenCalledExactlyOnceWith(expect.any(Number), item.uri, 0, 'photo', 42);
  contentSize.mockRejectedValueOnce(new Error('permission revoked'));
  expect(await hashDeviceMediaItem(item)).toMatchObject({ complete: false });
});

it('rejects native failures and malformed digests without poisoning a retry', async () => {
  const item = photo();
  bytesByUri.set(item.uri, Uint8Array.of(1, 2, 3));
  nativeHash
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('a'.repeat(63))
    .mockResolvedValueOnce('F'.repeat(64));
  for (let i = 0; i < 4; i++) {
    expect(await hashDeviceMediaItem(item)).toMatchObject({
      complete: false,
      componentResults: [{ result: { status: 'unresolvable' } }],
    });
    expect(await readDeviceMediaHashes(['photo'])).toHaveProperty('size', 0);
  }
  expect(await hashDeviceMediaItem(item)).toMatchObject({ complete: true });
});

it('requires both local Live Photo components and reuses the cached main photo', async () => {
  platform.OS = 'ios';
  const item = withCompanion('live-photo-video', 'one:live-photo-video');
  const [main, video] = item.components;
  bytesByUri.set(main.uri, Uint8Array.of(1, 2, 3));
  expect((await hashDeviceMediaItem(item)).complete).toBe(false);
  bytesByUri.set(video.uri, Uint8Array.of(4, 5, 6, 7));
  video.inCloud = true;
  expect((await hashDeviceMediaItem(item)).componentResults[1].result.status).toBe('unavailable');
  expect(nativeHash).toHaveBeenCalledTimes(1);
  video.inCloud = false;
  expect(await hashDeviceMediaItem(item)).toMatchObject({
    complete: true,
    componentResults: [
      { role: 'main', result: { status: 'cached', size: 3 } },
      { role: 'live-photo-video', result: { status: 'hashed', size: 4 } },
    ],
  });
  expect(nativeHash).toHaveBeenLastCalledWith(expect.any(Number), video.uri, 4, 'one', 42);
});

it('cancels the active native read, discards late results and skips subsequent components', async () => {
  const item = withCompanion('paired-video', 'video');
  for (const component of item.components) bytesByUri.set(component.uri, new Uint8Array(component.size));
  const controller = new AbortController();
  const startDeviceMediaUpload = vi.fn();
  nativeHash.mockImplementationOnce(async (id) => {
    controller.abort();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledExactlyOnceWith(id));
    return 'a'.repeat(64);
  });
  await expect(
    transferDeviceMediaItem({
      item,
      signal: controller.signal,
      client: { gallery: { startDeviceMediaUpload } },
    })
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(nativeHash).toHaveBeenCalledTimes(1);
  expect(await readDeviceMediaHashes(['one', 'video'])).toHaveProperty('size', 0);
  expect(startDeviceMediaUpload).not.toHaveBeenCalled();
});
