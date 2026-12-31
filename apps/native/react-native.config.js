const tv = process.env.EXPO_TV === '1' || process.env.EXPO_TV === 'true';

// The Markdown renderer and its generated native views are iOS-only.
module.exports = {
  dependencies: tv
    ? {
        'react-native-enriched-markdown': { platforms: { ios: null } },
        'expo-media-library': { platforms: { ios: null } },
      }
    : {},
};
