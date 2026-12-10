import { describe, expect, it } from 'vitest';
import {
  getDeviceMediaGalleryStatusTone,
  getDeviceMediaPermissionMode,
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCheckStatus,
  resolveDeviceMediaCapability,
  shouldAutoRequestDeviceMediaPermission,
  shouldCheckDeviceMedia,
  shouldDisableDeviceMediaAfterPermission,
} from '../src/utils/device-media-status';

describe('device media status', () => {
  it('maps every gallery backup status to a clear cloud tone', () => {
    expect(getDeviceMediaGalleryStatusTone('on-server')).toBe('healthy');
    expect(getDeviceMediaGalleryStatusTone('checking')).toBe('pending');
    expect(getDeviceMediaGalleryStatusTone('unchecked')).toBe('disabled');
    for (const status of [
      'local-only',
      'partially-backed-up',
      'in-server-trash',
      'deleted-on-server',
      'unknown',
    ] as const) {
      expect(getDeviceMediaGalleryStatusTone(status)).toBe('attention');
    }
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
  });

  it('keeps permission access actionable when the initial permission read fails', () => {
    expect(getDeviceMediaPermissionMode(null)).toBe('request');
  });

  it('requests access once on startup and disables the view after a denied prompt', () => {
    expect(shouldAutoRequestDeviceMediaPermission({ granted: false, status: 'undetermined' })).toBe(true);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: false, status: 'undetermined' })).toBe(false);
    expect(shouldAutoRequestDeviceMediaPermission({ granted: false, status: 'denied' })).toBe(false);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: false, status: 'denied' })).toBe(true);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: true, status: 'granted' })).toBe(false);
  });

  it('does not create status checks for unavailable required originals', () => {
    expect(getInitialDeviceMediaStatus(false)).toBe('unknown');
    expect(shouldCheckDeviceMedia(false)).toBe(false);
    expect(resolveDeviceMediaCheckStatus('local-only', false)).toBe('unknown');
  });

  it('turns offline or failed checks into Unknown instead of Local only', () => {
    expect(resolveDeviceMediaCheckStatus(undefined)).toBe('unknown');
    expect(resolveDeviceMediaCheckStatus('on-server')).toBe('on-server');
  });
});
