import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const loadConfig = require('../app.config.js');
const previousExpoTv = process.env.EXPO_TV;

afterEach(() => {
  if (previousExpoTv === undefined) delete process.env.EXPO_TV;
  else process.env.EXPO_TV = previousExpoTv;
});

describe('TV Expo config', () => {
  it('keeps the regular phone media configuration', () => {
    delete process.env.EXPO_TV;
    const config = loadConfig().expo;

    expect(config.orientation).toBe('default');
    expect(config.android.permissions).toContain('android.permission.READ_MEDIA_IMAGES');
    expect(config.android.blockedPermissions).toBeUndefined();
    expect(config.plugins).toContain('expo-background-task');
    expect(config.plugins.some((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-media-library')).toBe(true);
  });

  it('keeps the Room constructor WorkManager calls at Android release startup', () => {
    delete process.env.EXPO_TV;
    const plugin = loadConfig().expo.plugins.find((entry) => entry[0] === 'expo-build-properties');
    expect(plugin?.[1].android).toMatchObject({
      enableMinifyInReleaseBuilds: true,
      extraProguardRules: expect.stringContaining(
        '-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }'
      ),
    });
  });

  it('switches TV builds to landscape and removes phone media access', () => {
    process.env.EXPO_TV = '1';
    const config = loadConfig().expo;

    expect(config.orientation).toBe('landscape');
    expect(config.android.permissions).toBeUndefined();
    expect(config.android.blockedPermissions).toContain('android.permission.READ_MEDIA_IMAGES');
    expect(config.plugins).not.toContain('expo-background-task');
    expect(config.plugins.some((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-media-library')).toBe(false);
  });
});
