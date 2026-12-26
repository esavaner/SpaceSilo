import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { TRASH_DAY_MS } from '@repo/shared/common';
import type { GalleryPurge, Media, MediaFile, Prisma, TokenPayload, TrashRetention } from '@repo/shared/server';
import { lstatSync, promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { locks } from 'node:worker_threads';
import { Err } from '@/common/api-message';
import { childPath, moveExclusive } from '@/common/file-scope';
import { hashFile, mediaFileVersion, resolveStoredMediaPath } from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { DeviceMediaService } from './device-media.service';
import { ShelfAccessService } from './shelf-access.service';
import { MediaDerivativesService } from './media-derivatives.service';

const PAGE = 100;
type Target = Pick<Media, 'id' | 'shelfId' | 'deletedAt'>;
type Request = { user: TokenPayload } | { retentionDays: number };

export async function trashRetention(db: Prisma.TransactionClient): Promise<TrashRetention> {
  const { trashRetentionDays } = await db.instanceSettings.findUniqueOrThrow({
    where: { id: 1 },
    select: { trashRetentionDays: true },
  });
  return { days: trashRetentionDays };
}

function inspect(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Err.Conflict('api.photo.purgeChanged');
  return stat && mediaFileVersion(stat);
}

// Hash changed filesystem identities outside the transaction. Never expire a replacement at a stale path.
async function verify(shelfId: string, file: MediaFile, automatic: boolean) {
  const path = resolveStoredMediaPath(shelfId, file.path);
  const version = inspect(path);
  // An admin can explicitly remove an already broken or missing original. Still pin its
  // current filesystem identity so a change during the request aborts the whole item.
  if (!automatic) return version;
  if (!version || (version !== file.fileVersion && (await hashFile(path)) !== file.hash)) {
    throw Err.Conflict('api.photo.purgeChanged');
  }
  return version;
}

function locations(job: GalleryPurge, index: number) {
  const original = resolveStoredMediaPath(job.shelfId, job.paths[index]);
  const staged = childPath(dirname(original), `.stowfinch-purge-${job.id}-${index}`);
  return { original, staged };
}

@Injectable()
export class GalleryPurgeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GalleryPurgeService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ShelfAccessService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly assets: MediaDerivativesService
  ) {}

  async onApplicationBootstrap() {
    await this.recover();
    void this.run(false);
    this.timer = setInterval(() => void this.run(), 60 * 60_000).unref();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  run(recover = true) {
    return (this.running ??= this.sweep(recover)
      .catch(() => this.logger.warn('Gallery Trash expiry failed. Will retry on the next pass.'))
      .finally(() => {
        this.running = undefined;
      }));
  }

  private async sweep(recover: boolean) {
    if (recover) await this.recover();
    const { days: retentionDays } = await trashRetention(this.prisma);
    if (!retentionDays || retentionDays < 1) return;
    const cutoff = new Date(Date.now() - retentionDays * TRASH_DAY_MS);
    let after: Target | undefined;
    while (!this.stopped) {
      // Advance past failed items too, even when an entire page shares a Trash timestamp.
      const page: Target[] = await this.prisma.media.findMany({
        where: {
          shelf: { deletedAt: null },
          deletedAt: { lte: cutoff },
          cleanupProtections: { none: {} },
          ...(after?.deletedAt && {
            OR: [{ deletedAt: { gt: after.deletedAt } }, { deletedAt: after.deletedAt, id: { gt: after.id } }],
          }),
        },
        select: { id: true, shelfId: true, deletedAt: true },
        orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
        take: PAGE,
      });
      for (const target of page) {
        if (this.stopped) return;
        try {
          await this.purge(target, { retentionDays });
        } catch {
          this.logger.warn(`Could not expire Gallery item ${target.id}. Will retry on the next pass.`);
        }
      }
      if (page.length < PAGE || (await trashRetention(this.prisma)).days !== retentionDays) break;
      after = page.at(-1);
    }
  }

  private withStorage<T>(shelfId: string, operation: () => Promise<T>) {
    return locks.request('gallery-scan', { mode: 'shared' }, () =>
      locks.request(`gallery-upload:${shelfId}`, operation)
    );
  }

  private async recover() {
    const jobs = await this.prisma.galleryPurge.findMany({ select: { id: true, shelfId: true } });
    for (const job of jobs) {
      try {
        await this.withStorage(job.shelfId, () => this.finish(job.id));
      } catch {
        this.logger.warn(`Could not recover Gallery purge ${job.id}. Will retry on the next pass.`);
      }
    }
  }

  // Consult the durable outcome even if the connection failed while acknowledging COMMIT.
  private async finish(id: string) {
    const [, job] = await this.prisma.$transaction([
      this.prisma.$queryRaw`SELECT id FROM "GalleryPurge" WHERE id = ${id} FOR UPDATE`,
      this.prisma.galleryPurge.findUnique({ where: { id } }),
    ]);
    if (!job) return;
    for (const index of job.paths.keys()) {
      const { original, staged } = locations(job, index);
      if (!inspect(staged)) continue;
      if (job.committed) await fs.unlink(staged);
      else if (!moveExclusive(staged, original)) throw Err.Conflict('api.photo.purgeChanged');
    }
    await this.prisma.galleryPurge.delete({ where: { id } });
  }

  async purge({ id, shelfId, deletedAt }: Target, request: Request) {
    if (!deletedAt) return false;
    const automatic = 'retentionDays' in request;
    const shelf = automatic ? { deletedAt: null } : this.access.accessibleShelfFilter(request.user, 'admin');
    const where = { id, shelfId, deletedAt, shelf };
    const candidate = await this.prisma.media.findFirst({
      where,
      select: { files: { orderBy: { id: 'asc' } } },
    });
    if (!candidate) return false;
    const versions = await Promise.all(candidate.files.map((file) => verify(shelfId, file, automatic)));
    return this.withStorage(shelfId, async () => {
      const job = await this.prisma.galleryPurge.create({
        data: { mediaId: id, shelfId, paths: candidate.files.map((file) => file.path) },
      });
      try {
        const removed = await this.prisma.$transaction(async (tx) => {
          await this.deviceMedia.lockReceiptOwners([id], tx);
          await tx.$queryRaw`SELECT id FROM "Media" WHERE id = ${id} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM "MediaFile" WHERE "mediaId" = ${id} ORDER BY id FOR UPDATE`;
          const [lockedShelf] = await tx.$queryRaw<{ personal: boolean }[]>`
            SELECT personal FROM "Shelf" WHERE id = ${shelfId} FOR SHARE`;
          if (!lockedShelf) return;
          const item = await tx.media.findFirst({
            where,
            select: {
              id: true,
              ownerId: true,
              hash: true,
              thumbnailPath: true,
              files: { orderBy: { id: 'asc' } },
              _count: { select: { cleanupProtections: true } },
            },
          });
          if (!item || !isDeepStrictEqual(candidate.files, item.files)) return;
          if (automatic) {
            // Hold the server policy through commit so disabling or extending it cancels queued work.
            const policy = await tx.$queryRaw<{ id: number }[]>`
              SELECT id FROM "InstanceSettings"
              WHERE id = 1 AND "trashRetentionDays" = ${request.retentionDays} FOR SHARE`;
            if (
              !policy.length ||
              request.retentionDays <= 0 ||
              +deletedAt > Date.now() - request.retentionDays * TRASH_DAY_MS
            )
              return;
          }
          if (item._count.cleanupProtections) {
            if (automatic) return;
            throw Err.Conflict('api.photo.cleanupPending');
          }

          await tx.galleryPurge.update({ where: { id: job.id }, data: { committed: true } });
          await this.deviceMedia.markPurged({ ...item, shelf: lockedShelf }, tx);
          await tx.media.delete({ where });
          // Move every component out of view before committing. A rollback restores the original names.
          for (const [index, version] of versions.entries()) {
            const { original, staged } = locations(job, index);
            if (inspect(original) !== version || (version && !moveExclusive(original, staged))) {
              throw Err.Conflict('api.photo.purgeChanged');
            }
          }
          return { shelfId, hash: item.hash, thumbnailPath: item.thumbnailPath };
        });
        if (removed) await this.assets.removeUnused(removed);
        return !!removed;
      } finally {
        await this.finish(job.id);
      }
    });
  }
}
