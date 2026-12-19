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
      name: 'SpaceSilo',
      slug: 'spacesilo',
      version: '0.0.1',
      orientation: isTV ? 'landscape' : 'default',
      icon: './src/assets/images/icon.png',
      scheme: 'expo54',
      userInterfaceStyle: 'automatic',
      ios: {
        supportsTablet: true,
      },
      android: {
        adaptiveIcon: {
          backgroundColor: '#E6F4FE',
          foregroundImage: './src/assets/images/android-icon-foreground.png',
          backgroundImage: './src/assets/images/android-icon-background.png',
          monochromeImage: './src/assets/images/android-icon-monochrome.png',
        },
        predictiveBackGestureEnabled: false,
        blockedPermissions: isTV ? blockedTVPermissions : ['android.permission.READ_MEDIA_AUDIO'],
        package: 'com.anonymous.expo54',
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
            imageWidth: 200,
            resizeMode: 'contain',
            backgroundColor: '#ffffff',
            dark: {
              backgroundColor: '#000000',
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
                  photosPermission:
                    'Allow SpaceSilo to read your photos and videos and verify whether they are backed up.',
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
