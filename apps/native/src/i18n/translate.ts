import { apiMessageKeys, readApiMessage } from '@repo/shared/common';
import { type TFunction } from 'i18next';
import { ApiError } from '../api/_client';
import { fileSize } from '../utils/common';

// Only client-side validation can supply a local translation key.
export class LocalMessageError extends Error {
  constructor(
    readonly key: string,
    readonly params?: Record<string, string>
  ) {
    super(key);
  }
}

const descriptorMessage = (t: TFunction, value: unknown, defaultValue: string) => {
  const descriptor = readApiMessage(value);
  if (!descriptor) return defaultValue;
  const replace = descriptor.params && { limit: fileSize(descriptor.params.maxBytes) };
  return t(apiMessageKeys[descriptor.message], { defaultValue, replace });
};

export const translateDescriptor = (t: TFunction, value: unknown, fallbackKey = 'genericError') =>
  descriptorMessage(t, value, t(fallbackKey));

export const tApiErr = (
  t: TFunction,
  error: unknown,
  fallbackKey = 'genericError',
  params?: Record<string, string | undefined>
) => {
  const defaultValue = t(fallbackKey, { replace: params });
  if (error instanceof LocalMessageError) return t(error.key, { defaultValue, replace: error.params });
  if (error instanceof ApiError) return descriptorMessage(t, error.responseBody, defaultValue);
  if (error instanceof Error || typeof error !== 'object') return defaultValue;
  return descriptorMessage(t, error, defaultValue);
};
