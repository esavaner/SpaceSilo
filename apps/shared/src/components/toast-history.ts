export type ToastMessage = {
  tone: 'info' | 'success' | 'warning' | 'error' | 'loading';
  title: string;
  description?: string;
};

type Listener = (message: ToastMessage) => void;
const listeners = new Set<Listener>();

export function subscribeToasts(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordToast(message: ToastMessage) {
  for (const listener of listeners) listener(message);
}

// Capture the displayed text once, before Sonner stacks or dismisses it. Actions stay in the live toast.
function observe<Title, Options extends { description?: unknown }>(
  show: (title: Title, options?: Options) => string | number,
  tone: ToastMessage['tone']
) {
  return (title: Title, options?: Options) => {
    const id = show(title, options);
    if (typeof title === 'string') {
      const description = typeof options?.description === 'string' ? options.description : undefined;
      recordToast({ tone, title, description });
    }
    return id;
  };
}

type Show = (title: string, options?: { description?: string }) => string | number;

export function withToastHistory<T extends Show & Record<ToastMessage['tone'], Show>>(show: T) {
  return Object.assign(observe(show, 'info'), show, {
    info: observe(show.info, 'info'),
    success: observe(show.success, 'success'),
    warning: observe(show.warning, 'warning'),
    error: observe(show.error, 'error'),
    loading: observe(show.loading, 'loading'),
  });
}
