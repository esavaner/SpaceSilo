import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ApiMessage, ApiMessageKey } from '@repo/shared/common';

export const Err = {
  BadRequest: (message: ApiMessageKey) => new BadRequestException(message),
  Unauthorized: (message: ApiMessageKey) => new UnauthorizedException(message),
  ServiceUnavailable: (message: ApiMessageKey) => new ServiceUnavailableException(message),
  Forbidden: (message: ApiMessageKey) => new ForbiddenException(message),
  NotFound: (message: ApiMessageKey) => new NotFoundException(message),
  FileTooLarge: (maxBytes: number) =>
    new PayloadTooLargeException({ message: 'api.filesUploadTooLarge', params: { maxBytes } } satisfies ApiMessage),
  Conflict: (message: ApiMessageKey) => new ConflictException(message),
};

// The same transfer errors apply to backups, Gallery and Files.
export const invalidPath = () => Err.BadRequest('api.filesInvalidPath');
export const invalidCopy = () => Err.Conflict('api.file.verificationFailed');
export const sourceChanged = () => Err.Conflict('api.file.sourceChanged');

export function requireText(value: string | null | undefined, message: ApiMessageKey) {
  const text = value?.trim();
  if (!text) throw Err.BadRequest(message);
  return text;
}

export const defaultMessageByStatus: Partial<Record<number, ApiMessageKey>> = {
  [HttpStatus.BAD_REQUEST]: 'api.commonErrorBadRequest',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'api.upload.tooLarge',
  [HttpStatus.UNAUTHORIZED]: 'api.commonUnauthorized',
  [HttpStatus.FORBIDDEN]: 'api.commonForbidden',
  [HttpStatus.NOT_FOUND]: 'api.commonErrorNotFound',
  [HttpStatus.CONFLICT]: 'api.commonConflict',
  [HttpStatus.TOO_MANY_REQUESTS]: 'api.commonTooManyRequests',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'api.commonInternalServerError',
};
