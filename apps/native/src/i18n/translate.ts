import { apiMessageKeys, readApiMessage } from '@repo/shared/common';
import { type TFunction } from 'i18next';
import { ApiError } from '../api/_client';
import { fileSize } from '../utils/common';

const localeKeys: Record<string, string> = apiMessageKeys;

// Only client-side validation can supply a local translation key.
export class LocalMessageError extends Error {
  constructor(
    readonly key: string,
    readonly params?: Record<string, string>
  ) {
    super(key);
  }
}

export const translateDescriptor = (t: TFunction, value: unknown, fallbackKey = 'genericError') => {
  const descriptor = readApiMessage(value);
  if (!descriptor) return t(fallbackKey);
  const replace = descriptor.params && { limit: fileSize(descriptor.params.maxBytes) };
  return t(localeKeys[descriptor.message] ?? descriptor.message, { defaultValue: t(fallbackKey), replace });
};

export const tApiErr = (t: TFunction, error: unknown, fallbackKey = 'genericError') => {
  if (error instanceof LocalMessageError) return t(error.key, { defaultValue: t(fallbackKey), replace: error.params });
  if (error instanceof ApiError) return translateDescriptor(t, error.responseBody, fallbackKey);
  if (error instanceof Error || typeof error !== 'object') return t(fallbackKey);
  return translateDescriptor(t, error, fallbackKey);
};
