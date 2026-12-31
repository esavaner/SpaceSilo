const { withEntitlementsPlist, withInfoPlist, withPodfile } = require('expo/config-plugins');
const en = require('../src/i18n/locales/en.json');

// Expo also applies default plugins from the installed dependencies during prebuild.
module.exports = (config) => {
  config = withEntitlementsPlist(config, (mod) => {
    delete mod.modResults['aps-environment'];
    return mod;
  });
  config = withInfoPlist(config, (mod) => {
    const info = mod.modResults;
    delete info.NSFaceIDUsageDescription;
    delete info.NSPhotoLibraryAddUsageDescription;
    delete info.NSPhotoLibraryUsageDescription;
    delete info.UIBackgroundModes;
    info.NSLocalNetworkUsageDescription = en.tv.localNetwork;
    return mod;
  });
  // Expo skips iOS-only pods such as media-sync and notifications automatically.
  // These phone background services also declare tvOS support.
  return withPodfile(config, (mod) => {
    mod.modResults.contents = mod.modResults.contents.replace(
      /^(\s*)use_expo_modules!$/m,
      "$1use_expo_modules! :exclude => ['expo-media-library', 'expo-background-task', 'expo-task-manager']"
    );
    return mod;
  });
};
