import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@repo/shared/server';
import type {
  CommitGalleryTransferRequest,
  CompleteTransferRequest,
  GallerySnapshotRequest,
  GalleryTransferReceipt,
  GalleryTransferSnapshot,
  ReadGalleryChunkRequest,
  StartGalleryTransferRequest,
  TokenPayload,
} from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { locks } from 'node:worker_threads';
import { Err } from '@/common/api-message';
import { purge } from '@/common/file-operations';
import { childPath } from '@/common/file-scope';
import {
  changed,
  describeMedia,
  galleryDigest,
  invalidCopy,
  publishMedia,
  verifyMedia,
} from '@/common/gallery-transfer';
import { resolveStoredMediaPath } from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { readTransferChunk, signTransfer, verifyTransfer } from '@/common/transfer-proof';
import { startStaging, withStaging, type TransferStaging } from '@/common/transfer-staging';
import { AlbumService } from './album.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';
import { DeviceMediaService } from './device-media.service';
import { GroupAccess, GroupAccessService } from './group-access.service';
import { MediaService } from './media.service';
import { SettingsService } from './settings.service';

const audience = 'spacesilo-gallery-transfer';
type Ticket = GallerySnapshotRequest & { sub: string; digest: string; revision: string; challenge: string };
const include = { files: { orderBy: { id: 'asc' } } } as const;

