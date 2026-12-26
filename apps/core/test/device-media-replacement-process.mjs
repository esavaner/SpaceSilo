import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { promises as fs } from 'node:fs';
import { AppModule } from '../build/app.module.js';
import { PrismaService } from '../build/common/prisma.service.js';
import { DeviceMediaUploadService } from '../build/services/device-media-upload.service.js';

// Exit inside the filesystem operation, without unwinding the upload or closing Nest.
const [phase, sessionId, collisionVersion, sub] = process.argv.slice(2);
const app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
if (phase !== 'restart') {
  const marker = `.stowfinch-replace-${sessionId}-`;
  const interrupt = (method, matches) => {
    const operation = fs[method];
    fs[method] = async (...args) => {
      const result = await operation(...args);
      if (matches(...args)) process.exit(86);
      return result;
    };
  };
  if (phase === 'copy') interrupt('copyFile', (_, to) => to.includes(marker));
  if (phase === 'move') interrupt('unlink', (path) => path.includes('restart-move.'));
  if (phase === 'publish') interrupt('link', (from) => from.includes(marker + 'new-'));
  if (phase === 'commit') interrupt('rm', (path) => path.includes(marker + 'old-'));
  await app.get(DeviceMediaUploadService).finalize(sessionId, { conflict: 'replace', collisionVersion }, { sub });
  throw new Error(`Did not interrupt replacement at ${phase}`);
}
const prisma = app.get(PrismaService);
await app.close();
await prisma.$disconnect();
