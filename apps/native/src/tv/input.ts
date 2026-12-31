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

export function webTVKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing)
    return;
  return browserKeys.get(event.key);
}

// VIDAA, Samsung and LG identify their TV browsers explicitly. Tizen also runs on phones and watches.
export const isTVBrowser = (userAgent: string) => /\b(?:Smart[- ]?TV|VIDAA|Web0S|WebOS[ .-]?TV)\b/i.test(userAgent);
