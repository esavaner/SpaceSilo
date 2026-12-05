import sharp, { type Metadata } from 'sharp';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'node:util';
import { getFileMimeType } from '@repo/shared/common';
import { environment } from '@/common/env.validation';
import { Err } from '@/common/api-message';
import { assertValidGroupId, resolveStorageGroupPath } from '@/common/group-path';
import { isSupportedVideo, parseVideoMetadata, SUPPORTED_VIDEO_EXTENSIONS } from './video-assets';

export { isSupportedVideo, parseVideoMetadata, type VideoAssetMetadata } from './video-assets';

const THUMBNAIL_HEIGHT = 300;
const THUMBNAIL_JPEG_QUALITY = 82;
const PREVIEW_MAX_WIDTH = 1920;
const PREVIEW_MAX_HEIGHT = 1080;
const PREVIEW_JPEG_QUALITY = 90;
const DERIVATIVE_HASH_PREFIX_LENGTH = 16;
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.avif']);
const GALLERY_IMAGE_EXTENSIONS = new Set([
  ...SUPPORTED_IMAGE_EXTENSIONS,
  ...SUPPORTED_VIDEO_EXTENSIONS,
  '.heic',
  '.heif',
  '.cr2',
  '.cr3',
  '.nef',
  '.arw',
  '.dng',
  '.raf',
  '.orf',
  '.rw2',
]);
// Extensions that may appear before a sidecar extension, as in IMG_1.jpg.xmp.
const KNOWN_MEDIA_EXTENSIONS = new Set(GALLERY_IMAGE_EXTENSIONS);
const IGNORED_FILE_NAMES = new Set(['thumbs.db', 'desktop.ini']);
const execFileAsync = promisify(execFile);

export const getMimeType = (filePath: string) => getFileMimeType(filePath);

export const getStoragePaths = () => ({
  storagePath: environment.storagePath,
  thumbnailsPath: path.join(environment.appDataPath, 'thumbnails'),
  previewsPath: path.join(environment.appDataPath, 'previews'),
});

const toPortablePath = (value: string) => value.split(path.sep).join('/');

const invalidPath = () => Err.BadRequest('api.photos.invalidPath');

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

export async function hashFile(filePath: string) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export const isSupportedImage = (filePath: string) =>
  SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export const isSupportedMedia = (filePath: string) => isSupportedImage(filePath) || isSupportedVideo(filePath);

export const isGalleryImage = (filePath: string) => GALLERY_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export const isIgnoredFile = (filePath: string) => {
  const name = path.basename(filePath).toLowerCase();
  return name.startsWith('.') || IGNORED_FILE_NAMES.has(name);
};

export function getMediaFileStem(fileName: string) {
  let stem = path.parse(fileName).name;
  const innerExtension = path.extname(stem).toLowerCase();

  if (KNOWN_MEDIA_EXTENSIONS.has(innerExtension)) {
    stem = stem.slice(0, -innerExtension.length);
  }

  return stem;
}

// Files in the same directory with the same stem (any extension) belong to one media item.
export function getStemKey(relativeDir: string, fileName: string) {
  return path.posix.join(relativeDir.split(path.sep).join('/'), getMediaFileStem(fileName)).toLowerCase();
}

export function getStemKeyForStoredFile(
  filePath: string,
  groupId: string,
  groupPath = resolveStorageGroupPath(groupId)
) {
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

export const getStoredThumbnailPath = (thumbnailPath: string) => relativeToRoot(environment.appDataPath, thumbnailPath);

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
  getStoredThumbnailPath(getThumbnailOutputPath(asset));

export function getNormalizedDimensions(metadata: Metadata) {
  const isRotated = metadata.orientation !== undefined && [5, 6, 7, 8].includes(metadata.orientation);
  const width = isRotated ? metadata.height : metadata.width;
  const height = isRotated ? metadata.width : metadata.height;

  return { width: width ?? 0, height: height ?? 0 };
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

export async function createThumbnail(source: Buffer | string, targetPath: string) {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  if (typeof source === 'string' && isSupportedVideo(source)) {
    await createVideoFrame(source, targetPath, `scale=-2:${THUMBNAIL_HEIGHT}`);
    return;
  }

  await sharp(source)
    .rotate()
    .resize({ height: THUMBNAIL_HEIGHT })
    .jpeg({ quality: THUMBNAIL_JPEG_QUALITY })
    .toFile(targetPath);
}

// Small images need no preview; returns false and removes any stale one.
async function createPreview(source: Buffer | string, targetPath: string) {
  const image = sharp(source).rotate();
  const { width, height } = getNormalizedDimensions(await image.metadata());

  if (width && height && width <= PREVIEW_MAX_WIDTH && height <= PREVIEW_MAX_HEIGHT) {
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

export async function ensurePreviewAsset(imagePath: string, asset: DerivativeAssetPath, source?: Buffer | string) {
  const previewPath = getPreviewOutputPath(asset);
  if (!isSupportedImage(imagePath)) {
    return null;
  }

  try {
    await fs.promises.access(previewPath);
    return previewPath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  const resolvedSource = source ?? imagePath;
  try {
    await fs.promises.access(typeof resolvedSource === 'string' ? resolvedSource : imagePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  return (await createPreview(resolvedSource, previewPath)) ? previewPath : null;
}
