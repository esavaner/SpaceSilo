// Run the second core in its own process. Each instance has one environment and Prisma client.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '#build/app.module';
import { configureApp } from '#build/common/configure-app';
import { DriveMount } from '#build/common/drive-mount';
import { BackupRunner } from '#build/services/backup-runner.service';
import { GalleryService } from '#build/services/gallery.service';
import { PrismaService } from '#build/common/prisma.service';
import fs from 'node:fs/promises';
import { basename } from 'node:path';

const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
if (process.env.TEST_READ_ONLY_DRIVE) {
  app.get(DriveMount).open = async () => ({
    root: process.env.TEST_READ_ONLY_DRIVE,
    instance: 'fixture',
    mode: 'ro',
    check: async () => {},
    syncRoot: async () => {
      throw new Error('Read-only test drive');
    },
  });
}
configureApp(app);
await app.listen(Number(process.argv[2] ?? 0), '127.0.0.1');
process.send(await app.getUrl());
const remove = fs.rmdir;
const rename = fs.rename;
const statfs = fs.statfs;
const now = Date.now;
process.on('message', async (command) => {
  if (typeof command === 'object') {
    fs.statfs = async () => ({ bavail: BigInt(command.freeMiB), bsize: 1048576n });
  } else if (command === 'interruptPurge') {
    await app
      .get(PrismaService)
      .backup.updateMany({ where: { direction: 'incoming' }, data: { pendingWrite: 'purge' } });
  } else if (command === 'interruptCharge') {
    const backup = app.get(PrismaService).backup;
    const update = backup.update.bind(backup);
    backup.update = async (args) => {
      if (args.data.temporaryBytes?.increment >= 1024 * 1024) throw new Error('Interrupted after append');
      return update(args);
    };
  } else if (typeof command === 'number') {
    Date.now = command ? () => command : now;
  } else if (command === 'busy' || command === 'idle') {
    app.get(GalleryService).getScanStatus = () => ({ status: command === 'busy' ? 'running' : 'idle' });
  } else if (command === 'lowSpace') {
    fs.statfs = async () => ({ bavail: 0n, bsize: 4096n });
  } else if (command === 'freeSpace') {
    fs.statfs = statfs;
  } else if (command === 'blockPruning' || command === 'deferPruning') {
    fs.rename = async (from, to) => {
      if (command === 'deferPruning' && basename(to) === '.removing') throw new Error('Storage busy');
      return rename(from, to);
    };
    fs.rmdir = async (file, options) => {
      if (basename(file) === '.removing') throw new Error('Storage busy');
      return remove(file, options);
    };
  } else if (command === 'expireRecovery') {
    await app.get(PrismaService).recoveryGrant.updateMany({ data: { expiresAt: new Date(0) } });
  } else if (command === 'retry') {
    fs.rmdir = remove;
    fs.rename = rename;
    await app.get(BackupRunner).poll();
  }
  process.send('ready');
});
process.once('disconnect', async () => {
  await app.close();
  process.exit(0);
});
