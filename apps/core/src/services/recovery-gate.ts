import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type OnModuleInit,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { recoveryPublished } from '@repo/shared/common';
import type { Request } from 'express';
import { finalize } from 'rxjs';
import { opendir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { Err } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { PrismaService } from '@/common/prisma.service';
import { GalleryService } from './gallery.service';
import { MediaJobsService } from './media-jobs.service';

const populated = () => Err.Conflict('api.backup.freshRequired');

async function emptyRoot(root: string, expected: string | null, optional: string[]) {
  if (!(await lstat(root)).isDirectory()) throw populated();
  let found = !expected;
  for await (const entry of await opendir(root)) {
    if (!entry.isDirectory() || (entry.name !== expected && !optional.includes(entry.name))) throw populated();
    if (entry.name === expected) found = true;
    const directory = await opendir(join(root, entry.name));
    try {
      if (await directory.read()) throw populated();
    } finally {
      await directory.close();
    }
  }
  if (!found) throw populated();
}

// Core runs one application per storage set. Reserve synchronously before
// checking the database and mounts. Include multipart parsing in the lease.
@Injectable()
export class RecoveryGate implements NestInterceptor, OnModuleInit {
  private writers = 0;
  private locked = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly gallery: GalleryService,
    private readonly jobs: MediaJobsService
  ) {}

  async onModuleInit() {
    const job = await this.prisma.recoveryJob.findFirst({ select: { phase: true } });
    this.locked = !!job && job.phase !== 'approval' && !recoveryPublished(job.phase);
  }

  intercept(context: ExecutionContext, next: CallHandler) {
    const controller = Reflect.getMetadata(PATH_METADATA, context.getClass());
    const method = context.switchToHttp().getRequest<Request>().method;
    if (controller === 'auth' || controller === 'recovery') return next.handle();
    if (method === 'GET' || method === 'HEAD') {
      // Allow the setup owner to reconnect and open recovery. Even the owner
      // must not browse partially restored shelves, accounts or originals.
      const path = Reflect.getMetadata(PATH_METADATA, context.getHandler());
      if (
        !this.locked ||
        ['health', 'server', 'backups', 'settings'].includes(controller) ||
        (controller === 'users' && path === 'me')
      )
        return next.handle();
    }
    if (this.locked) throw Err.Conflict('api.backup.recovering');
    this.writers++;
    return next.handle().pipe(finalize(() => this.writers--));
  }

  release() {
    this.locked = false;
  }

  async checkFresh(ownerId: string) {
    if (
      this.writers ||
      this.gallery.getScanStatus().status === 'running' ||
      this.jobs.getState().job?.status === 'running'
    )
      throw Err.Conflict('api.backupsAlreadyRunning');
    const db = this.prisma;
    const [shelves, ...counts] = await db.$transaction([
      db.shelf.findMany({ take: 2 }),
      db.user.count({ where: { id: { not: ownerId } } }),
      db.shelfMember.count(),
      db.shelfInvite.count(),
      db.shareLink.count(),
      db.trashedFile.count(),
      db.media.count(),
      db.album.count(),
      db.note.count(),
      db.backup.count(),
      db.backupDrive.count(),
      db.mediaDerivative.count(),
      db.galleryPurge.count(),
      db.deviceMediaReceipt.count(),
      db.deviceMediaUploadSession.count(),
      db.deviceMediaDeletionMarker.count(),
      db.deviceMediaCleanupProtection.count(),
      db.notification.count(),
    ]);
    const shelf = shelves[0];
    if (counts.some(Boolean) || shelves.length !== 1 || !shelf.personal || shelf.deletedAt || shelf.ownerId !== ownerId)
      throw populated();
    await Promise.all([
      emptyRoot(environment.filesPath, shelf.id, ['_uploads']),
      emptyRoot(environment.storagePath, shelf.id, ['_uploads']),
      emptyRoot(environment.appDataPath, null, ['gallery-uploads', 'device-media-uploads', 'backup-exports']),
    ]).catch(() => {
      throw populated();
    });
  }

  async claim<T>(ownerId: string, write: () => Promise<T>) {
    if (this.locked) throw Err.Conflict('api.backup.recovering');
    this.locked = true;
    try {
      await this.checkFresh(ownerId);
      return await write();
    } catch (error) {
      this.release();
      throw error;
    }
  }
}
