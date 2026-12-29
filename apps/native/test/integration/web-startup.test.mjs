import { createElement, useLayoutEffect } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { stubNativeModule } from '../fixtures/native-module.mjs';
import { createTestRoot } from '../fixtures/react-root.mjs';

it('mounts the saved theme and startup modal after hydration even while fonts are loading', async () => {
  const events = [];
  // Metro resolves the font require to an asset ID. Node would parse the font as JavaScript.
  stubNativeModule('../../src/assets/fonts/Inter-Variable.ttf', 1);
  vi.doMock('react-native', () => ({ Platform: { OS: 'web' } }));
  const useFonts = vi.fn(() => [false]);
  vi.doMock('expo-font', () => ({ useFonts }));
  vi.doMock('expo-splash-screen', () => ({ preventAutoHideAsync() {} }));
  vi.doMock('@/hooks/useStartupPermissions', () => ({ useStartupPermissions: () => true }));
  vi.doMock('@/utils/storage', () => ({ storage: { getSync: () => 'dark' } }));
  vi.doMock('react-i18next');
  vi.doMock('@repo/shared/native', () => ({
    ThemeModeProvider({ initialMode, children }) {
      events.push(initialMode);
      return children;
    },
    Loader({ fullPage }) {
      if (fullPage) events.push('modal');
      return null;
    },
  }));
  for (const name of [
    'expo-router',
    'react-native-reanimated',
    'react-native-gesture-handler',
    'react-native-safe-area-context',
    '@repo/shared/native/toast',
    '@/i18n',
    '@/lib/home',
    '@/components/navigation',
    '@/components/UploadOverlays',
    '@/hooks/useNotifications',
    '@/providers/QueryProvider',
    '@/providers/ServerProvider',
    '@/providers/FileUploadProvider',
    '@/providers/TransferProvider',
    '@/providers/DeviceMediaUploadProvider',
    '@/providers/DeviceMediaSyncProvider',
  ])
    vi.doMock(name, () => ({}));

  const { default: RootLayout } = await import('@/app/_layout');
  function Page() {
    useLayoutEffect(() => {
      events.push('commit');
    }, []);
    return createElement(RootLayout);
  }
  renderToString(createElement(Page));
  expect(useFonts).toHaveBeenCalled();
  expect(events).toEqual([]);

  // A window check alone would skip export but still mount the portal on the first client render.
  await createTestRoot().render(createElement(Page));
  expect(events).toEqual(['commit', 'dark', 'modal']);
});
