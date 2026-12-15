export const DEFAULT_SLIDESHOW_DURATION_SECONDS = 5;
export const SLIDESHOW_DURATION_OPTIONS = [3, 5, 10, 15, 30, 60] as const;

export const resolveSlideshowDurationSeconds = (value?: number | string | null) => {
  const seconds = Number(value);
  return SLIDESHOW_DURATION_OPTIONS.some((option) => option === seconds) ? seconds : DEFAULT_SLIDESHOW_DURATION_SECONDS;
};

export const getSlideshowAdvanceIndex = (index: number, itemCount: number, direction: -1 | 1 = 1) => {
  if (itemCount <= 0) return 0;
  return (index + direction + itemCount) % itemCount;
};

export const getTvViewerAction = (
  { eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number | string },
  controlsFocused: boolean,
  platform: string,
  imageActive: boolean
) => {
  // Android TV modals emit key-up events by default, unlike tvOS.
  if (Number(eventKeyAction) === (platform === 'android' ? 0 : 1)) return null;
  if (eventType === 'up' || eventType === 'down') {
    return controlsFocused ? 'focus-content' : 'focus-controls';
  }
  if (controlsFocused) return null;
  if (eventType === 'left') return 'previous';
  if (eventType === 'right') return 'next';
  if (eventType === 'select') return imageActive ? 'toggle-controls' : 'focus-controls';
  return null;
};
