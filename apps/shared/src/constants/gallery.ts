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
