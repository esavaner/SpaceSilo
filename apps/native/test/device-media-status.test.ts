import { describe, expect, it, vi } from 'vitest';
import {
  getDeviceMediaGalleryBadgeStatus,
  getDeviceMediaGalleryStatusTone,
  getDeviceMediaPermissionMode,
  getInitialDeviceMediaStatus,
  resolveDeviceMediaCheckStatus,
  resolveDeviceMediaCapability,
  shouldAutoRequestDeviceMediaPermission,
  shouldDisableDeviceMediaAfterPermission,
} from '../src/utils/device-media-status';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));

describe('device media status', () => {
  it('reserves green for verified results and separates stale, local-only and actionable results', () => {
    expect(getDeviceMediaGalleryStatusTone('on-server')).toBe('healthy');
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

  it('keeps pending photos unbadged and existing results stable through transfer and settlement', () => {
    for (const upload of [undefined, 'queued', 'hashing', 'checking', 'uploading', 'uploaded', 'suspended'] as const) {
      expect(getDeviceMediaGalleryBadgeStatus('unchecked', upload)).toBeUndefined();
      expect(getDeviceMediaGalleryBadgeStatus('checking', upload)).toBeUndefined();
      for (const result of ['on-server', 'local-only', 'partially-backed-up', 'unavailable', 'stale'] as const) {
        expect(getDeviceMediaGalleryBadgeStatus(result, upload)).toBe(result);
      }
    }
  });

  it('shows upload failures and collisions without overriding a verified pair', () => {
    for (const upload of ['failed', 'collision'] as const) {
      expect(getDeviceMediaGalleryBadgeStatus('checking', upload)).toBe('failed');
      expect(getDeviceMediaGalleryBadgeStatus('local-only', upload)).toBe('failed');
      expect(getDeviceMediaGalleryBadgeStatus('on-server', upload)).toBe('on-server');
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
    expect(getDeviceMediaPermissionMode(null)).toBe('request');
  });

  it('only prompts on first use when the OS can ask and disables the view after denial', () => {
    const firstUse = { granted: false, status: 'undetermined', canAskAgain: true };
    expect(shouldAutoRequestDeviceMediaPermission(firstUse)).toBe(true);
    expect(shouldAutoRequestDeviceMediaPermission({ ...firstUse, canAskAgain: false })).toBe(false);
    expect(shouldDisableDeviceMediaAfterPermission({ granted: false, status: 'undetermined' })).toBe(false);
    expect(shouldAutoRequestDeviceMediaPermission({ ...firstUse, status: 'denied' })).toBe(false);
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
