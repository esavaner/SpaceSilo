import { storage } from './storage';
import { resolveSlideshowDurationSeconds } from './viewer-slideshow';

const SLIDESHOW_DURATION_KEY = 'viewer-slideshow-duration';

export const getSlideshowDurationSeconds = () =>
  resolveSlideshowDurationSeconds(storage.getSync(SLIDESHOW_DURATION_KEY));

export const setSlideshowDurationSeconds = (seconds: number) =>
  storage.set(SLIDESHOW_DURATION_KEY, String(resolveSlideshowDurationSeconds(seconds)));
