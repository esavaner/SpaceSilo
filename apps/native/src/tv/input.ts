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
  // Android TV modals deliver key-up, tvOS delivers key-down. Back belongs to the modal or BackHandler.
  if (Number(eventKeyAction) === (platform === 'android' ? 0 : 1)) return;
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
// Only an explicit launcher URL should take ownership of closing the TV window.
export function webTVMode(userAgent: string, search: string) {
  const tv = new URLSearchParams(search).get('tv');
  if (tv === 'vidaa-app') return 'vidaa-app';
  if (tv === 'vidaa' || /\bVIDAA\b/i.test(userAgent)) return 'vidaa';
  if (tv === '1' || /\b(?:Smart[- ]?TV|Web0S|WebOS[ .-]?TV)\b/i.test(userAgent)) return 'browser';
}

export const webTV =
  typeof window !== 'undefined' && window.location
    ? webTVMode(window.navigator?.userAgent ?? '', window.location.search)
    : undefined;

// VIDAA Web App Development Technical Guide, section 5.2. Some remotes only supply keyCode.
const vidaaKeys = new Map<number, TVKey>([
  [37, 'left'],
  [38, 'up'],
  [39, 'right'],
  [40, 'down'],
  [13, 'select'],
  [8, 'back'],
  [415, 'play'],
  [19, 'pause'],
  [463, 'playPause'],
  [413, 'stop'],
  [417, 'fastForward'],
  [412, 'rewind'],
]);

export function webTVKey(event: KeyboardEvent, mode = webTV) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing)
    return;
  const key = browserKeys.get(event.key);
  if (key || (mode !== 'vidaa' && mode !== 'vidaa-app')) return key;
  const remote = event.key === 'Backspace' ? 'back' : vidaaKeys.get(event.keyCode);
  if (remote === 'back') {
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable || target?.matches?.('input,textarea')) return;
  }
  return remote;
}
