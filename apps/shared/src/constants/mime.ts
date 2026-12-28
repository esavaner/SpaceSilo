export const DEFAULT_MIME_TYPE = 'application/octet-stream';

const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.7z': 'application/x-7z-compressed',
  '.aac': 'audio/aac',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.c': 'text/plain',
  '.cpp': 'text/plain',
  '.cs': 'text/plain',
  '.css': 'text/css',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.go': 'text/plain',
  '.gz': 'application/gzip',
  '.h': 'text/plain',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.java': 'text/plain',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.jsx': 'text/javascript',
  '.kt': 'text/plain',
  '.m4a': 'audio/mp4',
  '.m4v': 'video/mp4',
  '.markdown': 'text/markdown',
  '.md': 'text/markdown',
  '.mjs': 'text/javascript',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.opus': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.php': 'text/plain',
  '.png': 'image/png',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.py': 'text/plain',
  '.rar': 'application/vnd.rar',
  '.rb': 'text/plain',
  '.rs': 'text/plain',
  '.scss': 'text/plain',
  '.sh': 'text/plain',
  '.sql': 'text/plain',
  '.svg': 'image/svg+xml',
  '.swift': 'text/plain',
  '.tar': 'application/x-tar',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ts': 'text/plain',
  '.tsv': 'text/tab-separated-values',
  '.tsx': 'text/plain',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xml': 'application/xml',
  '.xmp': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.zip': 'application/zip',
});

const RAW_MIME_TYPE = 'image/x-raw';
export const HEIF_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.heic', '.heif']);
export const RAW_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.arw',
  '.cr2',
  '.cr3',
  '.dng',
  '.nef',
  '.orf',
  '.raf',
  '.rw2',
]);
const TEXT_APPLICATION_MIME_TYPES = new Set([
  'application/javascript',
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/yaml',
]);
const UNSUPPORTED_PREVIEW_MIME_TYPES = new Set(['image/heic', 'image/heif', RAW_MIME_TYPE]);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);

export type ViewerFileKind = 'image' | 'video' | 'audio' | 'pdf' | 'markdown' | 'text' | 'fallback';
type ViewerFileKindOptions = {
  previewAvailable?: boolean;
};

// Storage paths and Camera Roll names are literal. A '#' or '?' does not end a filename.
export function extensionIndex(basename: string) {
  const dot = basename.lastIndexOf('.');
  return dot > 0 ? dot : basename.length;
}

export const filenameExtension = (basename: string) => basename.slice(extensionIndex(basename)).toLowerCase();
export const fileBasename = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
export const getFileExtension = (path: string) => filenameExtension(fileBasename(path));
export const fileExtensionLabel = (path: string) => getFileExtension(path).slice(1);

export const getFileMimeType = (name: string) => {
  const extension = getFileExtension(name);
  if (RAW_IMAGE_EXTENSIONS.has(extension)) return RAW_MIME_TYPE;
  return MIME_TYPES[extension] ?? DEFAULT_MIME_TYPE;
};

export const getViewerFileKind = (
  name: string,
  mimeType?: string,
  options: ViewerFileKindOptions = {}
): ViewerFileKind => {
  const declaredMimeType = mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  const resolvedMimeType =
    declaredMimeType && declaredMimeType !== DEFAULT_MIME_TYPE ? declaredMimeType : getFileMimeType(name);

  if (UNSUPPORTED_PREVIEW_MIME_TYPES.has(resolvedMimeType) && !options.previewAvailable) return 'fallback';
  if (resolvedMimeType === 'application/pdf') return 'pdf';
  if (resolvedMimeType === 'image/svg+xml') return 'text';
  if (resolvedMimeType.startsWith('image/')) return 'image';
  if (resolvedMimeType.startsWith('video/')) return 'video';
  if (resolvedMimeType.startsWith('audio/')) return 'audio';
  if (
    resolvedMimeType === 'text/markdown' ||
    (resolvedMimeType === 'text/plain' && MARKDOWN_EXTENSIONS.has(getFileExtension(name)))
  ) {
    return 'markdown';
  }
  if (resolvedMimeType.startsWith('text/') || TEXT_APPLICATION_MIME_TYPES.has(resolvedMimeType)) return 'text';
  return 'fallback';
};

// Guest previews never embed active documents on the signed-in application's origin.
export function getGuestPreview(name: string, gallery = false) {
  const kind = getViewerFileKind(name, undefined, { previewAvailable: gallery });
  if (kind === 'fallback' || kind === 'pdf' || getFileExtension(name) === '.svg') return 'none';
  return kind === 'markdown' ? 'text' : kind;
}
