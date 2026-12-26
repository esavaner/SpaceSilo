import sharp, { type Metadata, type Sharp } from 'sharp';
import exifr from 'exifr';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import {
  getFileExtension,
  getFileMimeType,
  isRecord,
  getMediaFileStem,
  RAW_IMAGE_EXTENSIONS,
  HEIF_IMAGE_EXTENSIONS,
  isSupportedImage,
  isSupportedVideo,
  type MediaSettings,
} from '@repo/shared/common';
import { environment } from './env.validation';
import { Err } from './api-message';
import { assertValidShelfId, resolveStorageShelfPath } from './shelf-path';
import { ignoreMissing } from './utils';
import { parseVideoMetadata } from './video-assets';

const THUMBNAIL_JPEG_QUALITY = 82;
const PREVIEW_JPEG_QUALITY = 90;
const DERIVATIVE_HASH_PREFIX_LENGTH = 16;
const EXIFTOOL_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;
const EXIF_PREFIX = Buffer.from('Exif\0\0');
const IGNORED_FILE_NAMES = new Set(['thumbs.db', 'desktop.ini']);
const RAW_PREVIEW_TAGS = ['PreviewImage', 'JpgFromRaw', 'EmbeddedImage', 'OtherImage', 'ThumbnailImage'];
const execFileAsync = promisify(execFile);
const MEDIA_TIMEOUT_MS = 60_000;
// Accept local MOV/MP4 and Matroska/WebM containers only. Never follow playlists or network URLs.
const videoInputOptions = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];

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
  const files: string[] = [];
  async function visit(directory: string) {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(ignoreMissing);
    for (const entry of entries ?? []) {
      if (entry.isSymbolicLink()) continue;
      const location = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(location);
      else if (entry.isFile()) files.push(location);
    }
  }
  await visit(dirPath);
  return files;
}

