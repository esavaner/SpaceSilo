export const galleryItemTypes = ['photo', 'album'] as const;

export type GalleryItemType = (typeof galleryItemTypes)[number];

export const galleryViewModes = [
  'photos-only',
  'photos-and-albums',
  'albums-only',
  'photos-not-in-albums-only',
] as const;

export type GalleryViewMode = (typeof galleryViewModes)[number];

export const galleryScanStatuses = ['idle', 'running', 'completed', 'failed'] as const;

export type GalleryScanStatus = (typeof galleryScanStatuses)[number];

export const galleryScanPhases = [
  'idle',
  'resetting',
  'discovering',
  'hashing',
  'reconciling',
  'completed',
  'failed',
] as const;

export type GalleryScanPhase = (typeof galleryScanPhases)[number];
