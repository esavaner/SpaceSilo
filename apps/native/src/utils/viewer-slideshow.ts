import type { ViewerFileKind } from '@repo/shared/common';
import type { TVKey } from '@/tv/input';

const DEFAULT_SLIDESHOW_DURATION_SECONDS = 5;
export const SLIDESHOW_DURATION_OPTIONS = [3, 5, 10, 15, 30, 60] as const;

export const resolveSlideshowDurationSeconds = (value?: number | string | null) => {
  const seconds = Number(value);
  return SLIDESHOW_DURATION_OPTIONS.some((option) => option === seconds) ? seconds : DEFAULT_SLIDESHOW_DURATION_SECONDS;
};

export const getSlideshowAdvanceIndex = (index: number, itemCount: number, direction: -1 | 1 = 1) => {
  if (itemCount <= 0) return 0;
  return (index + direction + itemCount) % itemCount;
};

export const getTvViewerAction = (key: TVKey, controlsFocused: boolean, content: ViewerFileKind | undefined) => {
  switch (key) {
    case 'up':
    case 'down':
      return controlsFocused ? 'focus-content' : 'focus-controls';
    case 'left':
      return controlsFocused ? null : 'previous';
    case 'right':
      return controlsFocused ? null : 'next';
    case 'select':
      if (controlsFocused) return null;
      if (content === 'video') return 'playPause';
      return content === 'image' ? 'toggle-controls' : 'focus-controls';
    default:
      return key;
  }
};
