import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const require = createRequire(import.meta.url);
const withIntegrity = require('../../plugins/with-build-integrity.js');
const url = 'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip\r\n';

it('refreshes launcher resources and runs the integrity plugin before building for a device', () => {
  const { scripts } = require('../../package.json');
  expect(scripts.device).toContain('pnpm android');
  expect(scripts.android).toMatch(/expo prebuild .*--no-clean.*&& expo run:android/);
  expect(require('../../app.config.js')().expo.plugins).toContain('./plugins/with-build-integrity');
});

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
  const android = mkdtempSync(join(tmpdir(), 'stowfinch-gradle-'));
  onTestFinished(() => rmSync(android, { recursive: true, force: true }));
  const wrapper = join(android, 'gradle/wrapper');
  mkdirSync(wrapper, { recursive: true });
  writeFileSync(join(wrapper, 'gradle-wrapper.jar'), 'unexpected binary');
  const { finalized } = withIntegrity({}).mods.android;
  await expect(finalized({ modRequest: { platformProjectRoot: android } })).rejects.toThrow('wrapper JAR');
});
