import { describe, expect, it } from 'vitest';
import { isSupportedVideo, parseVideoMetadata } from '../src/common/video-assets';

describe('video assets', () => {
  it.each(['clip.mp4', 'clip.MOV', 'clip.webm', 'clip.mkv'])('recognizes %s as a supported video', (fileName) => {
    expect(isSupportedVideo(fileName)).toBe(true);
  });

  it('parses duration and dimensions from ffprobe output', () => {
    expect(
      parseVideoMetadata(
        JSON.stringify({
          streams: [{ width: 1920, height: 1080, duration: 'N/A' }],
          format: { duration: '12.375' },
        })
      )
    ).toEqual({
      mediaType: 'video',
      duration: 12.375,
      width: 1920,
      height: 1080,
    });
  });

  it('uses a video-stream duration when the container omits one', () => {
    expect(
      parseVideoMetadata(
        JSON.stringify({
          streams: [{ width: 1080, height: 1920, duration: '4.25' }],
          format: {},
        })
      )
    ).toEqual({
      mediaType: 'video',
      duration: 4.25,
      width: 1080,
      height: 1920,
    });
  });
});
