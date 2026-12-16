import {
  apiMessageKeys,
  fileSortFields,
  galleryScanPhases,
  galleryScanStatuses,
  SERVER_DISABLED_MESSAGE,
} from '@repo/shared/common';
import { createInstance } from 'i18next';
import { expect, it } from 'vitest';
import { ApiError, ConnectionStatus } from '../src/api/_client';
import en from '../src/i18n/locales/en.json';
import { LocalMessageError, tApiErr, translateDescriptor } from '../src/i18n/translate';

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
const t = i18n.t.bind(i18n);

it('translates existing server responses and accepts new keys directly', () => {
  const error = new ApiError(403, 'Forbidden', '', { message: 'api.usersSelfCredentialsFlowRequired' });
  expect(tApiErr(t, error)).toBe('Email and password must be changed through account settings');
  expect(tApiErr(t, error)).toBe(t('api.user.credentials'));
  expect(translateDescriptor(t, SERVER_DISABLED_MESSAGE)).toBe('This server is temporarily disabled');
  expect(translateDescriptor(t, 'api.filesCopySuccess')).toBe('File copied');
  expect(translateDescriptor(t, 'api.user.notFound')).toBe('User not found');
  expect(translateDescriptor(t, 'api.unknown', 'scan.error')).toBe(t('scan.error'));
});

it('has translations for the shared API catalog and formats approved parameters', () => {
  for (const key of Object.values(apiMessageKeys)) expect(i18n.exists(key), key).toBe(true);
  const error = new ApiError(
    413,
    'Too large',
    JSON.stringify({
      statusCode: 413,
      message: 'api.filesUploadTooLarge',
      params: { maxBytes: 1048576, defaultValue: 'private', lng: 'other' },
    })
  );
  expect(error.responseBody.params).toEqual({ maxBytes: 1048576 });
  expect(tApiErr(t, error)).toBe('The file exceeds the server upload limit of 1.0 MB.');
  expect(tApiErr(t, new LocalMessageError('connections.missing', { serverId: 'home' }))).toContain('home');
});

it('falls back for raw errors, unknown keys and invalid parameters', () => {
  for (const error of [
    new Error('private path'),
    new Error('api.authInvalidCredentials'),
    new ApiError(502, 'private', '<html>private</html>'),
    new ApiError(400, 'Bad request', JSON.stringify({ statusCode: 400, message: 'auth.title' })),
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
    ...galleryScanStatuses.map((status) => `scan.${status}`),
    ...galleryScanPhases.map((phase) => `scan.stage.${phase}`),
    'files.access.admin',
    'files.access.edit',
    'files.access.owner',
    'files.access.read',
    'admin',
    'edit',
    'read',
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
  expect(t('uploads.remove', { name: 'photo.jpg' })).toBe('Remove photo.jpg');
});
