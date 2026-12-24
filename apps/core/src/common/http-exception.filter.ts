import { ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { isRecord, readApiMessage, type ApiErrorResponse } from '@repo/shared/common';
import { Request, Response } from 'express';
import { defaultMessageByStatus } from './api-message';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    if (request.signal?.aborted && exception === request.signal.reason) return;
    const http = exception instanceof HttpException ? exception : undefined;
    const status = http?.getStatus() ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const body = http?.getResponse();
    // Nest wraps DTO validation errors in an array. Only expose recognized API keys.
    const descriptor = readApiMessage(isRecord(body) && Array.isArray(body.message) ? body.message[0] : body);
    if (!http) this.logger.error(exception);
    if (response.headersSent) return response.end();

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.path,
      ...(descriptor ?? { message: defaultMessageByStatus[status] ?? 'api.commonInternalServerError' }),
    } satisfies ApiErrorResponse);
  }
}
