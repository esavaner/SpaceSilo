import { getFileMimeType, getViewerFileKind } from '@repo/shared/common';
import { describe, expect, it } from 'vitest';
import { formatMediaLocation } from '@/utils/common';
import { getTvViewerAction, resolveSlideshowDurationSeconds } from '@/utils/viewer-slideshow';
import { nativeTVKey, type TVKey } from '@/tv/input';
import { mediaViewerSourceKey, viewerPage } from '@/components/media/MediaViewer.types';

describe('media info', () => {
  it('reuses the sorted folder and inserts newer direct links without mutating the cache', () => {
    const file = (fileUri: string) => ({ kind: 'file' as const, serverId: 'home', shelfId: 'photos', fileUri });
    const files = [file('folder/a.jpg'), file('folder/c.jpg')];
    const page = viewerPage(file('folder/c.jpg'), files);
    expect(page.items).toBe(files);
    expect(page.activeIndex).toBe(1);
    const linked = file('folder/b.jpg');
    expect(viewerPage(linked, files)).toEqual({ items: [files[0], linked, files[1]], activeIndex: 1 });
    expect(files).toHaveLength(2);
  });

  it('keeps sidecars and trashed copies at the same path distinct', () => {
    const item = { kind: 'media', serverId: 'home', mediaId: 'photo' } as const;
    const keys = [item, { ...item, fileId: 'xmp' }, { ...item, fileId: 'video' }].map(mediaViewerSourceKey);
    expect(new Set(keys).size).toBe(3);
    const live = { kind: 'file' as const, serverId: 'home', shelfId: 'family', fileUri: 'a.pdf' };
    const copies = [live, { ...live, trashId: 'a' }, { ...live, trashId: 'b' }];
    expect(new Set(copies.map(mediaViewerSourceKey)).size).toBe(3);
  });

  it('ignores invalid coordinates but preserves zero', () => {
    expect(formatMediaLocation(null, 12)).toBeNull();
    expect(formatMediaLocation(12, NaN)).toBeNull();
    expect(formatMediaLocation(0, -12.345678)).toBe('0.00000, -12.34568');
  });
});

describe('viewer slideshow', () => {
  it('accepts supported local durations and falls back for invalid values', () => {
    expect(resolveSlideshowDurationSeconds('15')).toBe(15);
    expect(resolveSlideshowDurationSeconds(7)).toBe(5);
    expect(resolveSlideshowDurationSeconds(null)).toBe(5);
  });

  it.each([
    ['android', 1, 0],
    ['ios', 1, 0],
  ] as const)('handles each remote press once on %s', (platform, accepted, ignored) => {
    const press = (eventKeyAction: number | string) =>
      nativeTVKey({ eventType: 'playPause', eventKeyAction }, platform);
    expect(press(accepted)).toBe('playPause');
    expect(press(String(accepted))).toBe('playPause');
    expect(press(ignored)).toBeUndefined();
    expect(press(String(ignored))).toBeUndefined();
  });

  it('maps completed Siri Remote taps and swipes while leaving Menu to native Back handling', () => {
    expect(nativeTVKey({ eventType: 'select', eventKeyAction: 1 }, 'ios')).toBe('select');
    expect(nativeTVKey({ eventType: 'swipeLeft' }, 'ios')).toBe('left');
    expect(nativeTVKey({ eventType: 'swipeDown' }, 'ios')).toBe('down');
    expect(nativeTVKey({ eventType: 'menu', eventKeyAction: 1 }, 'ios')).toBeUndefined();
    expect(nativeTVKey({ eventType: 'swipeLeft' }, 'android')).toBeUndefined();
  });

  it('keeps transport controls active and routes navigation according to focus', () => {
    const press = (key: TVKey, focused: boolean, content?: 'image' | 'video') =>
      getTvViewerAction(key, focused, content);
    for (const key of [
      'playPause',
      'play',
      'pause',
      'stop',
      'rewind',
      'fastForward',
      'previous',
      'next',
      'back',
    ] as const) {
      expect(press(key, true, 'video')).toBe(key);
    }
    for (const [key, action] of [
      ['left', 'previous'],
      ['right', 'next'],
      ['select', 'toggle-controls'],
    ] as const) {
      expect(press(key, false, 'image')).toBe(action);
      expect(press(key, true, 'image')).toBeNull();
    }
    for (const key of ['up', 'down'] as const) {
      expect(press(key, false, 'image')).toBe('focus-controls');
      expect(press(key, true, 'image')).toBe('focus-content');
    }
    expect(press('select', false, 'video')).toBe('playPause');
    expect(press('select', true, 'video')).toBeNull();
    expect(press('select', false)).toBe('focus-controls');
  });

  it('does not change focus mode for non-navigation notifications', () => {
    for (const eventType of ['focus', 'blur', 'back', 'menu']) {
      expect(nativeTVKey({ eventType, eventKeyAction: -1 }, 'android'), eventType).toBeUndefined();
    }
  });
});

describe('viewer MIME handling', () => {
  it('recognizes supported file types and falls back for unsupported formats', () => {
    for (const [name, mimeType, kind] of [
      ['photo.JPG', 'image/jpeg', 'image'],
      ['trip.html#1.png', 'image/png', 'image'],
      ['clip.mp4?notes.txt', 'text/plain', 'text'],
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
