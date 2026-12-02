export const galleryItemTypes = ['photo', 'album'] as const;

export type GalleryItemType = (typeof galleryItemTypes)[number];

export const galleryViewModes = [
  'photos-only',
  'photos-and-albums',
  'albums-only',
  'photos-not-in-albums-only',
] as const;

export type GalleryViewMode = (typeof galleryViewModes)[number];
