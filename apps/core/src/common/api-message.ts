import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

export const Err = {
  BadRequest: (message: string) => new BadRequestException(message),
  Unauthorized: (message: string) => new UnauthorizedException(message),
  ServiceUnavailable: (message: string) => new ServiceUnavailableException(message),
  Forbidden: (message: string) => new ForbiddenException(message),
  NotFound: (message: string) => new NotFoundException(message),
  Conflict: (message: string) => new ConflictException(message),
};

export function requireText(value: string | null | undefined, message: string) {
  const text = value?.trim();
  if (!text) throw Err.BadRequest(message);
  return text;
}

export const defaultMessageByStatus: Partial<Record<HttpStatus, string>> = {
  [HttpStatus.BAD_REQUEST]: 'api.commonErrorBadRequest',
  [HttpStatus.UNAUTHORIZED]: 'api.commonUnauthorized',
  [HttpStatus.FORBIDDEN]: 'api.commonForbidden',
  [HttpStatus.NOT_FOUND]: 'api.commonErrorNotFound',
  [HttpStatus.CONFLICT]: 'api.commonConflict',
  [HttpStatus.TOO_MANY_REQUESTS]: 'api.commonTooManyRequests',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'api.commonInternalServerError',
};
