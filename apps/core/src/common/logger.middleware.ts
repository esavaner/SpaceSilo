import { Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

export class LoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger();

  use(req: Request, res: Response, next: NextFunction) {
    const startedAt = process.hrtime.bigint();
    const { method } = req;
    res.on('finish', () => {
      // Route parameters can contain email addresses and search terms.
      const path = req.route?.path ?? '<unmatched>';
      const durationMs = Math.round(Number(process.hrtime.bigint() - startedAt) / 1_000_000);
      const { statusCode } = res;
      const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'log';
      this.logger[level](`${method} ${path} ${statusCode} ${durationMs}ms`);
    });

    next();
  }
}
