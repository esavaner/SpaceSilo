import { describe, expect, it, vi } from 'vitest';
import {
  getDeviceMediaGalleryStatusTone,
  getDeviceMediaPermissionMode,
  getDeviceMediaUploadBadgeStatus,
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCheckStatus,
  resolveDeviceMediaCapability,
  shouldAutoRequestDeviceMediaPermission,
  shouldDisableDeviceMediaAfterPermission,
} from '../src/utils/device-media-status';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));

describe('device media status', () => {
  it('maps every gallery backup status to a clear cloud tone', () => {
    expect(getDeviceMediaGalleryStatusTone('on-server')).toBe('healthy');
    expect(getDeviceMediaGalleryStatusTone('checking')).toBe('checking');
    expect(getDeviceMediaGalleryStatusTone('uploading')).toBe('uploading');
    expect(getDeviceMediaGalleryStatusTone('unchecked')).toBe('unchecked');
    expect(getDeviceMediaGalleryStatusTone('local-only')).toBe('local-only');
    expect(getDeviceMediaGalleryStatusTone('stale')).toBe('stale');
    for (const status of [
      'unavailable',
      'failed',
      'partially-backed-up',
      'in-server-trash',
      'deleted-on-server',
      'unknown',
    ] as const) {
      expect(getDeviceMediaGalleryStatusTone(status), status).toBe('attention');
    }
  });

  it('shows active and failed uploads without treating a finished upload as a fresh verification', () => {
    expect(getDeviceMediaUploadBadgeStatus('hashing')).toBe('uploading');
    expect(getDeviceMediaUploadBadgeStatus('uploading')).toBe('uploading');
    expect(getDeviceMediaUploadBadgeStatus('failed')).toBe('failed');
    expect(getDeviceMediaUploadBadgeStatus('uploaded')).toBeUndefined();
    expect(getDeviceMediaUploadBadgeStatus('suspended')).toBeUndefined();
  });

  it('does not request unsupported Expo Go photo access', () => {
    expect(resolveDeviceMediaCapability('android', 'expo')).toBe('expo-go');
    expect(resolveDeviceMediaCapability('ios', 'expo')).toBe('expo-go');
    expect(resolveDeviceMediaCapability('android', null)).toBe('available');
    expect(resolveDeviceMediaCapability('android', null, true)).toBe('unsupported');
    expect(resolveDeviceMediaCapability('android', 'expo', true)).toBe('unsupported');
    expect(resolveDeviceMediaCapability('web', null)).toBe('unsupported');
  });

  it('keeps a limited or revoked permission scope honest', () => {
    expect(getDeviceMediaPermissionMode({ granted: true, canAskAgain: true, limited: true })).toBe('limited');
    expect(getDeviceMediaPermissionMode({ granted: true, canAskAgain: false, limited: false })).toBe('ready');
    expect(getDeviceMediaPermissionMode({ granted: false, canAskAgain: true, limited: false })).toBe('request');
    expect(getDeviceMediaPermissionMode({ granted: false, canAskAgain: false, limited: false })).toBe('settings');
    expect(getDeviceMediaPermissionMode(null)).toBe('request');
  });

  it('requests access once on startup and disables the view after a denied prompt', () => {
    expect(shouldAutoRequestDeviceMediaPermission({ granted: false, status: 'undetermined' })).toBe(true);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: false, status: 'undetermined' })).toBe(false);
    expect(shouldAutoRequestDeviceMediaPermission({ granted: false, status: 'denied' })).toBe(false);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: false, status: 'denied' })).toBe(true);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: true, status: 'granted' })).toBe(false);
  });

  it('resolves unavailable, offline, or failed checks to Unknown instead of Local only', () => {
    expect(getInitialDeviceMediaStatus(false)).toBe('unknown');
    expect(resolveDeviceMediaCheckStatus('local-only', false)).toBe('unknown');
    expect(resolveDeviceMediaCheckStatus(undefined)).toBe('unknown');
    expect(resolveDeviceMediaCheckStatus('on-server')).toBe('on-server');
  });
});
