const en = require('./src/i18n/locales/en.json');

const appId = 'com.stowfinch.app';
const slug = 'stowfinch';
const brandBackground = '#f0efeb';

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

  return {
    expo: {
      name: en.nav.app,
      slug,
      version: '0.0.1',
      orientation: isTV ? 'landscape' : 'default',
      icon: './src/assets/images/icon.png',
      scheme: slug,
      userInterfaceStyle: 'automatic',
      ios: {
        bundleIdentifier: appId,
        supportsTablet: true,
        icon: {
          light: './src/assets/images/icon.png',
          dark: './src/assets/images/icon-dark.png',
        },
      },
      android: {
        adaptiveIcon: {
          backgroundColor: brandBackground,
          foregroundImage: './src/assets/images/android-icon-foreground.png',
          monochromeImage: './src/assets/images/android-icon-monochrome.png',
        },
        predictiveBackGestureEnabled: false,
        blockedPermissions: isTV ? blockedTVPermissions : ['android.permission.READ_MEDIA_AUDIO'],
        package: appId,
      },
      web: {
        bundler: 'metro',
        output: 'static',
        favicon: './src/assets/images/favicon.png',
      },
      plugins: [
        './plugins/with-build-integrity',
        ['expo-router', { asyncRoutes: { web: 'production' } }],
        [
          'expo-build-properties',
          {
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
            image: './src/assets/images/splash.png',
            imageWidth: 144,
            resizeMode: 'contain',
            backgroundColor: brandBackground,
            dark: {
              image: './src/assets/images/splash-dark.png',
              backgroundColor: '#0f0f0f',
            },
          },
        ],
        'expo-font',
        'expo-localization',
        'expo-secure-store',
        'expo-image',
        'expo-notifications',
        ...(isTV
          ? []
          : [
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
        'expo-sharing',
        ['@react-native-tvos/config-tv', { androidTVBanner: './src/assets/images/tv-banner.png' }],
      ],
      experiments: {
        typedRoutes: true,
        reactCompiler: true,
        onDemandFilesystem: false,
      },
    },
  };
};
