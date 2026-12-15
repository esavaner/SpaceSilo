import sharp, { type Metadata, type Sharp } from 'sharp';
import exifr from 'exifr';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { RAW_IMAGE_EXTENSIONS } from '@repo/shared/common';
import { environment } from './env.validation';
import { Err } from './api-message';
import { assertValidGroupId, resolveStorageGroupPath } from './group-path';
import { isSupportedVideo, parseVideoMetadata } from './video-assets';

export { isSupportedVideo, type VideoAssetMetadata } from './video-assets';

const THUMBNAIL_HEIGHT = 300;
const THUMBNAIL_JPEG_QUALITY = 82;
const PREVIEW_MAX_WIDTH = 1920;
const PREVIEW_MAX_HEIGHT = 1080;
const PREVIEW_JPEG_QUALITY = 90;
const DERIVATIVE_HASH_PREFIX_LENGTH = 16;
const EXIFTOOL_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;
const EXIF_PREFIX = Buffer.from('Exif\0\0');
const NATIVE_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.avif']);
const HEIF_IMAGE_EXTENSIONS = new Set(['.heic', '.heif']);
const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  ...NATIVE_IMAGE_EXTENSIONS,
  ...HEIF_IMAGE_EXTENSIONS,
  ...RAW_IMAGE_EXTENSIONS,
]);
const IGNORED_FILE_NAMES = new Set(['thumbs.db', 'desktop.ini']);
const RAW_PREVIEW_TAGS = ['PreviewImage', 'JpgFromRaw', 'EmbeddedImage', 'OtherImage', 'ThumbnailImage'];
const execFileAsync = promisify(execFile);

export const getStoragePaths = () => ({
  storagePath: environment.storagePath,
  thumbnailsPath: path.join(environment.appDataPath, 'thumbnails'),
  previewsPath: path.join(environment.appDataPath, 'previews'),
});

const toPortablePath = (value: string) => value.split(path.sep).join('/');

const invalidPath = () => Err.BadRequest('api.photosInvalidPath');

const relativeToRoot = (rootPath: string, filePath: string) => {
  const relative = path.relative(rootPath, filePath);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw invalidPath();
  }

  return toPortablePath(relative);
};

export async function listFilesRecursive(dirPath: string): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }

    if (entry.isDirectory()) {
      for (const file of await listFilesRecursive(entryPath)) {
        files.push(file);
      }
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  return files;
}

export async function hashFile(filePath: string, algorithm: 'sha256' | 'md5' = 'sha256') {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export const isSupportedImage = (filePath: string) =>
  SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export const isSupportedMedia = (filePath: string) => isSupportedImage(filePath) || isSupportedVideo(filePath);

export const requiresImageDerivative = (filePath: string) =>
  HEIF_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()) ||
  RAW_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export const isIgnoredFile = (filePath: string) => {
  const name = path.basename(filePath).toLowerCase();
  return name.startsWith('.') || IGNORED_FILE_NAMES.has(name);
};

export function getMediaFileStem(fileName: string) {
  let stem = path.parse(fileName).name;
  const innerExtension = path.extname(stem).toLowerCase();

  // Strip the media extension before a sidecar extension, as in IMG_1.jpg.xmp.
  if (isSupportedMedia(stem)) {
    stem = stem.slice(0, -innerExtension.length);
  }

  return stem;
}

// Files in the same directory with the same stem (any extension) belong to one media item.
export function getStemKey(relativeDir: string, fileName: string) {
  return path.posix.join(relativeDir.split(path.sep).join('/'), getMediaFileStem(fileName)).toLowerCase();
}

