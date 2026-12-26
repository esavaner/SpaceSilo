import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { darkColors, lightColors } from '../../shared/src/config/colors';

const require = createRequire(import.meta.url);
const loadConfig = require('../app.config.js');
afterEach(() => vi.unstubAllEnvs());

describe('Expo config', () => {
  it.each(['0', '1'])('uses the Stowfinch app identity with EXPO_TV=%s', (tv) => {
    vi.stubEnv('EXPO_TV', tv);
    const config = loadConfig().expo;
    expect(config).toMatchObject({
      name: 'Stowfinch',
      slug: 'stowfinch',
      scheme: 'stowfinch',
      android: { package: 'com.stowfinch.app' },
      ios: { bundleIdentifier: 'com.stowfinch.app' },
    });
  });

  it('opens Sync from Android backup notifications using the registered scheme', () => {
    const service = new URL(
      '../modules/media-sync/android/src/main/java/expo/modules/mediasync/BackupService.kt',
      import.meta.url
    );
    expect(readFileSync(service, 'utf8')).toContain(`${loadConfig().expo.scheme}:///sync`);
  });

  it('uses separate Perch icons and splash artwork for both themes', () => {
    const config = loadConfig().expo;
    const splash = config.plugins.find((plugin) => plugin[0] === 'expo-splash-screen')[1];
    expect(splash.backgroundColor).toBe(lightColors.surface.default);
    expect(splash.dark.backgroundColor).toBe(darkColors.surface.default);
    expect(splash.image).not.toBe(splash.dark.image);
    expect(config.ios.icon.light).toBe(config.icon);
    expect(config.ios.icon.dark).not.toBe(config.icon);
    for (const path of [splash.image, splash.dark.image, config.icon, config.ios.icon.dark]) {
      expect(require.resolve('../' + path)).toMatch(/\.png$/);
    }
  });

  it('keeps the regular phone media configuration', () => {
    vi.stubEnv('EXPO_TV', undefined);
    const config = loadConfig().expo;

    expect(config.orientation).toBe('default');
    expect(config.android.blockedPermissions).toEqual(['android.permission.READ_MEDIA_AUDIO']);
    expect(config.plugins).toContain('expo-background-task');
    const media = config.plugins.find((plugin) => plugin[0] === 'expo-media-library');
    expect(media[1].granularPermissions).toEqual(['photo', 'video']);
    expect(media[1].photosPermission).toContain(config.name);
  });

  it('keeps the Room constructor WorkManager calls at Android release startup', () => {
    vi.stubEnv('EXPO_TV', undefined);
    const plugin = loadConfig().expo.plugins.find((entry) => entry[0] === 'expo-build-properties');
    expect(plugin?.[1].android).toMatchObject({
      enableMinifyInReleaseBuilds: true,
      extraProguardRules: expect.stringContaining(
        '-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }'
      ),
    });
  });

  it('switches TV builds to landscape and removes phone media access', () => {
    vi.stubEnv('EXPO_TV', '1');
    const config = loadConfig().expo;

    expect(config.orientation).toBe('landscape');
    expect(config.android.permissions).toBeUndefined();
    expect(config.android.blockedPermissions).toContain('android.permission.READ_MEDIA_IMAGES');
    expect(config.plugins).not.toContain('expo-background-task');
    expect(config.plugins.some((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-media-library')).toBe(false);
  });
});
