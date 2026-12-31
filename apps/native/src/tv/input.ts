const remoteKeys = [
  'left',
  'right',
  'up',
  'down',
  'select',
  'playPause',
  'play',
  'pause',
  'stop',
  'fastForward',
  'rewind',
  'previous',
  'next',
] as const;

export type TVKey = (typeof remoteKeys)[number] | 'back';

export function nativeTVKey(
  { eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number | string },
  platform: string
): TVKey | undefined {
  // Both Android TV and tvOS report completed taps on key-up. Siri Remote
  // swipes are separate gesture events. Menu belongs to the modal or BackHandler.
  if (Number(eventKeyAction) === 0) return;
  if (platform === 'ios') {
    if (eventType === 'swipeLeft') return 'left';
    if (eventType === 'swipeRight') return 'right';
    if (eventType === 'swipeUp') return 'up';
    if (eventType === 'swipeDown') return 'down';
  }
  return remoteKeys.find((key) => key === eventType);
}

const browserKeys = new Map<string, TVKey>([
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['Enter', 'select'],
  ['BrowserBack', 'back'],
  ['Escape', 'back'],
  ['MediaPlayPause', 'playPause'],
  ['MediaPlay', 'play'],
  ['MediaPause', 'pause'],
  ['MediaStop', 'stop'],
  ['MediaFastForward', 'fastForward'],
  ['MediaRewind', 'rewind'],
  ['MediaTrackPrevious', 'previous'],
  ['MediaTrackNext', 'next'],
]);

// Capture the entry URL before login and Gallery redirects replace its query string.
export function webTVMode(userAgent: string, search: string) {
  const tv = new URLSearchParams(search).get('tv');
  if (tv === 'vidaa-app') return 'vidaa-app';
  if (tv === 'vidaa' || /\bVIDAA\b/i.test(userAgent)) return 'vidaa';
  if (tv === 'tizen' || (/\bTizen\b/i.test(userAgent) && /\bSmart[- ]?TV\b/i.test(userAgent))) return 'tizen';
  if (tv === 'webos' || /\b(?:Web0S|WebOS[ .-]?TV)\b/i.test(userAgent)) return 'webos';
  if (tv === '1' || /\bSmart[- ]?TV\b/i.test(userAgent)) return 'browser';
}

const widget = process.env.EXPO_PUBLIC_TV_WIDGET;
export const webTV =
  typeof window !== 'undefined' && window.location
    ? widget === 'tizen' || widget === 'webos'
      ? widget
      : webTVMode(window.navigator?.userAgent ?? '', window.location.search)
    : undefined;

// Some remotes only supply keyCode. The web TV targets share the basic codes.
const numericKeys = new Map<number, TVKey>([
  [37, 'left'],
  [38, 'up'],
  [39, 'right'],
  [40, 'down'],
  [13, 'select'],
  [415, 'play'],
  [19, 'pause'],
  [413, 'stop'],
  [417, 'fastForward'],
  [412, 'rewind'],
]);
const tizenKeys = new Map<number, TVKey>([
  [10009, 'back'],
  [10252, 'playPause'],
  [10232, 'previous'],
  [10233, 'next'],
]);

export function webTVKey(event: KeyboardEvent, mode = webTV) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing)
    return;
  const key = browserKeys.get(event.key);
  if (key) return key;
  if (mode === 'tizen') return tizenKeys.get(event.keyCode) ?? numericKeys.get(event.keyCode);
  if (mode === 'webos') return event.keyCode === 461 ? 'back' : numericKeys.get(event.keyCode);
  if (mode !== 'vidaa' && mode !== 'vidaa-app') return;
  if (event.key === 'Backspace' || event.keyCode === 8) {
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable || target?.matches?.('input,textarea')) return;
    return 'back';
  }
  return event.keyCode === 463 ? 'playPause' : numericKeys.get(event.keyCode);
}
