const { createHash } = require('node:crypto');
const { copyFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { withFinalizedMod } = require('expo/config-plugins');

// Expo ships the Gradle 9.3.1 wrapper JAR and downloads Gradle 9.4.1.
// Check both against https://gradle.org/release-checksums/ on template changes.
const wrapperHash = 'b3a875ddc1f044746e1b1a55f645584505f4a10438c1afea9f15e92a7c42ec13';
const distributionHash = '2ab2958f2a1e51120c326cad6f385153bb11ee93b3c216c5fccebfdfbb7ec6cb';
const distribution = 'https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip';

function pinDistribution(properties) {
  const urls = properties.match(/^[ \t]*distributionUrl\b.*$/gm);
  if (urls?.length !== 1 || urls[0] !== `distributionUrl=${distribution}`) {
    throw new Error('Gradle distribution changed. Review the URL and checksum together.');
  }
  const checksum = `distributionSha256Sum=${distributionHash}`;
  const hashes = properties.match(/^[ \t]*distributionSha256Sum\b.*$/gm);
  if (!hashes) return `${properties.trimEnd()}\n${checksum}\n`;
  if (hashes.length !== 1 || hashes[0] !== checksum) throw new Error('Gradle checksum mismatch.');
  return properties;
}

function secureAndroid(android) {
  const wrapper = join(android, 'gradle', 'wrapper');
  const jar = readFileSync(join(wrapper, 'gradle-wrapper.jar'));
  if (createHash('sha256').update(jar).digest('hex') !== wrapperHash) {
    throw new Error('Unrecognized Gradle wrapper JAR. Verify it against the Gradle release checksums.');
  }
  const path = join(wrapper, 'gradle-wrapper.properties');
  const properties = readFileSync(path, 'utf8');
  const pinned = pinDistribution(properties);
  if (pinned !== properties) writeFileSync(path, pinned);

  copyFileSync(
    join(__dirname, '../gradle/verification-metadata.xml'),
    join(android, 'gradle/verification-metadata.xml')
  );

  // Expo's template otherwise signs release APKs with the public debug key.
  const buildPath = join(android, 'app/build.gradle');
  const build = readFileSync(buildPath, 'utf8');
  const unsigned = build.replace(/(\brelease\s*\{[^{}]*?)signingConfig signingConfigs\.debug/, '$1signingConfig null');
  if (unsigned !== build) writeFileSync(buildPath, unsigned);
}

module.exports = (config) =>
  withFinalizedMod(config, [
    'android',
    (mod) => {
      secureAndroid(mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);
module.exports.pinDistribution = pinDistribution;

// expo run reuses an existing project without invoking prebuild.
if (require.main === module) {
  const android = join(__dirname, '../android');
  if (existsSync(android)) secureAndroid(android);
}
