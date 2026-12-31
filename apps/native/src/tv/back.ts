import { useEffect, useEffectEvent } from 'react';
import { BackHandler, Platform, TVEventControl } from 'react-native';

let menuListeners = 0;

// tvOS should handle Menu at the root. Install its recognizer only while a
// screen can go back, and let BackHandler dispatch to the topmost listener.
export function useNativeBack(enabled: boolean, onBack: () => void) {
  const handleBack = useEffectEvent(onBack);
  useEffect(() => {
    if (!enabled || Platform.OS === 'web') return;
    const appleTV = Platform.OS === 'ios' && Platform.isTV;
    if (appleTV && menuListeners++ === 0) TVEventControl.enableTVMenuKey();
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => {
      subscription.remove();
      if (appleTV && --menuListeners === 0) TVEventControl.disableTVMenuKey();
    };
  }, [enabled]);
}