// A writer can restore mtime. Bind the indexed digest to the file identity and
// high-resolution change time as well. This evidence stays on the server.
export function mediaFileVersion(stat: fs.BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

export function mediaContentVersion(files: { role: string; hash: string; available: boolean }[]) {
  const parts = files.map(({ role, hash, available }) => JSON.stringify([role, hash, available])).sort();
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
}

export async function hashFile(filePath: string, algorithm: 'sha256' | 'md5' = 'sha256', signal?: AbortSignal) {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(filePath, { signal })) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export const MEDIA_ORIGINAL_SELECT = {
  path: true,
  hash: true,
  updatedAt: true,
  thumbnailPath: true,
  files: {
    where: { available: true, role: 'main' },
    select: { path: true, hash: true, size: true, fileVersion: true },
  },
} as const;

// Never share or cache a replacement under the old original's identity. Removing a temporary
// hard link can change ctime, so check the bytes when the indexed version no longer matches.
export async function verifiedMediaVersion(
  path: string,
  file: { size: bigint; hash: string; fileVersion: string | null },
  mode: 'pinned' | 'stored' | 'rehash' = 'pinned'
) {
  // FileScope pins paths via an open descriptor. Device checks must not follow symlinks.
  const stat = () =>
    mode === 'pinned' ? fs.promises.stat(path, { bigint: true }) : fs.promises.lstat(path, { bigint: true });
  const stats = await stat();
  if (!stats.isFile() || stats.size !== file.size || (mode === 'pinned' && stats.nlink !== 1n)) return;
  const version = mediaFileVersion(stats);
  if (mode !== 'rehash' && version === file.fileVersion) return version;
  if ((await hashFile(path)) !== file.hash) return;
  if (mediaFileVersion(await stat()) === version) return version;
}

export function requiresImageDerivative(filePath: string) {
  const extension = getFileExtension(filePath);
  return HEIF_IMAGE_EXTENSIONS.has(extension) || RAW_IMAGE_EXTENSIONS.has(extension);
}

export const isIgnoredFile = (filePath: string) => {
  const name = path.basename(filePath).toLowerCase();
  return name.startsWith('.') || IGNORED_FILE_NAMES.has(name);
};

// A bundle gets a single stem. Keep compound suffixes (e.g. .jpg.xmp) intact when numbering collisions.
export function componentSuffixes(names: string[], invalid: () => Error) {
  const suffixes = names.map((name) => {
    const stem = getMediaFileStem(name);
    if (!stem || stem === '.' || stem === '..' || path.win32.basename(name) !== name) throw invalid();
    return name.slice(stem.length);
  });
  if (new Set(suffixes.map((suffix) => suffix.toLowerCase())).size !== names.length) throw invalid();
  return suffixes;
}

// Files in the same directory with the same stem (any extension) belong to one media item.
export function getStemKey(relativeDir: string, fileName: string) {
  return path.posix.join(toPortablePath(relativeDir), getMediaFileStem(fileName)).toLowerCase();
}

export function getStemKeyForStoredFile(filePath: string, shelfPath: string) {
  const relativePath = relativeToRoot(shelfPath, filePath);
  return getStemKey(path.posix.dirname(relativePath), path.posix.basename(relativePath));
}

export function getStemKeyForStoredPath(storedPath: string, shelfId: string) {
  const portablePath = storedPath.replace(/\\/g, '/');
  const prefix = `${shelfId}/`;
  if (!portablePath.startsWith(prefix)) {
    throw invalidPath();
  }

  const relativePath = portablePath.slice(prefix.length);
  return getStemKey(path.posix.dirname(relativePath), path.posix.basename(relativePath));
}

export const getStoredMediaPath = (filePath: string) => relativeToRoot(environment.storagePath, filePath);

export function resolveStoredMediaPath(shelfId: string, storedPath: string) {
  const parts = storedPath.replace(/\\/g, '/').split('/');
  if (parts[0] !== shelfId || parts.length < 2) {
    throw invalidPath();
  }

  return resolveStorageShelfPath(shelfId, ...parts.slice(1));
}

export function resolveStoredDerivativePath(storedPath: string, directory: 'thumbnails' | 'previews') {
  const portablePath = storedPath.replace(/\\/g, '/');
  if (!portablePath.startsWith(directory + '/')) {
    throw invalidPath();
  }

  const absolutePath = path.resolve(environment.appDataPath, ...portablePath.split('/'));
  if (relativeToRoot(environment.appDataPath, absolutePath) !== portablePath) {
    throw invalidPath();
  }

  return absolutePath;
}

export const resolveStoredThumbnailPath = (storedPath: string) => resolveStoredDerivativePath(storedPath, 'thumbnails');

// Capture-date edits don't relocate existing derivatives. Check the shelf and content, not the current date.
export function matchesThumbnail(shelfId: string, hash: string, storedPath: string) {
  const [directory, shelf, year, month, name, extra] = storedPath.split('/');
  return (
    directory === 'thumbnails' &&
    shelf === shelfId &&
    /^-?\d+$/.test(year) &&
    /^\d{2}$/.test(month) &&
    name === hash.slice(0, DERIVATIVE_HASH_PREFIX_LENGTH).toLowerCase() + '.jpg' &&
    extra === undefined
  );
}

export const previewForThumbnail = (thumbnailPath: string) =>
  thumbnailPath.replace(/^thumbnails\//, 'previews/').replace(/\.jpg$/, '.preview');

export const mediaDateParts = (date: Date) => [
  String(date.getUTCFullYear()),
  String(date.getUTCMonth() + 1).padStart(2, '0'),
];

export function getUploadDirectory(shelfId: string, capturedAt: Date) {
  return resolveStorageShelfPath(shelfId, '_media', ...mediaDateParts(capturedAt));
}

type DerivativeAssetPath = {
  shelfId: string;
  capturedAt: Date;
  hash: string;
};

export const getThumbnailOutputPath = (asset: DerivativeAssetPath) => {
  assertValidShelfId(asset.shelfId);
  if (Number.isNaN(asset.capturedAt.getTime()) || !/^[a-f0-9]{64}$/i.test(asset.hash)) {
    throw invalidPath();
  }

  const hashPrefix = asset.hash.slice(0, DERIVATIVE_HASH_PREFIX_LENGTH).toLowerCase();
  return path.join(
    environment.appDataPath,
    'thumbnails',
    asset.shelfId,
    ...mediaDateParts(asset.capturedAt),
    `${hashPrefix}.jpg`
  );
};

export const getStoredThumbnailPathForMedia = (asset: DerivativeAssetPath) =>
  relativeToRoot(environment.appDataPath, getThumbnailOutputPath(asset));

function getNormalizedDimensions(metadata: Metadata) {
  const isRotated = metadata.orientation !== undefined && [5, 6, 7, 8].includes(metadata.orientation);
  const width = isRotated ? metadata.height : metadata.width;
  const height = isRotated ? metadata.width : metadata.height;

  return { width: width ?? 0, height: height ?? 0 };
}

type ExifrOptions = { pick: Array<string | number> };

// In a child process /proc/self would refer to the child's own descriptors.
const childProcessPath = (filePath: string) => filePath.replace(/^\/proc\/self\/fd\//, `/proc/${process.pid}/fd/`);

async function parseExifWithExifTool(filePath: string, { pick }: ExifrOptions) {
  const picked = pick.filter((tag) => typeof tag === 'string');
  const includesGps = pick.some((tag) => typeof tag === 'number' && tag >= 0x0001 && tag <= 0x0004);
  const tags = includesGps ? [...picked, 'GPSLatitude', 'GPSLongitude'] : picked;
  const uniqueTags = [...new Set(tags)];
  const { stdout } = await execFileAsync(
    'exiftool',
    ['-j', '-n', '-q', '-q', ...uniqueTags.map((tag) => `-${tag}`), '--', childProcessPath(filePath)],
    { encoding: 'utf8', timeout: MEDIA_TIMEOUT_MS }
  );
  const parsed: unknown = JSON.parse(stdout);
  const result = Array.isArray(parsed) && isRecord(parsed[0]) ? parsed[0] : null;
  if (!result) {
    return undefined;
  }

  if (includesGps) {
    if (typeof result.GPSLatitude === 'number') result.latitude = result.GPSLatitude;
    if (typeof result.GPSLongitude === 'number') result.longitude = result.GPSLongitude;
  }

  return result;
}

export async function parseExif(source: string, options: ExifrOptions, mediaName = source) {
  let input: Buffer;
  try {
    const { exif } = await sharp(source).metadata();
    if (!exif) return requiresImageDerivative(mediaName) ? await parseExifWithExifTool(source, options) : undefined;
    input = exif.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX) ? exif.subarray(EXIF_PREFIX.length) : exif;
  } catch (error) {
    if (!requiresImageDerivative(mediaName)) throw error;
    return parseExifWithExifTool(source, options);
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
      ...videoInputOptions,
      '-i',
      filePath,
    ],
    { encoding: 'utf8', timeout: MEDIA_TIMEOUT_MS, killSignal: 'SIGKILL' }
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
    worker.once('message', (message: HeicWorkerResult) => {
      if (message instanceof ArrayBuffer) {
        resolve(Buffer.from(message));
      } else {
        reject(new Error(message.error));
      }
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`HEIC conversion worker exited with code ${code}.`));
      }
    });
  });
}

