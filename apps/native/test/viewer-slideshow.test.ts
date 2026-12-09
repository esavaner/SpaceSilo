import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SLIDESHOW_DURATION_SECONDS,
  getSlideshowAdvanceIndex,
  getTvViewerAction,
  resolveSlideshowDurationSeconds,
} from '../src/utils/viewer-slideshow';
import { mediaViewerSourceNeedsServer } from '../src/components/media/MediaViewer.types';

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

  it('does not require a server for device media', () => {
    expect(
      mediaViewerSourceNeedsServer({
        kind: 'device-media',
        id: '1',
        name: 'photo.jpg',
        uri: 'file:///photo.jpg',
        mimeType: 'image/jpeg',
        size: 1,
        createdAt: new Date(),
        modifiedAt: null,
      })
    ).toBe(false);
    expect(
      mediaViewerSourceNeedsServer({
        kind: 'media',
        serverId: 'server',
        mediaId: 'media',
      })
    ).toBe(true);
  });

  it('separates TV photo navigation from control focus navigation', () => {
    expect(getTvViewerAction({ eventType: 'left' }, false, 'android')).toBe('previous');
    expect(getTvViewerAction({ eventType: 'right' }, false, 'android')).toBe('next');
    expect(getTvViewerAction({ eventType: 'up' }, false, 'android')).toBe('focus-controls');
    expect(getTvViewerAction({ eventType: 'down' }, true, 'android')).toBe('focus-content');
    expect(getTvViewerAction({ eventType: 'left' }, true, 'android')).toBeNull();
    expect(getTvViewerAction({ eventType: 'select' }, false, 'android')).toBe('focus-controls');
  });

  it.each([
    ['android', 1, 0],
    ['ios', 0, 1],
  ] as const)('handles each remote press once on %s', (platform, acceptedPhase, ignoredPhase) => {
    for (const [eventType, action] of [
      ['left', 'previous'],
      ['right', 'next'],
      ['up', 'focus-controls'],
      ['down', 'focus-controls'],
      ['select', 'focus-controls'],
    ]) {
      expect(getTvViewerAction({ eventType, eventKeyAction: acceptedPhase }, false, platform)).toBe(action);
      expect(getTvViewerAction({ eventType, eventKeyAction: ignoredPhase }, false, platform)).toBeNull();
    }
    expect(
      getTvViewerAction({ eventType: 'down', eventKeyAction: acceptedPhase }, true, platform)
    ).toBe('focus-content');
    expect(
      getTvViewerAction({ eventType: 'right', eventKeyAction: acceptedPhase }, true, platform)
    ).toBeNull();
  });

  it.each(['focus', 'blur', 'back', 'menu'])('does not change focus mode for %s notifications', (eventType) => {
    expect(getTvViewerAction({ eventType, eventKeyAction: -1 }, false, 'android')).toBeNull();
    expect(getTvViewerAction({ eventType, eventKeyAction: -1 }, true, 'android')).toBeNull();
  });
});
