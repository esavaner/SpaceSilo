import { CORE_PORT } from '@repo/shared/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { AppLogger } from './common/app-logger';
import { configureApp } from './common/configure-app';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: new AppLogger() });
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(CORE_PORT);
}
bootstrap();
