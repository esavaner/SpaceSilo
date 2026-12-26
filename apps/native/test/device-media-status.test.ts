import { describe, expect, it } from 'vitest';
import { getDeviceMediaGalleryBadgeStatus, resolveDeviceMediaCapability } from '../src/utils/device-media-status';

describe('device media status', () => {
  it('keeps pending photos unbadged and existing results stable through transfer and settlement', () => {
    expect(getDeviceMediaGalleryBadgeStatus('unchecked')).toBeUndefined();
    expect(getDeviceMediaGalleryBadgeStatus('checking', 'uploading')).toBeUndefined();
    expect(getDeviceMediaGalleryBadgeStatus('local-only', 'uploaded')).toBe('local-only');
    expect(getDeviceMediaGalleryBadgeStatus('stale', 'suspended')).toBe('stale');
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
});
