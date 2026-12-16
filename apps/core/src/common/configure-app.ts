import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { API_PREFIX } from '@repo/shared/common';
import { environment } from './env.validation';
import { HttpExceptionFilter } from './http-exception.filter';
import { serveWebApp } from './web-app.middleware';
import { SetupService } from '@/services/setup.service';

export function configureApp(app: INestApplication) {
  app.setGlobalPrefix(API_PREFIX);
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
  const { corsOrigins, webDistPath } = environment;
  app.enableCors({
    origin: corsOrigins.length === 0 ? false : corsOrigins.includes('*') ? '*' : [...corsOrigins],
  });
  if (webDistPath) {
    serveWebApp(app, webDistPath, app.get(SetupService));
  }
}
