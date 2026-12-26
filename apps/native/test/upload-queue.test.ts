import { t } from './i18n';
import { describe, expect, it } from 'vitest';
import { restoreDeviceMediaUploadQueue } from '../src/utils/device-media-upload-state';
import {
  getUploadResult,
  getUploadSummary,
  groupUploadBatches,
  prioritizeUploadQueue,
} from '../src/utils/upload-summary';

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
    const automatic = { ...item, automatic: { runId: 'old' } };
    expect(restoreDeviceMediaUploadQueue([item, automatic, { ...automatic, status: 'uploaded' }])).toEqual([
      { ...item, status: 'queued', progress: 0 },
      { ...automatic, status: 'suspended', progress: 0 },
      { ...automatic, status: 'uploaded', progress: 100 },
    ]);
  });

  describe('combined upload summary', () => {
    it('reports only actual outcomes and flags paused uploads and album problems', () => {
      const uploaded = { status: 'uploaded', progress: 100, batchId: 'a' };
      const batches = groupUploadBatches([uploaded, { ...uploaded, batchId: 'b' }, { ...uploaded, status: 'failed' }]);
      expect(getUploadResult(t, batches.get('b')!)).toMatchObject({
        tone: 'success',
        message: '1 uploaded',
        metrics: [['Uploaded', 1]],
      });
      expect(getUploadResult(t, batches.get('a')!)).toMatchObject({
        tone: 'warning',
        message: '1 uploaded · 1 failed',
        metrics: [
          ['Uploaded', 1],
          ['Failed', 1],
        ],
      });
      expect(getUploadSummary([uploaded, { status: 'suspended', progress: 5 }]).inProgress).toBe(false);
      expect(getUploadResult(t, [{ status: 'suspended', progress: 5 }]).message).toBe('1 waiting to resume');
      expect(getUploadResult(t, [{ ...uploaded, placement: 'not-in-target-album' }])).toMatchObject({
        tone: 'warning',
        albumWarning: t('uploads.albumWarning'),
      });
    });

    it('distinguishes duplicate, canceled and failed uploads', () => {
      const duplicate = { status: 'uploaded', result: 'deduplicated', progress: 100 };
      const canceled = { status: 'canceled', progress: 0 };
      const result = getUploadResult(t, [duplicate, canceled]);
      expect(result.message).toBe('1 already uploaded · 1 canceled');
      expect(result.tone).toBe('warning');
      expect(getUploadResult(t, [canceled]).title).toBe(t('uploads.stopped'));
      expect(getUploadResult(t, [duplicate]).tone).toBe('success');
      expect(getUploadResult(t, [{ status: 'failed', progress: 0 }])).toMatchObject({
        title: 'Upload failed',
        tone: 'error',
      });
    });

    it('combines Files and phone-photo queue progress', () => {
      expect(
        getUploadSummary([
          { status: 'uploaded', progress: 100 },
          { status: 'uploading', progress: 50 },
          { status: 'skipped', progress: 120 },
          { status: 'failed', progress: -20 },
        ])
      ).toEqual({ completed: 3, progress: 88, total: 4, inProgress: true });
      expect(getUploadSummary([])).toEqual({ completed: 0, progress: 0, total: 0, inProgress: false });
    });
  });

  it('keeps the current sync work at the front of a bounded queue view', () => {
    const items = [
      { id: 'done', status: 'uploaded' as const },
      { id: 'next', status: 'queued' as const },
      { id: 'failed', status: 'failed' as const },
      { id: 'current', status: 'uploading' as const },
    ];
    expect(prioritizeUploadQueue(items).map((item) => item.id)).toEqual(['current', 'failed', 'next', 'done']);
  });
});
