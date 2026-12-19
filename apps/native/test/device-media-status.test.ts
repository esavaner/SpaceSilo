import { describe, expect, it } from 'vitest';
import {
  getDeviceMediaGalleryBadgeStatus,
  getDeviceMediaGalleryStatusTone,
  resolveDeviceMediaCapability,
} from '../src/utils/device-media-status';

describe('device media status', () => {
  it('reserves green for verified results and separates stale, local-only and actionable results', () => {
    expect(getDeviceMediaGalleryStatusTone('on-server')).toBe('healthy');
    expect(getDeviceMediaGalleryStatusTone('moved')).toBe('moved');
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
});
