import { toast as display } from '@repo/shared/native/toast';
import { toastHistory } from '@/constants/toast-history';

type ToastEvent = keyof typeof toastHistory;
type ToastOptions = { id?: string | number; description?: string; accounts?: string[] };
type ToastMessage = {
  tone: 'info' | 'success' | 'warning' | 'error';
  title: string;
  description?: string;
  accounts?: string[];
};

type Listener = (message: ToastMessage) => void;
const listeners = new Set<Listener>();

export function subscribeToasts(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordToast(event: ToastEvent, message: ToastMessage) {
  if (!toastHistory[event]) return;
  for (const listener of listeners) listener(message);
}

function show(tone: ToastMessage['tone']) {
  return (event: ToastEvent, title: string, options?: ToastOptions) => {
    const { accounts, ...presentation } = options ?? {};
    const id = options ? display[tone](title, presentation) : display[tone](title);
    recordToast(event, { tone, title, description: presentation.description, accounts });
    return id;
  };
}

export const toast = {
  info: show('info'),
  success: show('success'),
  warning: show('warning'),
  error: show('error'),
};
