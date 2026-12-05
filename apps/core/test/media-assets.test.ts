import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isSupportedImage,
  isSupportedMedia,
  prepareMediaDerivatives,
  requiresImageDerivative,
} from '../src/common/media-assets';

let testDir: string | undefined;

afterEach(async () => {
  if (testDir) {
    await rm(testDir, { recursive: true, force: true });
    testDir = undefined;
  }
});

describe('media derivatives', () => {
  it('recognizes HEIC and RAW inputs as displayable-media candidates', () => {
    for (const fileName of ['photo.heic', 'photo.heif', 'negative.cr2', 'negative.nef', 'negative.dng']) {
      expect(isSupportedImage(fileName)).toBe(true);
      expect(isSupportedMedia(fileName)).toBe(true);
      expect(requiresImageDerivative(fileName)).toBe(true);
    }
  });

  it('generates thumbnail and preview files through one entry point', async () => {
    testDir = await mkdtemp(join(tmpdir(), 'spacesilo-media-assets-'));
    const mediaPath = join(testDir, 'photo.jpg');
    const thumbnailPath = join(testDir, 'thumbnails', 'photo.jpg');
    const previewPath = join(testDir, 'previews', 'photo.jpg');
    const original = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 30, g: 90, b: 160 } },
    })
      .jpeg()
      .toBuffer();
    await writeFile(mediaPath, original);

    await prepareMediaDerivatives({
      mediaPath,
      thumbnailPath,
      previewPath,
    });

    await expect(sharp(thumbnailPath).metadata()).resolves.toMatchObject({ format: 'jpeg', height: 300 });
    await expect(sharp(previewPath).metadata()).resolves.toMatchObject({
      format: 'jpeg',
      width: 1620,
      height: 1080,
    });
    expect(await readFile(mediaPath)).toEqual(original);
  });

  it('always materializes a JPEG preview for supported HEIF-family content', async () => {
    testDir = await mkdtemp(join(tmpdir(), 'spacesilo-heif-assets-'));
    const mediaPath = join(testDir, 'photo.heic');
    const thumbnailPath = join(testDir, 'thumbnail.jpg');
    const previewPath = join(testDir, 'preview.jpg');
    const original = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 120, g: 40, b: 80 } },
    })
      .avif({ quality: 70 })
      .toBuffer();
    await writeFile(mediaPath, original);

    await prepareMediaDerivatives({
      mediaPath,
      thumbnailPath,
      previewPath,
    });

    await expect(sharp(previewPath).metadata()).resolves.toMatchObject({
      format: 'jpeg',
      width: 640,
      height: 480,
    });
    expect(await readFile(mediaPath)).toEqual(original);
  });

  it('leaves a RAW original untouched when no embedded JPEG can be extracted', async () => {
    testDir = await mkdtemp(join(tmpdir(), 'spacesilo-raw-assets-'));
    const mediaPath = join(testDir, 'negative.dng');
    const thumbnailPath = join(testDir, 'thumbnail.jpg');
    const previewPath = join(testDir, 'preview.jpg');
    const original = Buffer.from('not a real raw file');
    await writeFile(mediaPath, original);

    await expect(
      prepareMediaDerivatives({
        mediaPath,
        thumbnailPath,
        previewPath,
      })
    ).rejects.toBeDefined();
    expect(await readFile(mediaPath)).toEqual(original);
  });
});
