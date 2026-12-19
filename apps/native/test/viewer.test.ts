import { getFileMimeType, getViewerFileKind } from '@repo/shared/common';
import { describe, expect, it } from 'vitest';
import { formatMediaLocation } from '../src/utils/common';
import {
  DEFAULT_SLIDESHOW_DURATION_SECONDS,
  getSlideshowAdvanceIndex,
  getTvViewerAction,
  resolveSlideshowDurationSeconds,
} from '../src/utils/viewer-slideshow';
import { mediaViewerSourceKey } from '../src/components/media/MediaViewer.types';

describe('media info', () => {
  it('keeps main file and sidecar viewer state separate', () => {
    const item = { kind: 'media', serverId: 'home', mediaId: 'photo' } as const;
    const keys = [item, { ...item, fileId: 'xmp' }, { ...item, fileId: 'video' }].map(mediaViewerSourceKey);
    expect(new Set(keys).size).toBe(3);
  });

  it.each([null, undefined, NaN, Infinity])('omits a location with a missing or invalid coordinate (%s)', (value) => {
    expect(formatMediaLocation(value, 12)).toBeNull();
    expect(formatMediaLocation(12, value)).toBeNull();
  });

  it('keeps zero coordinates and rounds to five decimal places', () => {
    expect(formatMediaLocation(0, -12.345678)).toBe('0.00000, -12.34568');
  });
});

describe('viewer slideshow', () => {
  it('accepts supported local durations and falls back for invalid values', () => {
    expect(resolveSlideshowDurationSeconds('15')).toBe(15);
    expect(resolveSlideshowDurationSeconds(7)).toBe(DEFAULT_SLIDESHOW_DURATION_SECONDS);
    expect(resolveSlideshowDurationSeconds(null)).toBe(DEFAULT_SLIDESHOW_DURATION_SECONDS);
  });

  it('wraps automatic slideshow navigation', () => {
    expect(getSlideshowAdvanceIndex(0, 3)).toBe(1);
    expect(getSlideshowAdvanceIndex(2, 3)).toBe(0);
    expect(getSlideshowAdvanceIndex(0, 3, -1)).toBe(2);
    expect(getSlideshowAdvanceIndex(0, 0)).toBe(0);
  });

  it.each([
    ['android', 1, 0],
    ['ios', 0, 1],
    ['android', '1', '0'],
    ['ios', '0', '1'],
  ] as const)('handles each remote press once on %s', (platform, acceptedPhase, ignoredPhase) => {
    expect(getTvViewerAction({ eventType: 'left' }, false, platform, 'image')).toBe('previous');
    expect(getTvViewerAction({ eventType: 'left' }, true, platform, 'image')).toBeNull();
    expect(getTvViewerAction({ eventType: 'select' }, false, platform, 'video')).toBe('playPause');
    expect(getTvViewerAction({ eventType: 'select' }, true, platform, 'video')).toBeNull();
    for (const eventType of ['playPause', 'play', 'pause', 'stop', 'rewind', 'fastForward', 'previous', 'next']) {
      expect(getTvViewerAction({ eventType, eventKeyAction: acceptedPhase }, true, platform, 'video')).toBe(eventType);
      expect(getTvViewerAction({ eventType, eventKeyAction: ignoredPhase }, true, platform, 'video')).toBeNull();
    }
    for (const [eventType, action] of [
      ['left', 'previous'],
      ['right', 'next'],
      ['up', 'focus-controls'],
      ['down', 'focus-controls'],
      ['select', 'toggle-controls'],
    ]) {
      expect(getTvViewerAction({ eventType, eventKeyAction: acceptedPhase }, false, platform, 'image')).toBe(action);
      expect(getTvViewerAction({ eventType, eventKeyAction: ignoredPhase }, false, platform, 'image')).toBeNull();
    }
    expect(getTvViewerAction({ eventType: 'down', eventKeyAction: acceptedPhase }, true, platform, 'image')).toBe(
      'focus-content'
    );
    expect(
      getTvViewerAction({ eventType: 'right', eventKeyAction: acceptedPhase }, true, platform, 'image')
    ).toBeNull();
    expect(
      getTvViewerAction({ eventType: 'select', eventKeyAction: acceptedPhase }, true, platform, 'image')
    ).toBeNull();
    expect(getTvViewerAction({ eventType: 'select', eventKeyAction: acceptedPhase }, false, platform, undefined)).toBe(
      'focus-controls'
    );
  });

  it('does not change focus mode for non-navigation notifications', () => {
    for (const eventType of ['focus', 'blur', 'back', 'menu']) {
      expect(getTvViewerAction({ eventType, eventKeyAction: -1 }, false, 'android', 'image'), eventType).toBeNull();
      expect(getTvViewerAction({ eventType, eventKeyAction: -1 }, true, 'android', 'image'), eventType).toBeNull();
    }
  });
});

describe('viewer MIME handling', () => {
  it('recognizes supported file types and falls back for unsupported formats', () => {
    for (const [name, mimeType, kind] of [
      ['photo.JPG', 'image/jpeg', 'image'],
      ['clip.mp4', 'video/mp4', 'video'],
      ['song.flac', 'audio/flac', 'audio'],
      ['manual.pdf', 'application/pdf', 'pdf'],
      ['README.md', 'text/markdown', 'markdown'],
      ['photo.jpg.XMP', 'application/xml', 'text'],
      ['photo.heic', 'image/heic', 'fallback'],
      ['negative.dng', 'image/x-raw', 'fallback'],
      ['archive.zip', 'application/zip', 'fallback'],
    ]) {
      expect(getFileMimeType(name), name).toBe(mimeType);
      expect(getViewerFileKind(name), name).toBe(kind);
    }
  });

  it('uses the declared MIME type unless the filename is more specific', () => {
    expect(getViewerFileKind('download', 'video/webm')).toBe('video');
    expect(getViewerFileKind('notes.json', 'application/octet-stream')).toBe('text');
    expect(getViewerFileKind('README.md', 'text/plain')).toBe('markdown');
  });

  it('uses generated previews for HEIC and RAW files', () => {
    for (const name of ['photo.heic', 'negative.dng']) {
      expect(getViewerFileKind(name, undefined, { previewAvailable: true }), name).toBe('image');
    }
  });
});