async function extractRawPreview(filePath: string) {
  let lastError: unknown;

  for (const tag of RAW_PREVIEW_TAGS) {
    try {
      const { stdout } = await execFileAsync('exiftool', ['-b', `-${tag}`, '-q', '-q', '--', filePath], {
        encoding: 'buffer',
        timeout: MEDIA_TIMEOUT_MS,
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
  mediaName: string,
  operation: (preparedSource: Buffer | string) => Promise<T>
) {
  const extension = getFileExtension(mediaName);

  if (RAW_IMAGE_EXTENSIONS.has(extension)) {
    return await operation(await extractRawPreview(childProcessPath(mediaPath)));
  }

  if (!HEIF_IMAGE_EXTENSIONS.has(extension)) {
    return await operation(mediaPath);
  }

  try {
    return await operation(mediaPath);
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
      '-nostdin',
      ...videoInputOptions,
      '-i',
      childProcessPath(sourcePath),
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
    { timeout: MEDIA_TIMEOUT_MS, killSignal: 'SIGKILL' }
  );
}

function resize(image: Sharp, size: number) {
  return image.resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true });
}

export async function prepareMediaDerivatives(input: {
  mediaPath: string;
  mediaName?: string;
  thumbnailPath?: string;
  previewPath?: string;
  settings: MediaSettings;
}) {
  const { mediaPath, mediaName = mediaPath, thumbnailPath, settings } = input;
  const previewPath = settings.previewsEnabled ? input.previewPath : undefined;
  const { thumbnailMaxSize, previewMaxSize } = settings;
  if (isSupportedVideo(mediaName)) {
    if (thumbnailPath) {
      await createVideoFrame(
        mediaPath,
        thumbnailPath,
        `scale='min(iw,${thumbnailMaxSize})':'min(ih,${thumbnailMaxSize})':force_original_aspect_ratio=decrease`
      );
    }
    return;
  }
  if (!isSupportedImage(mediaName)) throw new Error('Unsupported media derivative input');
  if (thumbnailPath) await fs.promises.mkdir(path.dirname(thumbnailPath), { recursive: true });
  if (previewPath) await fs.promises.mkdir(path.dirname(previewPath), { recursive: true });

  return withStillImageSource(mediaPath, mediaName, async (source) => {
    const image = sharp(source).rotate();
    const thumbnail = (input: Sharp, target: string) =>
      resize(input, thumbnailMaxSize).jpeg({ quality: THUMBNAIL_JPEG_QUALITY }).toFile(target);

    if (!previewPath) {
      if (thumbnailPath) await thumbnail(image, thumbnailPath);
      return;
    }
    const preview = (input: Sharp) =>
      resize(input, previewMaxSize).jpeg({ quality: PREVIEW_JPEG_QUALITY, progressive: true }).toFile(previewPath);
    const { width, height } = getNormalizedDimensions(await image.metadata());
    if (!width || !height) throw new Error('Missing image dimensions');
    if (!requiresImageDerivative(mediaName) && Math.max(width, height) <= previewMaxSize) {
      if (thumbnailPath) await thumbnail(image, thumbnailPath);
      await fs.promises.copyFile(mediaPath, previewPath);
      return getFileMimeType(mediaName);
    }

    if (thumbnailPath) {
      // Decode once at the largest requested resolution, without re-encoding a JPEG to make the other size.
      const { data, info } = await resize(image, Math.max(thumbnailMaxSize, previewMaxSize))
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true });
      const decoded = () => sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
      await thumbnail(decoded(), thumbnailPath);
      await preview(decoded());
    } else {
      await preview(image);
    }
    return 'image/jpeg';
  });
}

export async function readImageDimensions(filePath: string, mediaName = filePath) {
  // Embedded RAW preview dimensions do not describe the original image.
  if (RAW_IMAGE_EXTENSIONS.has(getFileExtension(mediaName))) {
    return { width: 0, height: 0 };
  }

  return await withStillImageSource(filePath, mediaName, async (source) =>
    getNormalizedDimensions(await sharp(source).metadata())
  );
}
