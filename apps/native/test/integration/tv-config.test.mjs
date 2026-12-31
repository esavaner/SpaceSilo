import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const loadConfig = require('../../app.config.js');
afterEach(() => vi.unstubAllEnvs());

function expoConfig(tv = false) {
  vi.stubEnv('EXPO_TV', tv ? '1' : undefined);
  return loadConfig().expo;
}

const pluginOptions = (config, name) => config.plugins.find((plugin) => plugin[0] === name)?.[1];

describe('Expo config', () => {
  it('bundles widget assets relative to index.html without changing hosted web exports', () => {
    vi.stubEnv('EXPO_PUBLIC_TIZEN', '1');
    const widget = expoConfig();
    expect(widget.web.output).toBe('single');
    expect(widget.experiments.baseUrl).toBe('.');
    vi.stubEnv('EXPO_PUBLIC_TIZEN', undefined);
    expect(expoConfig().web.output).toBe('static');
    expect(expoConfig().experiments.baseUrl).toBeUndefined();
  });

  it('uses the installed app identity for Android backup links to Sync', () => {
    const config = expoConfig();
    expect(config).toMatchObject({
      scheme: 'stowfinch',
      android: { package: 'com.stowfinch.app' },
      ios: { bundleIdentifier: 'com.stowfinch.app' },
    });
    const service = new URL(
      '../../modules/media-sync/android/src/main/java/expo/modules/mediasync/BackupService.kt',
      import.meta.url
    );
    expect(readFileSync(service, 'utf8')).toContain(`${config.scheme}:///sync`);
  });

  it('resolves the launcher, splash, TV and browser assets from the app directory', () => {
    const config = expoConfig();
    const splash = pluginOptions(config, 'expo-splash-screen');
    const tv = pluginOptions(config, '@react-native-tvos/config-tv');
    const { foregroundImage, monochromeImage } = config.android.adaptiveIcon;
    for (const asset of [
      config.icon,
      foregroundImage,
      monochromeImage,
      splash.image,
      tv.androidTVBanner,
      config.web.favicon,
    ]) {
      expect(require.resolve('../../' + asset)).toMatch(/\.png$/);
    }
  });

  it('limits phone media access to photos and videos', () => {
    const config = expoConfig();
    expect(config.orientation).toBe('default');
    expect(config.android.blockedPermissions).toEqual(['android.permission.READ_MEDIA_AUDIO']);
    expect(config.plugins).toContain('expo-background-task');
    const media = pluginOptions(config, 'expo-media-library');
    expect(media.granularPermissions).toEqual(['photo', 'video']);
    expect(media.photosPermission).toContain(config.name);
  });

  it('keeps the Room constructor WorkManager calls at Android release startup', () => {
    expect(pluginOptions(expoConfig(), 'expo-build-properties').android).toMatchObject({
      enableMinifyInReleaseBuilds: true,
      extraProguardRules: expect.stringContaining(
        '-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }'
      ),
    });
  });

  it('switches TV builds to landscape and removes phone media access', () => {
    const config = expoConfig(true);
    expect(config.orientation).toBe('landscape');
    expect(config.android.permissions).toBeUndefined();
    expect(config.android.blockedPermissions).toContain('android.permission.READ_MEDIA_IMAGES');
    expect(config.plugins.flat()).not.toContain('expo-background-task');
    expect(config.plugins.flat()).not.toContain('expo-media-library');
  });
});
