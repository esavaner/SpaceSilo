import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { API_PREFIX, API_PREFIX_PATH, PREVIEW_TRUNCATED_HEADER } from '@repo/shared/common';
import type { Express, NextFunction, Request, Response } from 'express';
import { environment } from './env.validation';
import { HttpExceptionFilter } from './http-exception.filter';
import { serveWebApp } from './web-app.middleware';
import { SetupService } from '@/services/setup.service';

export function configureApp(app: INestApplication) {
  const { corsOrigins, trustedProxyIp, webDistPath } = environment;
  if (trustedProxyIp) {
    const express: Express = app.getHttpAdapter().getInstance();
    express.set('trust proxy', trustedProxyIp);
  }
  app.setGlobalPrefix(API_PREFIX);
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.removeHeader('X-Powered-By');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    // Static assets and cacheable media override this default explicitly.
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    })
  );
  // Expo Web and core listen on separate ports. Only explicitly configured
  // development origins may send the path-scoped guest cookie across origins.
  if (!webDistPath) {
    app.use(API_PREFIX_PATH + '/guest', (req: Request, res: Response, next: NextFunction) => {
      if (req.headers.origin && corsOrigins.includes(req.headers.origin)) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Expose-Headers', PREVIEW_TRUNCATED_HEADER);
      }
      next();
    });
  }
  if (corsOrigins.length) app.enableCors({ origin: [...corsOrigins] });
  if (webDistPath) {
    serveWebApp(app, webDistPath, app.get(SetupService));
  }
}
