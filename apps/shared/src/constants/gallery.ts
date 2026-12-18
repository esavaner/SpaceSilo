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

export const GALLERY_PAGE_SIZE = 60;

export const MAX_DERIVATIVE_SIZE = 8192;
export const mediaJobActions = ['thumbnails', 'previews', 'clearPreviews'] as const;
export type MediaJobAction = (typeof mediaJobActions)[number];

export type GalleryItemType = 'photo' | 'album';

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
