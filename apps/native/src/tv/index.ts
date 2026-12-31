import { Platform } from 'react-native';
import { webTV } from './input';
export { installTVNavigation } from './navigation';
export { TVRemote } from './remote';
export { webTVKey, type TVKey } from './input';

// Presentation only. Permissions, storage and media still depend on the actual OS.
export const isTV = () => (Platform.OS === 'web' ? !!webTV : !!Platform.isTV);
