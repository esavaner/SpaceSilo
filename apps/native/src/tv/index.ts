import { Platform } from 'react-native';
import { isTVBrowser } from './input';
export { installTVNavigation } from './navigation';
export { TVRemote } from './remote';
export { webTVKey, type TVKey } from './input';

// Capture the entry URL before login and Gallery redirects replace its query string.
const webTV =
  Platform.OS === 'web' &&
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location?.search).get('tv') === '1' || isTVBrowser(window.navigator?.userAgent ?? ''));

// Presentation only. Permissions, storage and media still depend on the actual OS.
export const isTV = () => (Platform.OS === 'web' ? webTV : !!Platform.isTV);
