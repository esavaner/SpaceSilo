import { apiMessageKeys, fileSortFields, galleryScanPhases } from '@repo/shared/common';
import { i18n, t } from './i18n';
import { expect, it } from 'vitest';
import { ApiError, ConnectionStatus } from '../src/api/_client';
import { LocalMessageError, tApiErr, translateDescriptor } from '../src/i18n/translate';
import { formatAlbumCounts, formatSelectionCount } from '../src/utils/gallery-actions';

it('uses Stowfinch and distinguishes shelves from the Gallery grouping action', () => {
  expect(t('nav.app')).toBe('Stowfinch');
  expect(t('nav.shelves')).toBe('Shelves');
  expect(t('shelf')).toBe('Shelf');
  expect(t('gallery.groupBy.title')).toBe('Group by');
  expect(t('notes.sharedVia', { shelf: 'Family', server: 'Home' })).toBe('Shared via Family on Home');
});

it('tells people how to get back in when their sign-in expires', () => {
  const error = new ApiError(401, JSON.stringify({ statusCode: 401, message: 'api.authInvalidRefreshToken' }));
  expect(tApiErr(t, error, 'connections.retryFailed')).toBe('Please sign in again to continue.');
  expect(translateDescriptor(t, 'api.auth.token')).toBe(tApiErr(t, error));
  expect(t('connections.login')).toBe('Sign in again');
});

it('uses plain language for permissions and interrupted uploads', () => {
  expect(translateDescriptor(t, 'api.commonForbidden')).toBe("You don't have permission to do that.");
  expect(translateDescriptor(t, 'api.deviceMediaUploadChecksum')).toBe(
    "Part of the file didn't upload correctly. Try again."
  );
});

it('selects shared count labels for zero, one and several', () => {
  for (const noun of ['album', 'file', 'item', 'member', 'photo', 'view']) {
    for (const count of [0, 1, 2]) {
      expect(t(`count.${noun}`, { count })).toBe(count === 1 ? noun : noun + 's');
    }
  }
});

it('keeps the numbers in album and selection labels and omits empty counts', () => {
  expect(formatAlbumCounts(t, {})).toBe('');
  expect(formatAlbumCounts(t, { subalbumCount: 1, photoCount: 4 })).toBe('1 album / 4 photos');
  expect(formatSelectionCount(t, 1, 2)).toBe('1 photo and 2 albums');
  expect(formatSelectionCount(t, 2)).toBe('2 photos');
});

it('translates existing server responses and accepts new keys directly', () => {
  const error = new ApiError(403, JSON.stringify({ statusCode: 403, message: 'api.usersSelfCredentialsFlowRequired' }));
  expect(tApiErr(t, error)).toBe(t('api.user.credentials'));
  expect(translateDescriptor(t, 'api.user.notFound')).toBe('This account is unavailable.');
  expect(translateDescriptor(t, 'api.unknown', 'api.scan.failed')).toBe(t('api.scan.failed'));
});

it('has translations for the shared API catalog and formats approved parameters', () => {
  for (const key of Object.values(apiMessageKeys)) expect(i18n.exists(key), key).toBe(true);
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
});

it('resolves labels selected by file, connection and scan state', () => {
  for (const key of [
    ...fileSortFields,
    ...Object.values(ConnectionStatus).map((status) => `connections.status.${status}`),
    ...galleryScanPhases.map((phase) => `scan.stage.${phase}`),
    ...['admin', 'edit', 'owner', 'read'].map((level) => 'files.access.' + level),
  ]) {
    expect(i18n.exists(key), key).toBe(true);
  }
});

it('translates both upload pickers with plural counts and shared actions', () => {
  for (const [prefix, noun] of [
    ['files.upload', 'file'],
    ['gallery.upload', 'photo'],
  ]) {
    for (const key of ['title', 'help', 'more', 'drop', 'hint', 'selected']) {
      expect(i18n.exists(`${prefix}.${key}`), key).toBe(true);
    }
    expect(t(`${prefix}.count`, { count: 1 })).toBe(`Upload 1 ${noun}`);
    expect(t(`${prefix}.count`, { count: 2 })).toBe(`Upload 2 ${noun}s`);
  }
});
