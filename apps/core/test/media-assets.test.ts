import exifr from 'exifr';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  isSupportedMedia,
  parseExif,
  prepareMediaDerivatives,
  requiresImageDerivative,
} from '../src/common/media-assets';
import { parseVideoMetadata } from '../src/common/video-assets';

async function createMediaFiles(name: string, content: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'spacesilo-media-assets-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const mediaPath = join(dir, name);
  await writeFile(mediaPath, content);
  return {
    mediaPath,
    thumbnailPath: join(dir, 'thumbnails', 'image.jpg'),
    previewPath: join(dir, 'previews', 'image.jpg'),
  };
}

describe('media derivatives', () => {
  it('recognizes HEIC and RAW inputs as displayable-media candidates', () => {
    for (const fileName of ['photo.heic', 'photo.heif', 'negative.cr2', 'negative.nef', 'negative.dng']) {
      expect(isSupportedMedia(fileName), fileName).toBe(true);
      expect(requiresImageDerivative(fileName), fileName).toBe(true);
    }
  });

  it('generates thumbnail and preview files through one entry point', async () => {
    const original = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 30, g: 90, b: 160 } },
    })
      .jpeg()
      .toBuffer();
    const paths = await createMediaFiles('photo.jpg', original);
    await prepareMediaDerivatives(paths);

    await expect(sharp(paths.thumbnailPath).metadata()).resolves.toMatchObject({ format: 'jpeg', height: 300 });
    await expect(sharp(paths.previewPath).metadata()).resolves.toMatchObject({
      format: 'jpeg',
      width: 1620,
      height: 1080,
    });
    expect(await readFile(paths.mediaPath)).toEqual(original);
  });

  it('always materializes a JPEG preview for supported HEIF-family content', async () => {
    const original = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 120, g: 40, b: 80 } },
    })
      .avif({ quality: 70 })
      .toBuffer();
    const paths = await createMediaFiles('photo.heic', original);
    await prepareMediaDerivatives(paths);

    await expect(sharp(paths.previewPath).metadata()).resolves.toMatchObject({
      format: 'jpeg',
      width: 640,
      height: 480,
    });
    expect(await readFile(paths.mediaPath)).toEqual(original);
  });

  it('preserves rotated dimensions for both outputs', async () => {
    const original = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: 'red' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const paths = await createMediaFiles('rotated.jpg', original);
    await prepareMediaDerivatives(paths);

    await expect(sharp(paths.thumbnailPath).metadata()).resolves.toMatchObject({ width: 200, height: 300 });
    await expect(sharp(paths.previewPath).metadata()).resolves.toMatchObject({ width: 720, height: 1080 });
  });

  it('leaves a RAW original untouched when no embedded JPEG can be extracted', async () => {
    const original = Buffer.from('not a real raw file');
    const paths = await createMediaFiles('negative.dng', original);
    await expect(prepareMediaDerivatives(paths)).rejects.toBeDefined();
    expect(await readFile(paths.mediaPath)).toEqual(original);
  });

  it('reads EXIF without delegating path reads to the Exifr filesystem reader', async () => {
    const originalReader = exifr.fileReaders.get('fs');
    onTestFinished(() => {
      exifr.fileReaders.set('fs', originalReader);
    });
    const called = vi.fn();
    exifr.fileReaders.set(
      'fs',
      class {
        constructor() {
          called();
          throw new Error('Exifr filesystem reader should not be used.');
        }
      }
    );
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .withExif({ IFD0: { Make: 'SpaceSilo' } })
      .jpeg()
      .toBuffer();
    const { mediaPath } = await createMediaFiles('exif.jpg', image);

    await expect(parseExif(mediaPath, { pick: ['Make'] })).resolves.toMatchObject({ Make: 'SpaceSilo' });
    expect(called).not.toHaveBeenCalled();
  });
});

describe('video assets', () => {
  it('recognizes supported video formats regardless of case', () => {
    for (const fileName of ['clip.mp4', 'clip.MOV', 'clip.webm', 'clip.mkv']) {
      expect(isSupportedMedia(fileName), fileName).toBe(true);
    }
  });

  it.each([
    { format: { duration: '12.375' }, streamDuration: 'N/A', duration: 12.375, width: 1920, height: 1080 },
    { format: {}, streamDuration: '4.25', duration: 4.25, width: 1080, height: 1920 },
  ])(
    'reads video metadata with a duration of $duration seconds',
    ({ format, streamDuration, duration, width, height }) => {
      const streams = [{ width, height, duration: streamDuration }];
      expect(parseVideoMetadata(JSON.stringify({ streams, format }))).toEqual({
        mediaType: 'video',
        duration,
        width,
        height,
      });
    }
  );
});
