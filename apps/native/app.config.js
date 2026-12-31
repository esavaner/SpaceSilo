const en = require('./src/i18n/locales/en.json');
const { darkColors, lightColors } = require('../shared/src/config/colors.ts');

const appId = 'com.stowfinch.app';
const slug = 'stowfinch';
const launcher = './src/assets/images/launcher';
const appleArt = './src/assets/images/apple-tv';
const iconLayers = (scale) => ({ front: `${appleArt}/front${scale}.png`, back: `${appleArt}/back${scale}.png` });
const appleTVImages = {
  iconLayers: iconLayers(''),
  iconSmallLayers: iconLayers('-small'),
  iconSmall2xLayers: iconLayers('-small@2x'),
  topShelf: `${appleArt}/shelf.png`,
  topShelf2x: `${appleArt}/shelf@2x.png`,
  topShelfWide: `${appleArt}/shelf-wide.png`,
  topShelfWide2x: `${appleArt}/shelf-wide@2x.png`,
};

const blockedTVPermissions = [
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
];

module.exports = () => {
  const isTV = process.env.EXPO_TV === '1' || process.env.EXPO_TV === 'true';
  const widget = process.env.EXPO_PUBLIC_TV_WIDGET;

  return {
    expo: {
      name: en.nav.app,
      slug,
      version: '0.0.1',
      orientation: isTV ? 'landscape' : 'default',
      icon: `${launcher}/icon.png`,
      scheme: slug,
      userInterfaceStyle: 'automatic',
      ios: {
        bundleIdentifier: appId,
        supportsTablet: true,
      },
      android: {
        adaptiveIcon: {
          backgroundColor: lightColors.surface.default,
          foregroundImage: `${launcher}/android-icon-foreground.png`,
          monochromeImage: `${launcher}/android-icon-monochrome.png`,
        },
        predictiveBackGestureEnabled: false,
        blockedPermissions: isTV ? blockedTVPermissions : ['android.permission.READ_MEDIA_AUDIO'],
        package: appId,
      },
      web: {
        bundler: 'metro',
        output: widget ? 'single' : 'static',
        favicon: `${launcher}/favicon.png`,
      },
      plugins: [
        ...(isTV ? ['./plugins/with-apple-tv'] : []),
        './plugins/with-build-integrity',
        ['expo-router', { asyncRoutes: { web: widget ? false : 'production' } }],
        [
          'expo-build-properties',
          {
            ...(isTV && { ios: { buildReactNativeFromSource: true, usePrecompiledModules: false } }),
            android: {
              enableMinifyInReleaseBuilds: true,
              // Room calls this constructor by reflection during WorkManager startup.
              extraProguardRules: '-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }',
            },
          },
        ],
        [
          'expo-splash-screen',
          {
            image: '../shared/src/assets/brand/perch.png',
            imageWidth: 144,
            resizeMode: 'contain',
            backgroundColor: lightColors.surface.default,
            dark: { backgroundColor: darkColors.surface.default },
          },
        ],
        'expo-font',
        'expo-localization',
        'expo-secure-store',
        'expo-image',
        ...(isTV
          ? []
          : [
              'expo-notifications',
              'expo-sharing',
              'expo-background-task',
              [
                'expo-media-library',
                {
                  granularPermissions: ['photo', 'video'],
                  photosPermission: en.phone.permission.prompt,
                  savePhotosPermission: false,
                },
              ],
            ]),
        'expo-video',
        [
          '@react-native-tvos/config-tv',
          { androidTVBanner: `${launcher}/tv-banner.png`, appleTVImages, tvosDeploymentTarget: '16.4' },
        ],
      ],
      experiments: {
        ...(widget && { baseUrl: '.' }),
        typedRoutes: true,
        reactCompiler: true,
        onDemandFilesystem: false,
      },
    },
  };
};
