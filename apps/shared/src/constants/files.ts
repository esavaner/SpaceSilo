import { compareText, isNonNegativeSafeInteger } from './common';
import { extensionIndex } from './mime';
import type { TransferAction } from '../dto/transfer.dto';

// Local transfers require edit access on both shelves. Remote copies only read the source.
export const remoteFileSourceAccess = (action: TransferAction) => (action === 'copy' ? 'read' : 'edit');

export const transferChunkSize = 2 * 1024 * 1024;
export const transferChunkLength = (size: number, offset: number) => Math.min(transferChunkSize, size - offset);
export const isResumeOffset = (offset: unknown, size: number): offset is number =>
  isNonNegativeSafeInteger(offset) && offset <= size;

// A single literal filename in an upload or ZIP entry, never a path.
export const FILENAME_SEGMENT = /^(?!\.{1,2}$)[^/\\:\0]+$/;

// API paths use forward slashes and an empty string for the root.
export const childFileUri = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

export const totalFileSize = (files: readonly { size: number | null }[]) =>
  files.reduce((total, file) => total + (file.size ?? 0), 0);

// The input is a single filename. Keep the final extension, including its original case.
export function numberedFilename(filename: string, index: number, directory = false) {
  if (!index) return filename;
  const split = directory ? filename.length : extensionIndex(filename);
  return filename.slice(0, split) + ' (' + index + ')' + filename.slice(split);
}

// Scope collisions to one ZIP directory and preserve the original spelling in the archive.
export function createArchiveNamer(key = (name: string) => name.normalize().toLowerCase()) {
  const names = new Set<string>();
  const next = new Map<string, number>();
  return (original: string, directory = false) => {
    // Files and folders put the suffix on opposite sides of the extension.
    const series = (directory ? 'd' : 'f') + original;
    let index = next.get(series) ?? 0;
    for (;;) {
      const name = numberedFilename(original, index++, directory);
      const candidate = key(name);
      if (names.has(candidate)) continue;
      names.add(candidate);
      if (index > 1) next.set(series, index);
      return name;
    }
  };
}

export const fileSortFields = ['name', 'size', 'date', 'type'] as const;
export type FileSort = { sort: (typeof fileSortFields)[number]; order: 1 | -1 };

type SortableFile = {
  name: string;
  uri?: string;
  shelfId?: string;
  serverId?: string;
  isDirectory: boolean;
  size?: number;
  modificationTime?: Date | string;
  type?: string;
};

const compareFileNames = (a: string, b: string) => compareText(a.toLowerCase(), b.toLowerCase()) || compareText(a, b);

const modifiedTime = (time: SortableFile['modificationTime']) =>
  typeof time === 'string' ? Date.parse(time) : (time?.getTime() ?? 0);

export const fileComparator =
  ({ sort, order }: FileSort) =>
  (a: SortableFile, b: SortableFile) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    let difference = 0;
    if (sort === 'size') difference = (a.size ?? 0) - (b.size ?? 0);
    if (sort === 'date') difference = modifiedTime(a.modificationTime) - modifiedTime(b.modificationTime);
    if (sort === 'type' && !a.isDirectory) difference = compareText(a.type ?? '', b.type ?? '');
    return (
      (difference || compareFileNames(a.name, b.name)) * order ||
      compareText(a.shelfId ?? '', b.shelfId ?? '') ||
      compareText(a.uri ?? '', b.uri ?? '') ||
      compareText(a.serverId ?? '', b.serverId ?? '')
    );
  };
