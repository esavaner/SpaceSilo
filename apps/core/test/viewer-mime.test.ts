import { getFileMimeType, getViewerFileKind } from '@repo/shared/common';
import { describe, expect, it } from 'vitest';

describe('viewer MIME helpers', () => {
  it.each([
    ['photo.JPG', 'image/jpeg', 'image'],
    ['clip.mp4', 'video/mp4', 'video'],
    ['song.flac', 'audio/flac', 'audio'],
    ['manual.pdf', 'application/pdf', 'pdf'],
    ['README.md', 'text/markdown', 'markdown'],
    ['photo.heic', 'image/heic', 'fallback'],
    ['negative.dng', 'image/x-raw', 'fallback'],
    ['archive.zip', 'application/zip', 'fallback'],
  ] as const)('maps %s to %s', (name, mimeType, kind) => {
    expect(getFileMimeType(name)).toBe(mimeType);
    expect(getViewerFileKind(name)).toBe(kind);
  });

  it('dispatches from a declared MIME type when the extension is unknown', () => {
    expect(getViewerFileKind('download', 'video/webm')).toBe('video');
  });

  it('falls back to the extension when a server reports an octet stream', () => {
    expect(getViewerFileKind('notes.json', 'application/octet-stream')).toBe('text');
  });

  it('recognizes Markdown when a server reports plain text', () => {
    expect(getViewerFileKind('README.md', 'text/plain')).toBe('markdown');
  });

  it.each(['photo.heic', 'negative.dng'])('uses a generated preview for %s', (name) => {
    expect(getViewerFileKind(name, undefined, { previewAvailable: true })).toBe('image');
  });
});
