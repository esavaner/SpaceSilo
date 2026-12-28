import { apiMessageKeys, fileSortFields, galleryScanPhases } from '@repo/shared/common';
import { i18n, t } from './i18n';
import { expect, it } from 'vitest';
import { ApiError, ConnectionStatus } from '../src/api/_client';
import { LocalMessageError, tApiErr, translateDescriptor } from '../src/i18n/translate';
import { formatAlbumCounts, formatSelectionCount } from '../src/utils/gallery-actions';
import { formatSyncProgress, syncErrorText } from '../src/utils/device-media-sync-text';
import { createEmptySyncRunSummary } from '../src/utils/device-media-sync-state';

it('keeps the numbers in album and selection labels and omits empty counts', () => {
  expect(formatAlbumCounts(t, {})).toBe('');
  expect(formatAlbumCounts(t, { subalbumCount: 1, photoCount: 4 })).toBe('1 album / 4 photos');
  expect(formatSelectionCount(t, 1, 2)).toBe('1 photo and 2 albums');
  expect(formatSelectionCount(t, 2)).toBe('2 photos');
});

it('translates existing server responses and accepts new keys directly', () => {
  const error = new ApiError(401, JSON.stringify({ statusCode: 401, message: 'api.authInvalidRefreshToken' }));
  expect(tApiErr(t, error, 'connections.retryFailed')).toBe(t('api.auth.token'));
  expect(translateDescriptor(t, 'api.user.notFound')).toBe(t('api.user.notFound'));
  expect(translateDescriptor(t, 'api.unknown', 'api.scan.failed')).toBe(t('api.scan.failed'));
});

it('formats approved parameters and strips private values', () => {
  const error = new ApiError(
    413,
    JSON.stringify({
      statusCode: 413,
      message: 'api.filesUploadTooLarge',
      params: { maxBytes: 1048576, defaultValue: 'private', lng: 'other' },
    })
  );
  expect(error.responseBody.params).toEqual({ maxBytes: 1048576 });
  expect(tApiErr(t, error)).toBe('Choose a file no larger than 1.0 MB.');
  expect(tApiErr(t, new LocalMessageError('files.folderFailed', { name: 'Vacation' }))).toContain('Vacation');
});

it('falls back for raw errors, unknown keys and invalid parameters', () => {
  for (const error of [
    new Error('private path'),
    new Error('api.authInvalidCredentials'),
    new ApiError(502, '<html>private</html>'),
    new ApiError(400, JSON.stringify({ statusCode: 400, message: 'auth.title' })),
    { message: 'api.unknown' },
    { message: 'api.filesUploadTooLarge', params: { maxBytes: 'private' } },
    { message: 'api.filesUploadTooLarge' },
    { message: 'constructor' },
    'private',
    null,
  ]) {
    expect(tApiErr(t, error)).toBe(t('genericError'));
    expect(tApiErr(t, error, 'files.copyFailed')).toBe(t('files.copyFailed'));
  }
  const folder = { name: 'Vacation' };
  expect(tApiErr(t, new Error('private'), 'files.folderFailed', folder)).toBe(t('files.folderFailed', folder));
});

it('renders backup counts, retry status and safe errors', () => {
  const text = (uploaded, status) =>
    formatSyncProgress(t, { activity: 'uploading', status, summary: { ...createEmptySyncRunSummary(), uploaded } });
  expect(text(1)).toBe('1 item backed up · Uploading');
  expect(text(0, 'retrying')).toBe('0 items backed up · Retrying backup');
  expect(text(205)).toBe('205 items backed up · Uploading');
  expect(syncErrorText(t, 'private path')).toBe(t('sync.failed'));
  expect(syncErrorText(t, 'sync.excluded')).toContain('trashed or deleted');
  expect(syncErrorText(t, 'api.deviceMediaUploadExpired')).toBe(t('api.upload.expired'));
});

it('resolves the shared API catalog and dynamically selected labels', () => {
  const labels = (prefix, names) => {
    for (const name of names) {
      const key = prefix + name;
      expect(i18n.exists(key), key).toBe(true);
    }
  };
  labels('', Object.values(apiMessageKeys));
  labels('', fileSortFields);
  labels('connections.status.', Object.values(ConnectionStatus));
  labels('scan.stage.', galleryScanPhases);
  labels('files.access.', ['admin', 'edit', 'owner', 'read']);
  labels(
    'uploads.status.',
    'queued hashing checking uploading collision uploaded skipped failed canceled suspended'.split(' ')
  );
  const states = ['running', 'retrying', 'waiting', 'interrupted', 'delayed', 'failed', 'canceled'];
  labels('sync.status.', [...states, 'idle', 'complete']);
  labels('sync.nav.', states);
  labels('sync.health.', ['healthy', 'attention', 'disabled', 'pending']);
  labels('sync.activity.', ['scanning', 'hashing', 'checking', 'uploading', 'placing', 'waiting']);
  labels(
    'sync.result.',
    Object.keys(createEmptySyncRunSummary()).filter((key) => key !== 'attention')
  );
  for (const prefix of ['files.upload.', 'gallery.upload.'])
    labels(prefix, ['title', 'help', 'more', 'drop', 'hint', 'selected']);
});

it('pluralizes counts in both upload pickers', () => {
  for (const [prefix, noun] of [
    ['files.upload', 'file'],
    ['gallery.upload', 'photo'],
  ]) {
    expect(t(`${prefix}.count`, { count: 1 })).toBe(`Upload 1 ${noun}`);
    expect(t(`${prefix}.count`, { count: 2 })).toBe(`Upload 2 ${noun}s`);
  }
});
