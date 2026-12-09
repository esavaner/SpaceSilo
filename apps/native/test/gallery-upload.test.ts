import { describe, expect, it } from 'vitest';
import { getGalleryUploadEntry } from '../src/utils/gallery-upload';

describe('gallery upload entry', () => {
  it('uses the selected phone-photo shortcut only for a native device selection', () => {
    expect(getGalleryUploadEntry('android', 2)).toBe('device-selection');
    expect(getGalleryUploadEntry('ios', 1)).toBe('device-selection');
  });

  it('uses the destination and preview picker for web or an unselected native Gallery', () => {
    expect(getGalleryUploadEntry('web', 2)).toBe('picker');
    expect(getGalleryUploadEntry('android', 0)).toBe('picker');
    expect(getGalleryUploadEntry('ios', 0)).toBe('picker');
  });
});
