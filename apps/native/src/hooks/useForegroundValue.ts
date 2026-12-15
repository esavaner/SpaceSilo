import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

// Device settings can change while the screen stays mounted.
export function useForegroundValue<T>(read: () => Promise<T>, enabled = true) {
  const [value, setValue] = useState<T | null>();

  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const result = await read();
        if (current === revision) setValue(result);
      } catch (error) {
        console.warn('Could not read device settings', error);
        if (current === revision) setValue(null);
      }
    };
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      revision++;
      subscription.remove();
    };
  }, [enabled, read]);

  return value;
}
