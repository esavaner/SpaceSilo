import type { AlbumSearchPathItem } from '../dto/album.dto';
import { compareDates, compareText, type DatedItem } from './common';
import { extensionIndex, fileBasename, getFileExtension, HEIF_IMAGE_EXTENSIONS, RAW_IMAGE_EXTENSIONS } from './mime';

export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  ...HEIF_IMAGE_EXTENSIONS,
  ...RAW_IMAGE_EXTENSIONS,
]);
export const SUPPORTED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

export const isSupportedImage = (path: string) => SUPPORTED_IMAGE_EXTENSIONS.has(getFileExtension(path));
export const isRawImage = (path: string) => RAW_IMAGE_EXTENSIONS.has(getFileExtension(path));
export const isRawPair = (a: string, b: string) =>
  isSupportedImage(a) && isSupportedImage(b) && isRawImage(a) !== isRawImage(b);
export const isSupportedVideo = (path: string) => SUPPORTED_VIDEO_EXTENSIONS.has(getFileExtension(path));
export const isSupportedMedia = (path: string) => {
  const extension = getFileExtension(path);
  return SUPPORTED_IMAGE_EXTENSIONS.has(extension) || SUPPORTED_VIDEO_EXTENSIONS.has(extension);
};

// Use the literal basename. A '#' or '?' can be part of a filename here.
export function getMediaFileStem(filename: string) {
  const name = fileBasename(filename);
  const stem = name.slice(0, extensionIndex(name));
  // IMG.jpg.xmp belongs to IMG.jpg, but IMG.edit.xmp belongs to IMG.edit.jpg.
  return isSupportedMedia(stem) ? stem.slice(0, extensionIndex(stem)) : stem;
}

export const mediaStemKey = (name: string) => getMediaFileStem(name).toLowerCase();

export function buildAlbumPath(
  albums: ReadonlyMap<string, AlbumSearchPathItem & { parentId?: string | null }>,
  albumId?: string | null
) {
  const path: AlbumSearchPathItem[] = [];
  const visited = new Set<string>();
  while (albumId && !visited.has(albumId)) {
    const album = albums.get(albumId);
    if (!album) break;
    visited.add(albumId);
    path.push({ id: album.id, name: album.name });
    albumId = album.parentId;
  }
  return path.reverse();
}

export const isGalleryDate = (date: Date) => date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999;

// The per-photo check in Core also verifies the resulting date is within years 1–9999.
export const isCaptureOffset = (minutes: number) =>
  Number.isInteger(minutes) && minutes !== 0 && Math.abs(minutes) <= 10_000 * 366 * 24 * 60;

export const GALLERY_PAGE_SIZE = 60;

export const MAX_DERIVATIVE_SIZE = 8192;
export const mediaJobActions = ['thumbnails', 'previews', 'clearPreviews'] as const;
export type MediaJobAction = (typeof mediaJobActions)[number];

export type GalleryItemType = 'photo' | 'album';

// Photo and album IDs are unique only within their own table.
export const galleryRowKey = (type: string, id: string) => type + ':' + id;

type GalleryIdentity = { id: string; type?: string; serverId?: string };
type GalleryPosition = DatedItem & GalleryIdentity;

// Keep Camera Roll provider order for ties. Server rows follow the SQL cursor,
// with the connection as a final tie-breaker across servers.
export function compareGalleryTie(a: GalleryIdentity, b: GalleryIdentity) {
  const localA = a.serverId === 'device';
  const localB = b.serverId === 'device';
  if (localA || localB) return Number(localA) - Number(localB);
  return (
    compareText(b.id, a.id) ||
    Number(a.type === 'album') - Number(b.type === 'album') ||
    compareText(a.serverId ?? '', b.serverId ?? '')
  );
}

export const compareGalleryItems = (a: GalleryPosition, b: GalleryPosition) =>
  compareDates(a, b) || compareGalleryTie(a, b);

export const galleryViewModes = [
  'photos-only',
  'photos-and-albums',
  'albums-only',
  'photos-not-in-albums-only',
] as const;

export type GalleryViewMode = (typeof galleryViewModes)[number];

export type GalleryScanStatus = 'idle' | 'running' | 'completed' | 'failed';

export const galleryScanModes = ['index', 'index-and-organize'] as const;

export type GalleryScanMode = (typeof galleryScanModes)[number];

export const galleryScanPhases = [
  'idle',
  'resetting',
  'discovering',
  'hashing',
  'organizing',
  'completed',
  'failed',
] as const;

export type GalleryScanPhase = (typeof galleryScanPhases)[number];
