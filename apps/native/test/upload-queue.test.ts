import { describe, expect, it } from 'vitest';
import {
  cancelDeviceMediaUploadItem,
  isDeviceMediaUploadTerminal,
  partitionDeviceMediaUploadItems,
  prioritizeDeviceMediaUploadQueue,
  restoreDeviceMediaUploadQueue,
} from '../src/utils/device-media-upload-state';
import { countUploadResults, getUploadSummary, groupUploadBatches } from '../src/utils/upload-summary';

describe('device media upload queue state', () => {
  it('restores interrupted work to queued without retargeting its account or destination', () => {
    const item = {
      id: 'item',
      status: 'uploading' as const,
      serverId: 'server-original',
      accountId: 'account-original',
      albumId: 'album-original',
      sessionId: 'session-original',
    };
    expect(restoreDeviceMediaUploadQueue([item])).toEqual([{ ...item, status: 'queued' }]);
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

  it('keeps automatic sync work out of the manual upload queue', () => {
    const manual = { id: 'manual' };
    const automatic = { id: 'automatic', automatic: { runId: 'run' } };
    expect(partitionDeviceMediaUploadItems([manual, automatic])).toEqual({
      manual: [manual],
      automatic: [automatic],
    });
  });

  it('counts outcomes per batch even when uploads are interleaved', () => {
    const batches = groupUploadBatches(
      ['uploaded', 'failed', 'skipped', 'canceled', 'suspended'].map((status) => ({
        status,
        batchId: status === 'failed' ? 'b' : 'a',
        progress: 0,
      }))
    );
    expect(countUploadResults(batches.get('a')!)).toEqual({ uploaded: 1, skipped: 1, failed: 0, canceled: 1 });
    expect(countUploadResults(batches.get('b')!)).toEqual({ uploaded: 0, skipped: 0, failed: 1, canceled: 0 });
  });

  describe('combined upload summary', () => {
    it('combines Files and phone-photo queue progress', () => {
      expect(
        getUploadSummary([
          { status: 'uploaded', progress: 100 },
          { status: 'uploading', progress: 50 },
          { status: 'skipped', progress: 120 },
          { status: 'failed', progress: -20 },
        ])
      ).toEqual({ completed: 2, progress: 63, total: 4 });
    });

    it('reports an empty queue without dividing by zero', () => {
      expect(getUploadSummary([])).toEqual({ completed: 0, progress: 0, total: 0 });
    });
  });

  it('keeps the current sync work at the front of a bounded queue view', () => {
    const items = [
      { id: 'done', status: 'uploaded' as const },
      { id: 'next', status: 'queued' as const },
      { id: 'failed', status: 'failed' as const },
      { id: 'current', status: 'uploading' as const },
    ];
    expect(prioritizeDeviceMediaUploadQueue(items).map((item) => item.id)).toEqual([
      'current',
      'failed',
      'next',
      'done',
    ]);
  });
});
