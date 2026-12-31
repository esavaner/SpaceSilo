type Tizen = {
  application?: { getCurrentApplication(): { exit(): void } };
  tvinputdevice?: { registerKey(name: string): void; unregisterKey(name: string): void };
};

// Samsung's Internet browser has the same TV user agent but no device APIs.
const tizen = typeof window !== 'undefined' ? (window as Window & { tizen?: Tizen }).tizen : undefined;
const application = tizen?.application;
export const exitTizen = application ? () => application.getCurrentApplication().exit() : undefined;

export function registerTizenKeys() {
  const input = tizen?.tvinputdevice;
  if (!input) return;
  const registered: string[] = [];
  // Arrows, Select and Return are mandatory. Optional keys vary by remote.
  for (const name of [
    'MediaPlayPause',
    'MediaPlay',
    'MediaPause',
    'MediaStop',
    'MediaFastForward',
    'MediaRewind',
    'MediaTrackPrevious',
    'MediaTrackNext',
  ]) {
    try {
      input.registerKey(name);
      registered.push(name);
    } catch {
      // One unsupported key must not disable the other playback controls.
    }
  }
  return () => {
    for (const name of registered) input.unregisterKey(name);
  };
}
