export const formatErrorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? ` (${String(error.code)})` : '';

export function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT') throw error;
}
