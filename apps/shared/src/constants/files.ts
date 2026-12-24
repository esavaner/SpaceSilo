import { compareText } from './common';

export const transferChunkSize = 2 * 1024 * 1024;

// API paths use forward slashes and an empty string for the root.
export const childFileUri = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

export const totalFileSize = (files: readonly { size: number | null }[]) =>
  files.reduce((total, file) => total + (file.size ?? 0), 0);

// The input is a single filename. Keep the final extension, including its original case.
export function numberedFilename(filename: string, index: number, directory = false) {
  if (!index) return filename;
  const dot = directory ? -1 : filename.lastIndexOf('.');
  const split = dot > 0 ? dot : filename.length;
  return filename.slice(0, split) + ' (' + index + ')' + filename.slice(split);
}

// Scope collisions to one ZIP directory and preserve the original spelling in the archive.
export function createArchiveNamer(key = (name: string) => name.normalize().toLowerCase()) {
  const names = new Set<string>();
  return (original: string, directory = false) => {
    let name = original;
    for (let i = 1; names.has(key(name)); i++) name = numberedFilename(original, i, directory);
    names.add(key(name));
    return name;
  };
}

export const fileSortFields = ['name', 'size', 'date', 'type'] as const;
export type FileSort = { sort: (typeof fileSortFields)[number]; order: 1 | -1 };

type SortableFile = {
  name: string;
  uri?: string;
  groupId?: string;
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
      compareText(a.groupId ?? '', b.groupId ?? '') ||
      compareText(a.uri ?? '', b.uri ?? '') ||
      compareText(a.serverId ?? '', b.serverId ?? '')
    );
  };
