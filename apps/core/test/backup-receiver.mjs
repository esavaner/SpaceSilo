// Run the second core in its own process. Each instance has one environment and Prisma client.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../build/app.module.js';
import { configureApp } from '../build/common/configure-app.js';

const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
configureApp(app);
await app.listen(0, '127.0.0.1');
process.send(await app.getUrl());
process.once('disconnect', async () => {
  await app.close();
  process.exit(0);
});
