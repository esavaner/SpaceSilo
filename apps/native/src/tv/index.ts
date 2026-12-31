import { useEffect, useId, useRef } from 'react';
import { Platform } from 'react-native';
import { webTV } from './input';
export { activeTVRouteButton, installTVNavigation } from './navigation';
export { TVRemote } from './remote';
export { useNativeBack } from './back';
export { webTVKey, type TVKey } from './input';

// Presentation only. Permissions, storage and media still depend on the actual OS.
export const isTV = () => (Platform.OS === 'web' ? !!webTV : !!Platform.isTV);

// Browsers drop focus when a button is temporarily disabled or replaced by a form.
export function useTVReturnFocus(unavailable: boolean) {
  const id = useId();
  const previous = useRef(unavailable);
  useEffect(() => {
    if (webTV && previous.current && !unavailable && document.activeElement === document.body) {
      document.getElementById(id)?.focus();
    }
    previous.current = unavailable;
  }, [id, unavailable]);
  return webTV ? { nativeID: id } : {};
}
