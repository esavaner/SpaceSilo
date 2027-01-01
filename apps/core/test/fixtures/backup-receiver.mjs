// Run the second core in its own process. Each instance has one environment and Prisma client.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '#build/app.module';
import { configureApp } from '#build/common/configure-app';
import { BackupRunner } from '#build/services/backup-runner.service';
import fs from 'node:fs/promises';
import { basename } from 'node:path';

const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
configureApp(app);
await app.listen(Number(process.argv[2] ?? 0), '127.0.0.1');
process.send(await app.getUrl());
const remove = fs.rm;
process.on('message', async (command) => {
  if (command === 'blockPruning') {
    fs.rm = async (file, options) => {
      if (basename(file) === '.removing' && (await fs.stat(file).catch(() => null))) throw new Error('Storage busy');
      return remove(file, options);
    };
  } else if (command === 'retry') {
    fs.rm = remove;
    await app.get(BackupRunner).poll();
  }
  process.send('ready');
});
process.once('disconnect', async () => {
  await app.close();
  process.exit(0);
});
