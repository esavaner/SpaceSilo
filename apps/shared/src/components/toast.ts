import { toast as serverToast } from 'sonner-native';
import { withToastHistory } from './toast-history';

export { Toaster } from 'sonner-native';
export { serverToast };
export const toast = withToastHistory(serverToast);
export { subscribeToasts, recordToast, type ToastMessage } from './toast-history';
export type { ToasterProps } from 'sonner-native';
