import { CORE_PORT } from '@repo/shared/common';
import { NestFactory } from '@nestjs/core';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { AppModule } from './app.module';
import { AppLogger } from './common/app-logger';
import { configureApp } from './common/configure-app';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: new AppLogger() });
  configureApp(app);
  app.enableShutdownHooks();

  const dev = process.env.NODE_ENV !== 'production';
  const httpPort = dev && process.env.DEV_HTTP_PORT;
  const httpsPort = dev && process.env.DEV_HTTPS_PORT;
  if (httpsPort) {
    // Both local instances use the same self-signed localhost certificate.
    const dir = process.env.DEV_HTTPS_DIR;
    if (!dir) throw new Error('DEV_HTTPS_PORT requires DEV_HTTPS_DIR');
    const cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
    const key = readFileSync(join(dir, 'key.pem'));
    setDefaultCACertificates([...getCACertificates(), cert]);
    await app.init();
    const https = createServer({ cert, key }, app.getHttpAdapter().getInstance());
    app.getHttpServer().once('close', () => https.close());
    https.listen(Number(httpsPort), '127.0.0.1');
    await once(https, 'listening');
  }
  if (httpPort) await app.listen(Number(httpPort), '127.0.0.1');
  else await app.listen(CORE_PORT);
}
bootstrap();
