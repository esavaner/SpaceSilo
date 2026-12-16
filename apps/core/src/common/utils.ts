import { parse } from 'node:path';

export const numberedFilename = (filename: string, index: number, directory = false) => {
  if (!index) return filename;
  if (directory) return `${filename} (${index})`;
  const { name, ext } = parse(filename);
  return `${name} (${index})${ext}`;
};

export const formatErrorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? ` (${String(error.code)})` : '';
