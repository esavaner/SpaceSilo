import type { AlbumSearchPathItem } from '../dto/album.dto';
import { compareText, type DatedItem } from './common';
import { RAW_IMAGE_EXTENSIONS } from './mime';

export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  '.heic',
  '.heif',
  ...RAW_IMAGE_EXTENSIONS,
]);
export const SUPPORTED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

// Use the literal basename. A '#' or '?' can be part of a filename here.
export function getMediaFileStem(filename: string) {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const inner = stem.lastIndexOf('.');
  if (inner <= 0) return stem;
  const extension = stem.slice(inner).toLowerCase();
  // IMG.jpg.xmp belongs to IMG.jpg, but IMG.edit.xmp belongs to IMG.edit.jpg.
  return SUPPORTED_IMAGE_EXTENSIONS.has(extension) || SUPPORTED_VIDEO_EXTENSIONS.has(extension)
    ? stem.slice(0, inner)
    : stem;
}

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

export const GALLERY_PAGE_SIZE = 60;

export const MAX_DERIVATIVE_SIZE = 8192;
export const mediaJobActions = ['thumbnails', 'previews', 'clearPreviews'] as const;
export type MediaJobAction = (typeof mediaJobActions)[number];

export type GalleryItemType = 'photo' | 'album';

type GalleryPosition = DatedItem & { type?: string; serverId?: string };

// The server cursor ends at the item type. Only the client needs the source tie-breaker.
export const compareGalleryItems = (a: GalleryPosition, b: GalleryPosition) =>
  +new Date(b.capturedAt ?? b.createdAt) - +new Date(a.capturedAt ?? a.createdAt) ||
  compareText(b.id, a.id) ||
  Number(a.type === 'album') - Number(b.type === 'album') ||
  compareText(a.serverId ?? '', b.serverId ?? '');

export const galleryViewModes = [
  'photos-only',
  'photos-and-albums',
  'albums-only',
  'photos-not-in-albums-only',
] as const;

export type GalleryViewMode = (typeof galleryViewModes)[number];

export const galleryScanStatuses = ['idle', 'running', 'completed', 'failed'] as const;

export type GalleryScanStatus = (typeof galleryScanStatuses)[number];

export const galleryScanModes = ['index', 'index-and-organize'] as const;

export type GalleryScanMode = (typeof galleryScanModes)[number];

export const galleryScanPhases = [
  'idle',
  'resetting',
  'discovering',
  'hashing',
  'organizing',
  'reconciling',
  'completed',
  'failed',
] as const;

export type GalleryScanPhase = (typeof galleryScanPhases)[number];
