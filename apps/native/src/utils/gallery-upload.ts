export type GalleryUploadEntry = 'device-selection' | 'picker';

export const getGalleryUploadEntry = (platform: string, selectedDevicePhotoCount: number): GalleryUploadEntry =>
  platform !== 'web' && selectedDevicePhotoCount > 0 ? 'device-selection' : 'picker';
