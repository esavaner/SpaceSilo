import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SLIDESHOW_DURATION_SECONDS,
  getSlideshowAdvanceIndex,
  getTvViewerAction,
  resolveSlideshowDurationSeconds,
} from '../src/utils/viewer-slideshow';

describe('viewer slideshow', () => {
  it('accepts supported local durations and falls back for invalid values', () => {
    expect(resolveSlideshowDurationSeconds('15')).toBe(15);
    expect(resolveSlideshowDurationSeconds(7)).toBe(DEFAULT_SLIDESHOW_DURATION_SECONDS);
    expect(resolveSlideshowDurationSeconds(null)).toBe(DEFAULT_SLIDESHOW_DURATION_SECONDS);
  });

  it('wraps automatic slideshow navigation', () => {
    expect(getSlideshowAdvanceIndex(0, 3)).toBe(1);
    expect(getSlideshowAdvanceIndex(2, 3)).toBe(0);
    expect(getSlideshowAdvanceIndex(0, 0)).toBe(0);
  });

  it('separates TV photo navigation from control focus navigation', () => {
    expect(getTvViewerAction('left', false)).toBe('previous');
    expect(getTvViewerAction('right', false)).toBe('next');
    expect(getTvViewerAction('up', false)).toBe('focus-controls');
    expect(getTvViewerAction('down', true)).toBe('focus-content');
    expect(getTvViewerAction('left', true)).toBeNull();
    expect(getTvViewerAction('select', false)).toBe('focus-controls');
  });
});
