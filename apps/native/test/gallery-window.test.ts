import { describe, expect, it } from 'vitest';
import { getGalleryRowWindow } from '../src/utils/gallery-window';

describe('native gallery row window', () => {
  it('keeps mounted tiles bounded as more photos are loaded', () => {
    for (const count of [100, 1000, 10000]) {
      const window = getGalleryRowWindow(count, 2, 100, 300, 2300, 1000);
      expect(window).toEqual({ start: 16, end: 34, height: Math.ceil(count / 2) * 100 });
      expect((window.end - window.start) * 2).toBe(36);
    }
  });

  it('does not mount distant groups above or below the viewport', () => {
    expect(getGalleryRowWindow(100, 2, 100, 5000, 0, 1000)).toEqual({ start: 0, end: 0, height: 5000 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 7000, 1000)).toEqual({ start: 50, end: 50, height: 5000 });
  });

  it('preserves partial final rows and recalculates after rotation', () => {
    expect(getGalleryRowWindow(21, 2, 100, 0, 900, 1000)).toEqual({ start: 5, end: 11, height: 1100 });
    expect(getGalleryRowWindow(21, 3, 80, 0, 400, 1000)).toEqual({ start: 1, end: 7, height: 560 });
  });

  it('waits for layout before mounting images', () => {
    expect(getGalleryRowWindow(100, 2, 0, 0, 0, 1000)).toEqual({ start: 0, end: 0, height: 0 });
    expect(getGalleryRowWindow(100, 2, 100, 0, 0, 0)).toEqual({ start: 0, end: 0, height: 5000 });
  });
});
