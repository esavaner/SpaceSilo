export const formatErrorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? ` (${String(error.code)})` : '';
