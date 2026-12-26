import type { IncomingMessage } from 'node:http';
import type { ApiMessageKey } from '@repo/shared/common';
import { Err } from './api-message';

// Hold the key until the surrounding using scope finishes, including failed requests.
export function reserve(active: Set<string>, key: string, conflict: ApiMessageKey) {
  if (active.has(key)) throw Err.Conflict(conflict);
  active.add(key);
  return { [Symbol.dispose]: () => active.delete(key) };
}

export const formatErrorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? ` (${String(error.code)})` : '';

export function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT') throw error;
}

// Bound binary uploads and peer replies even without a Content-Length header.
export async function readBody(message: IncomingMessage, limit: number, tooLarge: () => Error) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
