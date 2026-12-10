import exifr from 'exifr';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { parseExif } from '../src/common/media-assets';

const originalFsReader = exifr.fileReaders.get('fs');
let testDir: string | undefined;

afterEach(async () => {
  exifr.fileReaders.set('fs', originalFsReader);
  if (testDir) {
    await rm(testDir, { recursive: true, force: true });
    testDir = undefined;
  }
});

describe('parseExif', () => {
  it('does not delegate path reads to the Exifr filesystem reader', async () => {
    let usedFsReader = false;

    class RejectingFsReader {
      constructor() {
        usedFsReader = true;
        throw new Error('Exifr filesystem reader should not be used.');
      }
    }

    exifr.fileReaders.set('fs', RejectingFsReader);
    testDir = await mkdtemp(join(tmpdir(), 'spacesilo-exif-'));
    const filePath = join(testDir, 'photo.jpg');
    const image = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .withExif({ IFD0: { Make: 'SpaceSilo' } })
      .jpeg()
      .toBuffer();
    await writeFile(filePath, image);

    await expect(parseExif(filePath, { pick: ['Make'] })).resolves.toMatchObject({ Make: 'SpaceSilo' });
    expect(usedFsReader).toBe(false);
  });
});