@Injectable()
export class GalleryTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly settings: SettingsService,
    private readonly media: MediaService,
    private readonly derivatives: DeviceMediaDerivativesService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly albums: AlbumService,
    private readonly jwt: JwtService
  ) {}

  async start(dto: StartGalleryTransferRequest, user: TokenPayload) {
    await this.access.assert(user, dto.groupId, GroupAccess.edit);
    return { ...startStaging({ ...dto, kind: 'gallery' }, user.sub), maxBytes: this.settings.getMaxUploadSize() };
  }

  private async activeMedia(groupId: string, mediaId: string) {
    const item = await this.prisma.media.findFirst({ where: { id: mediaId, groupId, deletedAt: null }, include });
    if (!item) throw changed();
    return item;
  }

  async snapshot(dto: GallerySnapshotRequest, user: TokenPayload): Promise<GalleryTransferSnapshot> {
    if (dto.destinationGroupId) {
      if (dto.groupId === dto.destinationGroupId) throw Err.Conflict('api.commonConflict');
      await this.access.assertTransfer(user, dto.groupId, dto.destinationGroupId);
    } else await this.access.assert(user, dto.groupId, GroupAccess.edit);
    const item = await this.activeMedia(dto.groupId, dto.mediaId);
    if (item.updatedAt.toISOString() !== dto.version) throw changed();
    const { manifest, digest, revision } = describeMedia(item);
    const challenge = randomUUID();
    const ticket =
      dto.action === 'move'
        ? this.jwt.sign({ ...dto, sub: user.sub, challenge, digest, revision } satisfies Ticket, {
            audience,
            expiresIn: '24h',
          })
        : undefined;
    return { ...manifest, digest, challenge, ticket };
  }

  async read(dto: ReadGalleryChunkRequest, user: TokenPayload) {
    await this.access.assert(user, dto.groupId, GroupAccess.edit);
    const file = await this.prisma.mediaFile.findFirst({
      where: {
        id: dto.fileId,
        mediaId: dto.mediaId,
        available: true,
        media: { groupId: dto.groupId, deletedAt: null },
      },
    });
    if (!file) throw changed();
    return readTransferChunk(resolveStoredMediaPath(dto.groupId, file.path), Number(file.size), dto.offset);
  }

  private async checkTarget(user: TokenPayload, groupId: string, dto: CommitGalleryTransferRequest) {
    if (dto.localGroupId) {
      if (dto.localGroupId === groupId) throw Err.Conflict('api.commonConflict');
      await this.access.assertTransfer(user, dto.localGroupId, groupId);
    } else await this.access.assert(user, groupId, GroupAccess.edit);
    const max = this.settings.getMaxUploadSize();
    if (dto.entries.some((entry) => entry.size > max)) throw Err.FileTooLarge(max);
  }

  private async publish(
    session: TransferStaging,
    operation: string,
    dto: CommitGalleryTransferRequest,
    user: TokenPayload,
    signal: AbortSignal
  ) {
    const { groupId } = session.target;
    let sources: string[];
    if (dto.localGroupId) {
      const local = describeMedia(await this.activeMedia(dto.localGroupId, dto.mediaId));
      if (local.digest !== dto.digest) throw changed();
      sources = local.locations;
    } else {
      const folder = childPath(session.folder.path, 'item');
      sources = dto.entries.map((entry) => childPath(folder, entry.path));
    }

    const occupied = async (stemKey: string) => {
      const owner = await this.prisma.media.findUnique({
        where: { groupId_stemKey: { groupId, stemKey } },
        select: { id: true },
      });
      return Boolean(owner);
    };
    await using rollback = new AsyncDisposableStack();
    const files = await publishMedia(groupId, dto, sources, signal, occupied, rollback);
    const prepared = await this.media.prepareMediaManifest({
      groupId,
      capturedAt: new Date(dto.capturedAt),
      captureDateEdited: dto.captureDateEdited,
      files,
    });
    await this.checkTarget(user, groupId, dto);
    signal.throwIfAborted();
    rollback.defer(session.record(operation)(files[0].originalName, files[0].filePath));
    await this.prisma.media.create({
      data: { id: dto.id, ownerId: user.sub, groupId, url: '', ...prepared, files: { create: prepared.files } },
    });
    rollback.move();
    this.derivatives.wake();
    return files[0].originalName;
  }

  commit(dto: CommitGalleryTransferRequest, user: TokenPayload, signal: AbortSignal): Promise<GalleryTransferReceipt> {
    return withStaging(dto.id, user.sub, async (session) => {
      if (session.target.kind !== 'gallery' || galleryDigest(dto) !== dto.digest) throw invalidCopy();
      const { groupId, privateKey } = session.target;
      await this.checkTarget(user, groupId, dto);

      const result = await locks.request(
        `gallery-upload:${groupId}`,
        { signal },
        async (): Promise<GalleryTransferReceipt> => {
          // The destination session ID is also the new media ID. Recheck the published
          // bytes on retry, even after losing the commit response or restarting core.
          const operation = JSON.stringify([dto.digest, dto.challenge]);
          const published = session.publication(operation);
          const existing = await this.prisma.media.findFirst({
            where: published
              ? { groupId, id: dto.id }
              : { groupId, files: { some: { hash: { in: dto.entries.map((entry) => entry.sha256) } } } },
            include,
          });
          if (published && !existing) throw invalidCopy();
          let filePath: string;
          if (existing) {
            const revision = await verifyMedia(existing, dto, signal);
            await this.checkTarget(user, groupId, dto);
            filePath = path.posix.basename(existing.path);
            if (!published) return { duplicate: true, filePath };
            const current = await this.activeMedia(groupId, dto.id);
            if (current.capturedAt.toISOString() !== dto.capturedAt || describeMedia(current).revision !== revision)
              throw invalidCopy();
          } else {
            filePath = await this.publish(session, operation, dto, user, signal);
          }
          return { duplicate: false, filePath, digest: dto.digest, signature: signTransfer(dto, privateKey) };
        }
      );
      // Keep the key for receipt retries. The normal staging sweeper retries failed cleanup.
      await purge(session.folder, 'item').catch(() => Logger.warn('Could not clean staged Gallery transfer'));
      return result;
    });
  }

  async complete(dto: CompleteTransferRequest, user: TokenPayload, signal: AbortSignal) {
    const ticket = verifyTransfer<Ticket>(this.jwt, audience, dto, user);
    const { mediaId: id, groupId, revision, destinationGroupId } = ticket;
    await this.access.assert(user, groupId, GroupAccess.edit);
    const item = await this.prisma.media.findFirst({ where: { groupId, id }, include });
    if (!item) throw changed();
    if (item.deletedAt) return { moved: true };
    const source = describeMedia(item);
    if (source.revision !== revision || (await verifyMedia(item, source.manifest, signal)) !== revision)
      throw changed();
    let copyRevision: string | undefined;
    if (destinationGroupId) {
      await this.access.assertTransfer(user, groupId, destinationGroupId);
      const copy = await this.activeMedia(destinationGroupId, ticket.id);
      if (copy.capturedAt.getTime() !== item.capturedAt.getTime()) throw invalidCopy();
      copyRevision = await verifyMedia(copy, source.manifest, signal);
    }

    // Hash outside the transaction. Recheck the exact rows and filesystem identities
    // under lock so a concurrent edit or a newly attached sidecar cannot be trashed.
    await this.prisma.$transaction(async (tx) => {
      await this.deviceMedia.lockReceiptOwners([id], tx);
      const ids = destinationGroupId ? [id, ticket.id] : [id];
      await tx.$queryRaw`SELECT id FROM "Media" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "MediaFile" WHERE "mediaId" IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      const rows = await tx.media.findMany({
        where: { id: { in: ids }, deletedAt: null, group: this.access.accessibleGroupFilter(user, GroupAccess.edit) },
        include,
      });
      const current = rows.find((row) => row.id === id && row.groupId === groupId);
      if (!current || describeMedia(current).revision !== revision) throw changed();
      if (destinationGroupId) {
        const copy = rows.find((row) => row.id === ticket.id && row.groupId === destinationGroupId);
        if (!copy || describeMedia(copy).revision !== copyRevision) throw invalidCopy();
      }
      signal.throwIfAborted();
      await tx.media.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.deviceMedia.markTrashed([id], tx);
      await this.albums.refreshCapturedAtForMedia([id], tx);
    });
    return { moved: true };
  }
}
