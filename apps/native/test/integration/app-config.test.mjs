import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeWidgetAssets } from '../../scripts/export-tv.mjs';

const require = createRequire(import.meta.url);
const loadConfig = require('../../app.config.js');
afterEach(() => vi.unstubAllEnvs());

function expoConfig(tv = false) {
  vi.stubEnv('EXPO_TV', tv ? '1' : undefined);
  return loadConfig().expo;
}

const pluginOptions = (config, name) => config.plugins.find((plugin) => plugin[0] === name)?.[1];

function expectPngSize(file, width, height) {
  const png = readFileSync(file);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)], String(file)).toEqual([width, height]);
}

describe('Expo config', () => {
  it('exports launcher icons at the sizes used by the TV widgets', async () => {
    using tizen = mkdtempDisposableSync(join(tmpdir(), 'stowfinch-tizen-'));
    await writeWidgetAssets('tizen', tizen.path);
    expectPngSize(join(tizen.path, 'icon.png'), 117, 117);

    using webos = mkdtempDisposableSync(join(tmpdir(), 'stowfinch-webos-'));
    await writeWidgetAssets('webos', webos.path);
    const manifest = JSON.parse(readFileSync(join(webos.path, 'appinfo.json'), 'utf8'));
    expectPngSize(join(webos.path, manifest.icon), 80, 80);
    expectPngSize(join(webos.path, manifest.largeIcon), 130, 130);
  });

  it('keeps TV assets relative to index.html without changing hosted web exports', () => {
    for (const target of ['tizen', 'webos']) {
      vi.stubEnv('EXPO_PUBLIC_TV_WIDGET', target);
      const widget = expoConfig();
      expect(widget.web.output).toBe('single');
      expect(widget.experiments.baseUrl).toBe('.');
    }
    vi.stubEnv('EXPO_PUBLIC_TV_WIDGET', undefined);
    const hosted = expoConfig();
    expect(hosted.web.output).toBe('static');
    expect(hosted.experiments.baseUrl).toBeUndefined();
  });

  it('configures Apple TV artwork and leaves phone-only plugins out of the tvOS build', () => {
    const config = expoConfig(true);
    const { appleTVImages: art } = pluginOptions(config, '@react-native-tvos/config-tv');
    for (const [asset, width, height] of [
      [art.iconLayers, 1280, 768],
      [art.iconSmallLayers, 400, 240],
      [art.iconSmall2xLayers, 800, 480],
      [art.topShelf, 1920, 720],
      [art.topShelf2x, 3840, 1440],
      [art.topShelfWide, 2320, 720],
      [art.topShelfWide2x, 4640, 1440],
    ]) {
      for (const file of typeof asset === 'string' ? [asset] : [asset.front, asset.back]) {
        expectPngSize(new URL('../../' + file, import.meta.url), width, height);
      }
    }
    expect(config.plugins).toContain('./plugins/with-apple-tv');
    expect(config.plugins).not.toContain('expo-notifications');
    expect(config.plugins).not.toContain('expo-sharing');
    expect(config.ios.bundleIdentifier).toBe('com.stowfinch.app');
    const phone = expoConfig();
    expect(phone.plugins).not.toContain('./plugins/with-apple-tv');
    expect(phone.plugins).toContain('expo-notifications');
    expect(phone.plugins).toContain('expo-sharing');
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

  it('checks Android build integrity and preserves the WorkManager constructor in release builds', () => {
    const config = expoConfig();
    expect(config.plugins).toContain('./plugins/with-build-integrity');
    expect(pluginOptions(config, 'expo-build-properties').android).toMatchObject({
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

describe('Gradle wrapper integrity', () => {
  const withIntegrity = require('../../plugins/with-build-integrity.js');
  const url = 'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip\r\n';

  it('pins the Gradle distribution once and rejects changed or ambiguous wrapper inputs', () => {
    const { pinDistribution } = withIntegrity;
    const pinned = pinDistribution(url);
    expect(pinned).toMatch(/distributionSha256Sum=[a-f0-9]{64}/);
    expect(pinDistribution(pinned)).toBe(pinned);
    expect(() => pinDistribution(url.replace('9.4.1', '9.5.0'))).toThrow('distribution');
    expect(() => pinDistribution(url + ' distributionUrl = unknown')).toThrow('distribution');
    expect(() => pinDistribution(url + 'distributionSha256Sum=wrong')).toThrow('checksum');
    expect(() => pinDistribution(pinned + 'distributionSha256Sum=wrong')).toThrow('checksum');
  });

  it('rejects an unknown wrapper JAR during Expo prebuild', async () => {
    using android = mkdtempDisposableSync(join(tmpdir(), 'stowfinch-gradle-'));
    const wrapper = join(android.path, 'gradle/wrapper');
    mkdirSync(wrapper, { recursive: true });
    writeFileSync(join(wrapper, 'gradle-wrapper.jar'), 'unexpected binary');
    const { finalized } = withIntegrity({}).mods.android;
    await expect(finalized({ modRequest: { platformProjectRoot: android.path } })).rejects.toThrow('wrapper JAR');
  });
});
