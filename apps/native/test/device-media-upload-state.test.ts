import { describe, expect, it } from 'vitest';
import {
  cancelDeviceMediaUploadItem,
  getDeviceMediaUploadProgress,
  isDeviceMediaUploadTerminal,
  restoreDeviceMediaUploadQueue,
} from '../src/utils/device-media-upload-state';

describe('device media upload queue state', () => {
  it('restores interrupted work to queued without retargeting its account or destination', () => {
    const [restored] = restoreDeviceMediaUploadQueue([
      {
        id: 'item',
        status: 'uploading' as const,
        serverId: 'server-original',
        accountId: 'account-original',
        albumId: 'album-original',
        sessionId: 'session-original',
      },
    ]);
    expect(restored).toMatchObject({
      id: 'item',
      status: 'queued',
      serverId: 'server-original',
      accountId: 'account-original',
      albumId: 'album-original',
      sessionId: 'session-original',
    });
  });

  it('keeps cancellation terminal while failed uploads remain retryable', () => {
    const canceled = cancelDeviceMediaUploadItem({
      id: 'item',
      status: 'uploading' as const,
      error: 'old error',
    });
    expect(canceled).toMatchObject({ status: 'canceled', error: undefined });
    expect(isDeviceMediaUploadTerminal(canceled.status)).toBe(true);
    expect(isDeviceMediaUploadTerminal('failed')).toBe(false);
  });

  it('reports completed items and byte progress for shipped manual progress', () => {
    expect(
      getDeviceMediaUploadProgress([
        { status: 'uploaded', progress: 100 },
        { status: 'uploading', progress: 50 },
        { status: 'skipped', progress: 100 },
      ])
    ).toEqual({ completed: 2, progress: 83 });
  });
});
