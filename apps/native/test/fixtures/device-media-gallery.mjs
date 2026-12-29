import { target } from './device-media-ledger.mjs';
import { onTestFinished, vi } from 'vitest';
import { response } from './device-media-sync.mjs';
import { stubNativeModule } from './native-module.mjs';
import { createTestRoot } from './react-root.mjs';
import { createGalleryVerification } from '@/lib/device-media-gallery';
import * as library from '@/lib/device-media-library';
import * as refresh from '@/lib/device-media-refresh';
import { getDeviceMediaGalleryBadgeStatus } from '@/utils/device-media-status';

export function gallerySession({
  online = true,
  check = vi.fn(async ({ assets }) => response(assets)),
  accountId = 'account',
} = {}) {
  const updates = {};
  const failed = vi.fn();
  const session = createGalleryVerification(
    { ...target, accountId, check },
    online,
    (changes) => Object.assign(updates, changes),
    failed
  );
  onTestFinished(() => session.update([]));
  const badge = (item) => getDeviceMediaGalleryBadgeStatus(updates[item.id]?.status);
  return { ...session, updates, check, failed, badge };
}

export async function mountDeviceGallery(page, cameraRollTimeline = library.cameraRollTimeline) {
  let onChange;
  const { AppState } = await import('react-native');
  AppState.currentState = 'active';
  stubNativeModule('expo-network', {
    addNetworkStateListener: () => ({ remove: vi.fn() }),
    getNetworkStateAsync: async () => ({ isConnected: true }),
  });
  vi.doMock('expo-constants', () => ({ default: {} }));
  vi.doMock('@/api/_client', () => ({ ClientStatus: { LOGGED_IN: 'logged_in' } }));
  vi.doMock('@/utils/device-media-identity', () => ({
    getDeviceMediaInstallationId: async () => target.installationId,
  }));
  vi.doMock('@/lib/device-media-library', () => ({
    ...library,
    cameraRollTimeline,
    listDeviceMediaPage: page,
    subscribeDeviceMediaLibrary: (listener) => {
      onChange = listener;
      return () => {};
    },
  }));
  vi.doMock('@/lib/device-media-refresh', () => refresh);
  const root = createTestRoot(() => {
    AppState.currentState = 'background';
    vi.doUnmock('@/api/_client');
    vi.doUnmock('@/lib/device-media-library');
    vi.doUnmock('@/utils/device-media-identity');
    vi.doUnmock('@/lib/device-media-refresh');
    vi.resetModules();
  });
  const { useDeviceMediaGallery, useGalleryPairReservations } = await import('@/hooks/useDeviceMediaGallery');
  const check = vi.fn(async ({ assets }) => response(assets));
  const server = {
    id: target.serverId,
    client: { account: { id: target.accountId }, status: 'logged_in', gallery: { checkDeviceMedia: check } },
  };
  return {
    renderHook: root.renderHook,
    useDeviceMediaGallery,
    useGalleryPairReservations,
    server,
    check,
    changed: (ids) => onChange({ updatedAssetIds: ids }),
  };
}
