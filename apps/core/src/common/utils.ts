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