export function getStemKeyForStoredFile(filePath: string, groupPath: string) {
  const relativePath = path.relative(groupPath, filePath);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`)) {
    throw invalidPath();
  }

  const dir = path.dirname(relativePath);
  return getStemKey(dir === '.' ? '' : dir, path.basename(filePath));
}

export function getStemKeyForStoredPath(storedPath: string, groupId: string) {
  const portablePath = storedPath.replace(/\\/g, '/');
  const prefix = `${groupId}/`;
  if (!portablePath.startsWith(prefix)) {
    throw invalidPath();
  }

  const relativePath = portablePath.slice(prefix.length);
  const dir = path.posix.dirname(relativePath);
  return getStemKey(dir === '.' ? '' : dir, path.posix.basename(relativePath));
}

export const getStoredMediaPath = (filePath: string) => relativeToRoot(getStoragePaths().storagePath, filePath);

export function resolveStoredMediaPath(groupId: string, storedPath: string) {
  const parts = storedPath.replace(/\\/g, '/').split('/');
  if (parts[0] !== groupId || parts.length < 2) {
    throw invalidPath();
  }

  return resolveStorageGroupPath(groupId, ...parts.slice(1));
}

export function resolveStoredThumbnailPath(storedPath: string) {
  const portablePath = storedPath.replace(/\\/g, '/');
  if (!portablePath.startsWith('thumbnails/')) {
    throw invalidPath();
  }

  const absolutePath = path.resolve(environment.appDataPath, ...portablePath.split('/'));
  if (relativeToRoot(environment.appDataPath, absolutePath) !== portablePath) {
    throw invalidPath();
  }

  return absolutePath;
}

export function getUploadDirectory(groupId: string, capturedAt: Date) {
  const year = String(capturedAt.getUTCFullYear());
  const month = String(capturedAt.getUTCMonth() + 1).padStart(2, '0');
  return resolveStorageGroupPath(groupId, '_media', year, month);
}

export type DerivativeAssetPath = {
  groupId: string;
  capturedAt: Date;
  hash: string;
};

const derivedPath = (rootPath: string, asset: DerivativeAssetPath) => {
  assertValidGroupId(asset.groupId);
  if (Number.isNaN(asset.capturedAt.getTime()) || !/^[a-f0-9]{64}$/i.test(asset.hash)) {
    throw invalidPath();
  }

  const year = String(asset.capturedAt.getUTCFullYear());
  const month = String(asset.capturedAt.getUTCMonth() + 1).padStart(2, '0');
  const hashPrefix = asset.hash.slice(0, DERIVATIVE_HASH_PREFIX_LENGTH).toLowerCase();
  return path.join(rootPath, asset.groupId, year, month, `${hashPrefix}.jpg`);
};

export const getThumbnailOutputPath = (asset: DerivativeAssetPath) =>
  derivedPath(getStoragePaths().thumbnailsPath, asset);

export const getPreviewOutputPath = (asset: DerivativeAssetPath) => derivedPath(getStoragePaths().previewsPath, asset);

export const getStoredThumbnailPathForMedia = (asset: DerivativeAssetPath) =>
  relativeToRoot(environment.appDataPath, getThumbnailOutputPath(asset));

export function getNormalizedDimensions(metadata: Metadata) {
  const isRotated = metadata.orientation !== undefined && [5, 6, 7, 8].includes(metadata.orientation);
  const width = isRotated ? metadata.height : metadata.width;
  const height = isRotated ? metadata.width : metadata.height;

  return { width: width ?? 0, height: height ?? 0 };
}

type ExifrOptions = { pick?: Array<string | number> };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

async function parseExifWithExifTool(filePath: string, options?: ExifrOptions) {
  const picked = options?.pick?.filter((tag): tag is string => typeof tag === 'string') ?? [];
  const includesGps = options?.pick?.some((tag) => typeof tag === 'number' && tag >= 0x0001 && tag <= 0x0004);
  const tags = includesGps ? [...picked, 'GPSLatitude', 'GPSLongitude'] : picked;
  const uniqueTags = [...new Set(tags)];
  const { stdout } = await execFileAsync(
    'exiftool',
    ['-j', '-n', '-q', '-q', ...uniqueTags.map((tag) => `-${tag}`), filePath],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );
  const parsed: unknown = JSON.parse(stdout);
  const result = Array.isArray(parsed) ? asRecord(parsed[0]) : null;
  if (!result) {
    return undefined;
  }

  if (includesGps) {
    if (typeof result.GPSLatitude === 'number') result.latitude = result.GPSLatitude;
    if (typeof result.GPSLongitude === 'number') result.longitude = result.GPSLongitude;
  }

  return result;
}

export async function parseExif(source: Buffer | string, options?: ExifrOptions) {
  let input: Buffer;
  if (typeof source === 'string') {
    try {
      const { exif } = await sharp(source).metadata();
      if (exif) {
        input = exif.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX) ? exif.subarray(EXIF_PREFIX.length) : exif;
      } else if (requiresImageDerivative(source)) {
        return await parseExifWithExifTool(source, options);
      } else {
        return undefined;
      }
    } catch (error) {
      if (!requiresImageDerivative(source)) {
        throw error;
      }
      return await parseExifWithExifTool(source, options);
    }
  } else {
    input = source;
  }

  const result: unknown = await exifr.parse(input, options);
  return result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
}

export async function probeVideo(filePath: string) {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,duration:format=duration',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 }
  );

  return parseVideoMetadata(stdout);
}

type HeicWorkerResult =
  | ArrayBuffer
  | {
      error: string;
    };

function convertHeicToJpeg(sourcePath: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(new URL('./heic-convert.worker.js', import.meta.url), {
      workerData: { sourcePath },
      execArgv: [],
    });
    let settled = false;

    const fail = (error: unknown) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };

    worker.once('message', (message: HeicWorkerResult) => {
      if (settled) return;
      settled = true;
      if (message instanceof ArrayBuffer) {
        resolve(Buffer.from(message));
      } else {
        reject(new Error(message.error));
      }
    });
    worker.once('error', fail);
    worker.once('exit', (code) => {
      if (code !== 0) {
        fail(new Error(`HEIC conversion worker exited with code ${code}.`));
      }
    });
  });
}

async function extractRawPreview(filePath: string) {
  let lastError: unknown;

  for (const tag of RAW_PREVIEW_TAGS) {
    try {
      const { stdout } = await execFileAsync('exiftool', ['-b', `-${tag}`, '-q', '-q', filePath], {
        encoding: 'buffer',
        maxBuffer: EXIFTOOL_MAX_OUTPUT_BYTES,
      });
      const output = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
      if (output.length > 2 && output[0] === 0xff && output[1] === 0xd8) {
        return output;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw error;
      }
      lastError = error;
    }
  }

  throw new Error(`No embedded JPEG preview found in ${path.basename(filePath)}.`, { cause: lastError });
}

async function withStillImageSource<T>(
  mediaPath: string,
  source: Buffer | string,
  operation: (preparedSource: Buffer | string) => Promise<T>
) {
  const extension = path.extname(mediaPath).toLowerCase();

  if (RAW_IMAGE_EXTENSIONS.has(extension)) {
    return await operation(await extractRawPreview(mediaPath));
  }

  if (!HEIF_IMAGE_EXTENSIONS.has(extension)) {
    return await operation(source);
  }

  try {
    return await operation(source);
  } catch (decodeError) {
    try {
      return await operation(await convertHeicToJpeg(mediaPath));
    } catch (conversionError) {
      throw new AggregateError(
        [decodeError, conversionError],
        `Could not decode HEIC/HEIF image ${path.basename(mediaPath)}.`,
        { cause: conversionError }
      );
    }
  }
}

async function createVideoFrame(sourcePath: string, targetPath: string, scale: string) {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      sourcePath,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      `thumbnail,${scale}`,
      '-q:v',
      '2',
      targetPath,
    ],
    { maxBuffer: 1024 * 1024 }
  );
}

async function createStillThumbnail(image: Sharp, targetPath: string) {
  await image.resize({ height: THUMBNAIL_HEIGHT }).jpeg({ quality: THUMBNAIL_JPEG_QUALITY }).toFile(targetPath);
}

function needsPreview(mediaPath: string, width: number, height: number) {
  return (
    requiresImageDerivative(mediaPath) || !width || !height || width > PREVIEW_MAX_WIDTH || height > PREVIEW_MAX_HEIGHT
  );
}

async function createPreview(mediaPath: string, source: Buffer | string, targetPath: string) {
  const image = sharp(source).rotate();
  const { width, height } = getNormalizedDimensions(await image.metadata());

  if (!needsPreview(mediaPath, width, height)) {
    await fs.promises.rm(targetPath, { force: true });
    return false;
  }

  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await image
    .resize({ width: PREVIEW_MAX_WIDTH, height: PREVIEW_MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: PREVIEW_JPEG_QUALITY, progressive: true })
    .toFile(targetPath);

  return true;
}

async function fileExists(filePath: string) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    return false;
  }
}

async function ensurePreviewFile(mediaPath: string, previewPath: string, source: Buffer | string) {
  return (await fileExists(previewPath)) || (await createPreview(mediaPath, source, previewPath)) ? previewPath : null;
}

export async function prepareMediaDerivatives(input: {
  mediaPath: string;
  thumbnailPath: string;
  previewPath?: string;
  source?: Buffer | string;
}) {
  const { mediaPath, thumbnailPath, previewPath, source = mediaPath } = input;
  await fs.promises.mkdir(path.dirname(thumbnailPath), { recursive: true });

  if (isSupportedVideo(mediaPath)) {
    await createVideoFrame(mediaPath, thumbnailPath, `scale=-2:${THUMBNAIL_HEIGHT}`);
    return { thumbnailPath, previewPath: null };
  }

  if (!isSupportedImage(mediaPath)) {
    throw new Error(`Unsupported media derivative input: ${path.basename(mediaPath)}.`);
  }

  return await withStillImageSource(mediaPath, source, async (resolvedSource) => {
    const image = sharp(resolvedSource).rotate();
    const existingPreview = previewPath && (await fileExists(previewPath)) ? previewPath : null;
    if (!previewPath || existingPreview) {
      await createStillThumbnail(image, thumbnailPath);
      return { thumbnailPath, previewPath: existingPreview };
    }

    const { width, height } = getNormalizedDimensions(await image.metadata());
    if (!needsPreview(mediaPath, width, height)) {
      await createStillThumbnail(image, thumbnailPath);
      return { thumbnailPath, previewPath: null };
    }
    if (!width || !height) throw new Error(`Missing image dimensions for ${path.basename(mediaPath)}.`);

    // Decode the original once at the largest resolution either output needs.
    const previewScale = Math.min(PREVIEW_MAX_WIDTH / width, PREVIEW_MAX_HEIGHT / height);
    const scale = Math.min(1, Math.max(previewScale, THUMBNAIL_HEIGHT / height));
    const { data, info } = await image
      .resize({ width: Math.max(1, Math.round(width * scale)), withoutEnlargement: true })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = () => sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
    await createStillThumbnail(decoded(), thumbnailPath);
    await fs.promises.mkdir(path.dirname(previewPath), { recursive: true });
    await decoded()
      .resize({ width: PREVIEW_MAX_WIDTH, height: PREVIEW_MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: PREVIEW_JPEG_QUALITY, progressive: true })
      .toFile(previewPath);
    return { thumbnailPath, previewPath };
  });
}

export async function ensurePreviewAsset(imagePath: string, asset: DerivativeAssetPath) {
  const previewPath = getPreviewOutputPath(asset);
  if (!isSupportedImage(imagePath)) {
    return null;
  }

  if (await fileExists(previewPath)) return previewPath;
  if (!(await fileExists(imagePath))) return null;

  return await withStillImageSource(imagePath, imagePath, (preparedSource) =>
    ensurePreviewFile(imagePath, previewPath, preparedSource)
  );
}

export async function readImageDimensions(filePath: string) {
  // Embedded RAW preview dimensions do not describe the original image.
  if (RAW_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return { width: 0, height: 0 };
  }

  return await withStillImageSource(filePath, filePath, async (source) =>
    getNormalizedDimensions(await sharp(source).metadata())
  );
}
