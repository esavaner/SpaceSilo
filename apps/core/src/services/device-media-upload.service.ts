import {
  Injectable,
  Logger,
  PayloadTooLargeException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  DEVICE_MEDIA_DIRECT_UPLOAD_MAX,
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  DEVICE_MEDIA_UPLOAD_SESSION_HOURS,
  DEFAULT_MIME_TYPE,
  componentExtensions,
  isSupportedVideo,
  totalFileSize,
  type DeviceMediaPlacementStatus,
  type ApiMessageKey,
  uniqueIds,
} from '@repo/shared/common';
import {
  Prisma,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaUploadFinalizeRequest,
  type DeviceMediaUploadFinalizeResponse,
  type DeviceMediaUploadStartRequest,
  type DeviceMediaUploadStartResponse,
  type DeviceMediaUploadSessionResponse,
  type DeviceMediaUploadSession,
  type TokenPayload,
} from '@repo/shared/server';
import * as fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { locks } from 'node:worker_threads';
import { Err } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { ignoreMissing } from '@/common/utils';
import { getStemKey, getUploadDirectory, hashFile, mediaContentVersion } from '@/common/media-assets';
import { extractCapturedAt } from '@/common/captured-at';
import { resolveStorageShelfPath } from '@/common/shelf-path';
import { PrismaService } from '@/common/prisma.service';
import { ShelfAccessService } from './shelf-access.service';
import { SettingsService } from './settings.service';
import { deletionMarker, DeviceMediaService, manifestKey, normalizeManifest } from './device-media.service';
import { AlbumService } from './album.service';
import { MediaService } from './media.service';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';
import { planReplacement, publishReplacement, recoverReplacementFiles } from './device-media-replacement';

const UPLOAD_STAGING_DIRECTORY = 'device-media-uploads';
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const MAX_COMMIT_ATTEMPTS = 5;

type SessionWithComponents = Prisma.DeviceMediaUploadSessionGetPayload<{
  include: { components: true };
}>;

const orderedComponents = (session: SessionWithComponents) =>
  session.components.toSorted((left, right) => left.position - right.position);

type UploadAsset = DeviceMediaAssetCheckRequest & {
  installationId: string;
  albumId?: string | null;
  allowDeletionOverride?: boolean;
};

const isExpired = (session: DeviceMediaUploadSession) => !session.completedAt && session.expiresAt <= new Date();

const targetAlbum = (db: Prisma.TransactionClient, id: string, shelfId: string) =>
  db.album.findFirst({ where: { id, shelfId, deletedAt: null }, select: { id: true } });

const blockedUpload = (errorKey: ApiMessageKey) => ({ outcome: 'blocked', errorKey }) as const;

@Injectable()
export class DeviceMediaUploadService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeviceMediaUploadService.name);
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly shelfAccess: ShelfAccessService,
    private readonly settings: SettingsService,
    private readonly deviceMedia: DeviceMediaService,
    private readonly album: AlbumService,
    private readonly media: MediaService,
    private readonly assets: MediaDerivativesService,
    private readonly derivatives: DeviceMediaDerivativesService
  ) {}

  async onApplicationBootstrap() {
    const cleanup = () =>
      this.cleanupExpiredUploads().catch((error) => this.logger.error('Device media upload cleanup failed', error));
    await cleanup();
    this.cleanupTimer = setInterval(() => void cleanup(), CLEANUP_INTERVAL_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleanupTimer);
  }

  private withSession<T>(sessionId: string, operation: () => Promise<T>) {
    // Serialize staging changes without holding DB locks during disk I/O.
    return locks.request(`device-media-session:${sessionId}`, operation);
  }

  private async recoverReplacement(id: string) {
    try {
      // Wait out any in-flight commit if the connection dropped before its reply.
      // Release the row lock before touching the filesystem.
      const [, session] = await this.prisma.$transaction([
        this.prisma.$queryRaw`SELECT id FROM "DeviceMediaUploadSession" WHERE id = ${id} FOR UPDATE`,
        this.prisma.deviceMediaUploadSession.findUniqueOrThrow({
          where: { id },
          include: { components: true },
        }),
      ]);
      if (!session.replacementStemKey) return true;
      const hashes = orderedComponents(session).map((component) => component.sha256);
      await recoverReplacementFiles(session, session.status === 'committed', hashes);
      if (session.status === 'committed' && session.mediaId) {
        await this.album.refreshCapturedAtForMedia([session.mediaId]);
      }
      await this.prisma.deviceMediaUploadSession.update({
        where: { id },
        data: { replacementStemKey: null, replacementOriginals: [], replacementTargets: [] },
      });
      return true;
    } catch (error) {
      this.logger.error(
        `Unresolved device media replacement for session ${id}. Keep .stowfinch-replace-${id}-* files for retry.`,
        error
      );
      return false;
    }
  }

  async cleanupExpiredUploads(now = new Date()) {
    const pending = await this.prisma.deviceMediaUploadSession.findMany({
      where: { replacementStemKey: { not: null } },
      select: { id: true },
    });
    for (const { id } of pending) {
      await this.withSession(id, () => this.recoverReplacement(id));
    }
    const expired = await this.prisma.deviceMediaUploadSession.findMany({
      where: { completedAt: null, expiresAt: { lte: now } },
      select: { id: true },
    });
    const root = path.resolve(environment.appDataPath, UPLOAD_STAGING_DIRECTORY);
    const entries = (await fs.promises.readdir(root, { withFileTypes: true }).catch(ignoreMissing)) ?? [];
    const ids = new Set([
      ...expired.map(({ id }) => id),
      ...entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    ]);
    for (const id of ids) {
      await this.withSession(id, async () => {
        const session = await this.prisma.deviceMediaUploadSession.findUnique({
          where: { id },
          select: { completedAt: true, expiresAt: true, replacementStemKey: true },
        });
        if (session?.replacementStemKey) return;
        if (session && !session.completedAt) {
          if (session.expiresAt > now) return;
          await this.prisma.deviceMediaUploadSession.deleteMany({ where: { id } });
        }
        await this.removeStaging(id).catch((error) =>
          this.logger.error('Failed to remove a device media staging directory', error)
        );
      });
    }
  }

  private sessionExpiry() {
    return new Date(Date.now() + DEVICE_MEDIA_UPLOAD_SESSION_HOURS * 60 * 60 * 1000);
  }

  private sessionRoot(sessionId: string) {
    const root = path.resolve(environment.appDataPath, UPLOAD_STAGING_DIRECTORY);
    const resolved = path.resolve(root, sessionId);
    const relative = path.relative(root, resolved);
    if (!relative || relative === '..' || relative.includes(path.sep) || path.isAbsolute(relative)) {
      throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
    }
    return resolved;
  }

  private removeStaging(sessionId: string) {
    return fs.promises.rm(this.sessionRoot(sessionId), { recursive: true, force: true });
  }

  private stagingPath(component: SessionWithComponents['components'][number]) {
    const root = this.sessionRoot(component.sessionId);
    const file = path.resolve(root, `${component.position}-${component.id}`);
    if (path.dirname(file) !== root) throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
    return file;
  }

  private sessionResponse(session: SessionWithComponents): DeviceMediaUploadSessionResponse {
    return {
      id: session.id,
      status: session.status as DeviceMediaUploadSessionResponse['status'],
      expiresAt: session.expiresAt,
      components: orderedComponents(session).map((component) => ({
        id: component.id,
        position: component.position,
        role: component.role,
        filename: component.filename,
        size: Number(component.size),
        bytesReceived: Number(component.bytesReceived),
      })),
    };
  }

  private checkAsset({ installationId, sourceId, assetId, components }: UploadAsset, user: TokenPayload) {
    return this.deviceMedia.check({ installationId, assets: [{ sourceId, assetId, components }] }, user, true);
  }

  private async committedResponse(session: SessionWithComponents, user: TokenPayload) {
    // A client upload ID survives lost replies, Trash, index resets and access changes.
    // It identifies the original operation, but cannot prove a backup is still available.
    const checked = await this.checkAsset(session, user);
    const result = checked.results[0];
    if (result?.status === 'in-server-trash' || result?.status === 'deleted-on-server') {
      throw Err.Conflict('api.deviceMediaBackupAgainRequired');
    }
    if (
      checked.personalShelfId !== session.personalShelfId ||
      result?.status !== 'on-server' ||
      result.mediaId !== session.mediaId
    ) {
      throw Err.Conflict('api.deviceMediaBackupUnverifiable');
    }
    const receipt =
      session.receiptId && session.mediaId
        ? await this.prisma.deviceMediaReceipt.findUnique({
            where: { id: session.receiptId, userId: session.userId, mediaId: session.mediaId, state: 'active' },
            select: { creationKey: true },
          })
        : null;
    if (!receipt) throw Err.Conflict('api.deviceMediaBackupUnverifiable');
    return {
      outcome: 'committed' as const,
      mediaId: session.mediaId ?? undefined,
      shelfId: result.shelfId,
      contentVersion: result.contentVersion,
      receiptId: session.receiptId ?? undefined,
      creationKey: receipt.creationKey,
      placement: (session.placement as DeviceMediaPlacementStatus) ?? undefined,
    };
  }

  private async terminalResponse(
    session: SessionWithComponents,
    user: TokenPayload
  ): Promise<DeviceMediaUploadStartResponse> {
    if (session.status === 'committed') {
      return this.committedResponse(session, user);
    }
    const skipped = session.status === 'canceled' || session.status === 'skipped';
    return { outcome: skipped ? 'skipped' : 'upload', session: this.sessionResponse(session) };
  }

  private assertSameSession(session: SessionWithComponents, dto: DeviceMediaUploadStartRequest, key: string) {
    if (
      session.installationId !== dto.installationId ||
      session.sourceId !== dto.sourceId ||
      session.assetId !== dto.assetId ||
      session.manifestKey !== key ||
      session.allowDeletionOverride !== (dto.allowDeletionOverride ?? false) ||
      session.albumId !== (dto.albumId ?? null) ||
      session.capturedAt?.getTime() !== (dto.capturedAt ? new Date(dto.capturedAt).getTime() : undefined)
    ) {
      throw Err.Conflict('api.deviceMediaUploadIdentityChanged');
    }

    const components = orderedComponents(session);
    if (
      components.length !== dto.components.length ||
      components.some((component, index) => {
        const requested = dto.components[index];
        return (
          component.role !== requested.role ||
          component.sha256 !== requested.sha256.toLowerCase() ||
          component.filename !== requested.filename ||
          Number(component.size) !== requested.size
        );
      })
    ) {
      throw Err.Conflict('api.deviceMediaUploadIdentityChanged');
    }
  }

  private async placeMedia(
    mediaId: string,
    personalShelfId: string,
    mediaShelfId: string,
    albumId?: string | null
  ): Promise<DeviceMediaPlacementStatus> {
    if (!albumId) return 'not-requested';
    if (mediaShelfId !== personalShelfId) return 'not-in-target-album';

    const album = await targetAlbum(this.prisma, albumId, personalShelfId);
    if (!album) return 'not-in-target-album';

    await this.prisma.album.update({
      where: { id: album.id },
      data: { media: { connect: { id: mediaId } } },
    });
    await this.album.refreshAlbums([album.id]);
    return 'placed';
  }

  private async commitExistingMatch(dto: UploadAsset, user: TokenPayload, personalShelfId: string) {
    const check = await this.checkAsset(dto, user);
    if (check.personalShelfId !== personalShelfId) throw Err.Forbidden('api.shelvesAccessDenied');
    const result = check.results[0];
    if (result?.status === 'unknown') {
      return blockedUpload('api.deviceMediaBackupUnverifiable');
    }
    if (
      (result?.status === 'in-server-trash' || result?.status === 'deleted-on-server') &&
      !dto.allowDeletionOverride
    ) {
      return blockedUpload('api.deviceMediaBackupAgainRequired');
    }
    if (result?.status !== 'on-server' || !result.mediaId) return null;

    const candidate = await this.prisma.media.findUnique({
      where: { id: result.mediaId },
      select: { id: true, shelfId: true },
    });
    if (!candidate) return blockedUpload('api.deviceMediaBackupUnverifiable');
    const receipt = await this.deviceMedia.commitReceipt({
      userId: user.sub,
      installationId: dto.installationId,
      sourceId: dto.sourceId,
      assetId: dto.assetId,
      manifest: dto.components,
      mediaId: candidate.id,
      creationKey: result.creationKey,
      allowDeletionOverride: dto.allowDeletionOverride,
    });
    const placement = await this.placeMedia(candidate.id, personalShelfId, candidate.shelfId, dto.albumId);
    return {
      outcome: 'committed' as const,
      mediaId: candidate.id,
      shelfId: candidate.shelfId,
      contentVersion: result.contentVersion,
      receiptId: receipt.id,
      creationKey: receipt.creationKey,
      placement,
    };
  }

  async start(dto: DeviceMediaUploadStartRequest, user: TokenPayload): Promise<DeviceMediaUploadStartResponse> {
    if (
      dto.components.filter((component) => component.role === 'main').length !== 1 ||
      componentExtensions(dto.components).size !== dto.components.length
    ) {
      throw Err.BadRequest('api.deviceMediaInvalidManifest');
    }
    const totalSize = totalFileSize(dto.components);
    if (!Number.isSafeInteger(totalSize) || totalSize > this.settings.getMaxUploadSize()) {
      throw Err.BadRequest('api.deviceMediaUploadLimit');
    }
    const personalShelfId = await this.shelfAccess.resolveShelfId(user);

    const key = manifestKey(normalizeManifest(dto.components));
    const identity = {
      installationId: dto.installationId,
      sourceId: dto.sourceId,
      assetId: dto.assetId,
      manifestKey: key,
      allowDeletionOverride: dto.allowDeletionOverride ?? false,
    };
    const session = await this.prisma.deviceMediaUploadSession.findFirst({
      where: {
        userId: user.sub,
        OR: [{ clientUploadId: dto.clientUploadId }, { ...identity, completedAt: null }],
      },
      include: { components: true },
    });
    if (session) {
      if (session.personalShelfId !== personalShelfId) throw Err.Forbidden('api.shelvesAccessDenied');
      if (!isExpired(session)) {
        this.assertSameSession(session, dto, key);
        return this.terminalResponse(session, user);
      }
      const { id } = session;
      const resumed = await this.withSession(id, async () => {
        const current = await this.prisma.deviceMediaUploadSession.findUnique({
          where: { id },
          include: { components: true },
        });
        if (!current) return null;
        this.assertSameSession(current, dto, key);
        if (!isExpired(current)) return current;
        if (current.replacementStemKey) throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
        await this.removeStaging(id);
        return this.prisma.deviceMediaUploadSession.update({
          where: { id },
          data: {
            expiresAt: this.sessionExpiry(),
            status: 'open',
            components: {
              updateMany: {
                where: {},
                data: { bytesReceived: 0n },
              },
            },
          },
          include: { components: true },
        });
      });
      if (resumed) return this.terminalResponse(resumed, user);
    }

    if (dto.albumId && !(await targetAlbum(this.prisma, dto.albumId, personalShelfId))) {
      throw Err.NotFound('api.albumsErrorNotFound');
    }

    const existing = await this.commitExistingMatch(dto, user, personalShelfId);
    if (existing) return existing;

    const created = await this.prisma.deviceMediaUploadSession.create({
      data: {
        userId: user.sub,
        clientUploadId: dto.clientUploadId,
        ...identity,
        capturedAt: dto.capturedAt,
        albumId: dto.albumId,
        personalShelfId,
        expiresAt: this.sessionExpiry(),
        components: {
          create: dto.components.map((component, position) => ({
            position,
            role: component.role,
            filename: component.filename,
            sha256: component.sha256.toLowerCase(),
            size: BigInt(component.size),
            modifiedAt: component.modifiedAt,
          })),
        },
      },
      include: { components: true },
    });
    return { outcome: 'upload', session: this.sessionResponse(created) };
  }

  private async getOpenSession(sessionId: string, user: TokenPayload) {
    const session = await this.prisma.deviceMediaUploadSession.findFirst({
      where: { id: sessionId, userId: user.sub },
      include: { components: true },
    });
    if (!session) throw Err.NotFound('api.deviceMediaUploadNotFound');
    const destination = await this.prisma.shelf.findUnique({
      where: { id: session.personalShelfId, ownerId: user.sub, personal: true, deletedAt: null },
      select: { id: true },
    });
    if (!destination) throw Err.Forbidden('api.shelvesAccessDenied');
    if (session.replacementStemKey && session.status !== 'committed') {
      throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
    }
    if (session.status === 'canceled') throw Err.Conflict('api.deviceMediaUploadCanceled');
    if (isExpired(session)) throw Err.Conflict('api.deviceMediaUploadExpired');
    return session;
  }

  async writeChunk(
    sessionId: string,
    componentId: string,
    offset: number,
    file: { buffer?: Buffer; stream?: IncomingMessage } | undefined,
    user: TokenPayload
  ) {
    const { buffer, stream } = file ?? {};
    if (!buffer?.length && stream?.headers['content-type'] !== DEFAULT_MIME_TYPE) {
      throw Err.BadRequest('api.deviceMediaFileRequired');
    }
    if (buffer && buffer.length > DEVICE_MEDIA_UPLOAD_CHUNK_MAX) {
      throw Err.BadRequest('api.deviceMediaUploadChunkLimit');
    }
    return this.withSession(sessionId, async () => {
      const session = await this.getOpenSession(sessionId, user);
      if (session.status !== 'open') throw Err.Conflict('api.deviceMediaUploadNotOpen');
      const component = session.components.find((candidate) => candidate.id === componentId);
      if (!component) throw Err.NotFound('api.deviceMediaUploadComponentNotFound');
      const length = buffer?.length ?? Number(component.size);
      if (stream) {
        if (length > DEVICE_MEDIA_DIRECT_UPLOAD_MAX)
          throw new PayloadTooLargeException('api.deviceMediaUploadChunkLimit');
        const declared = stream.headers['content-length'];
        if (declared !== undefined && Number(declared) !== length)
          throw Err.BadRequest('api.deviceMediaUploadChunkRange');
      }
      const end = offset + length;
      if (end > Number(component.size)) throw Err.BadRequest('api.deviceMediaUploadChunkRange');
      const received = Number(component.bytesReceived);
      if (offset < received) {
        if (end <= received) {
          return { componentId, bytesReceived: received, chunkSize: length };
        }
        throw Err.Conflict('api.deviceMediaUploadChunkRange');
      }
      if (offset > received) throw Err.Conflict('api.deviceMediaUploadChunkRange');

      const stagingPath = this.stagingPath(component);
      const stagingRoot = path.dirname(stagingPath);
      await fs.promises.mkdir(stagingRoot, { recursive: true });
      if (!(await fs.promises.lstat(stagingRoot)).isDirectory())
        throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
      const existing = await fs.promises.lstat(stagingPath).catch(ignoreMissing);
      if (existing && (!existing.isFile() || existing.nlink !== 1))
        throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
      if (offset > (existing?.size ?? 0)) {
        await this.resetComponent(component);
        throw Err.Conflict('api.deviceMediaUploadIncomplete');
      }
      const handle = await fs.promises.open(stagingPath, existing ? 'r+' : 'wx', 0o600);
      const checkpoint = (bytesReceived: number) =>
        this.prisma.deviceMediaUploadComponent.update({
          where: { id: component.id },
          data: { bytesReceived: BigInt(bytesReceived) },
        });
      let position = offset;
      try {
        // Bound streamed bodies even without Content-Length. Overwrite any unacknowledged
        // tail left by an interrupted request, never append beyond the expected component.
        for await (const chunk of stream?.iterator({ destroyOnReturn: false }) ?? [buffer!]) {
          if (position + chunk.length > end) throw Err.BadRequest('api.deviceMediaUploadChunkRange');
          for (let written = 0; written < chunk.length;) {
            const { bytesWritten } = await handle.write(chunk, written, chunk.length - written, position);
            if (!bytesWritten) throw new Error('Device media staging write made no progress');
            written += bytesWritten;
            position += bytesWritten;
          }
        }
        if (position !== end) throw Err.BadRequest('api.deviceMediaUploadIncomplete');
      } catch (error) {
        // Resume a dropped native stream through the ordinary offset-based chunk path.
        if (stream?.aborted && position > 0 && position < end) await checkpoint(position);
        throw error;
      } finally {
        await handle.close();
      }
      await checkpoint(end);
      return { componentId, bytesReceived: end, chunkSize: length };
    });
  }

  // Retain the other components and require a fresh collision decision after repair.
  private async resetComponent(component: SessionWithComponents['components'][number]) {
    await this.prisma.deviceMediaUploadSession.update({
      where: { id: component.sessionId },
      data: {
        status: 'open',
        components: { update: { where: { id: component.id }, data: { bytesReceived: 0n } } },
      },
    });
  }

  private async verifyComponents(session: SessionWithComponents) {
    const root = await fs.promises.lstat(this.sessionRoot(session.id)).catch(ignoreMissing);
    if (root && !root.isDirectory()) throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
    for (const component of session.components) {
      const expectedSize = Number(component.size);
      if (Number(component.bytesReceived) !== expectedSize) {
        throw Err.Conflict('api.deviceMediaUploadIncomplete');
      }
      const filePath = this.stagingPath(component);
      const stat = await fs.promises.lstat(filePath).catch(ignoreMissing);
      if (!stat?.isFile() || stat.size !== expectedSize || (await hashFile(filePath)) !== component.sha256) {
        // A full offset with bad bytes would make every retry fail until expiry.
        await fs.promises.rm(filePath, { force: true });
        await this.resetComponent(component);
        throw Err.Conflict('api.deviceMediaUploadChecksum');
      }
    }
  }

  private renamedFilename(filename: string, stem: string) {
    return `${stem}${path.extname(filename)}`;
  }

  private async resolveTarget(
    session: SessionWithComponents,
    capturedAt: Date,
    main: SessionWithComponents['components'][number]
  ) {
    const directory = getUploadDirectory(session.personalShelfId, capturedAt);
    const relativeDirectory = path.relative(resolveStorageShelfPath(session.personalShelfId), directory);
    const originalStem = path.parse(main.filename).name;
    const originalStemKey = getStemKey(relativeDirectory, main.filename);
    const shelfId = session.personalShelfId;
    const occupied = await this.prisma.media.findUnique({
      where: { shelfId_stemKey: { shelfId, stemKey: originalStemKey } },
      select: {
        id: true,
        deletedAt: true,
        stemKey: true,
        shelfId: true,
        hash: true,
        thumbnailPath: true,
        updatedAt: true,
        files: { select: { path: true, hash: true } },
      },
    });

    // Trash reserves its stem but cannot be replaced. Probe numbered names only on collisions.
    const existing = occupied?.deletedAt ? null : occupied;
    const onDisk = (stem: string) =>
      session.components.some((component) =>
        fs.existsSync(path.join(directory, this.renamedFilename(component.filename, stem)))
      );
    const renamedStem = async () => {
      for (let index = 1; ; index += 1) {
        const name = `${originalStem} (${index})`;
        if (onDisk(name)) continue;
        const stemKey = getStemKey(relativeDirectory, this.renamedFilename(main.filename, name));
        const taken = await this.prisma.media.findUnique({
          where: { shelfId_stemKey: { shelfId, stemKey } },
          select: { id: true },
        });
        if (!taken) return name;
      }
    };

    return { directory, originalStem, existing, needsRename: !!occupied || onDisk(originalStem), renamedStem };
  }

  private async collision(
    session: SessionWithComponents,
    mediaId: string,
    name: string,
    suggestedName: string,
    version: Date
  ) {
    await this.prisma.deviceMediaUploadSession.update({
      where: { id: session.id },
      data: { status: 'collision' },
    });
    return {
      outcome: 'collision' as const,
      collision: {
        mediaId,
        name,
        suggestedName,
        version: version.toISOString(),
        canReplace: true,
      },
    };
  }

  finalize(
    sessionId: string,
    dto: DeviceMediaUploadFinalizeRequest,
    user: TokenPayload
  ): Promise<DeviceMediaUploadFinalizeResponse> {
    return this.withSession(sessionId, async () => {
      const session = await this.getOpenSession(sessionId, user);
      // Separate phones can stage the same original under different names. Only
      // one matching manifest may check and publish in this shelf at a time.
      const key = `device-media:${session.personalShelfId}:${session.manifestKey}`;
      return locks.request(key, () => this.finalizeSession(session, dto, user));
    });
  }

  private async commitUpload<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
    // Waiting for the user lock doesn't refresh a serializable snapshot. Only replay
    // the rolled-back database work, keeping the prepared originals in place.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(operation, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
        if (attempt === MAX_COMMIT_ATTEMPTS) throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
        const backoff = 10 * 2 ** (attempt - 1);
        await delay(backoff + Math.random() * backoff);
      }
    }
  }

  private async finalizeSession(
    session: SessionWithComponents,
    dto: DeviceMediaUploadFinalizeRequest,
    user: TokenPayload
  ): Promise<DeviceMediaUploadFinalizeResponse> {
    if (session.status === 'committed') {
      return this.committedResponse(session, user);
    }
    if (session.status === 'skipped') return { outcome: 'skipped' };
    if (session.status !== 'collision' || dto.conflict !== 'skip') {
      await this.verifyComponents(session);
      const existingMatch = await this.commitExistingMatch(session, user, session.personalShelfId);
      if (existingMatch?.outcome === 'blocked') throw Err.Conflict(existingMatch.errorKey);
      if (existingMatch) {
        await this.prisma.deviceMediaUploadSession.update({
          where: { id: session.id },
          data: {
            status: 'committed',
            completedAt: new Date(),
            mediaId: existingMatch.mediaId,
            receiptId: existingMatch.receiptId,
            placement: existingMatch.placement,
          },
        });
        await this.removeStaging(session.id);
        return existingMatch;
      }
    }

    if (dto.conflict === 'skip') {
      await this.prisma.deviceMediaUploadSession.update({
        where: { id: session.id },
        data: { status: 'skipped', completedAt: new Date() },
      });
      await this.removeStaging(session.id);
      return { outcome: 'skipped' };
    }

    const main = session.components.find((component) => component.role === 'main') ?? session.components[0];
    if (!main) throw Err.Conflict('api.deviceMediaUploadIncomplete');
    const mainPath = this.stagingPath(main);
    const capturedAt =
      session.capturedAt ?? (isSupportedVideo(main.filename) ? null : await extractCapturedAt(mainPath)) ?? new Date();
    const target = await this.resolveTarget(session, capturedAt, main);

    if (
      target.existing &&
      (!dto.conflict ||
        (dto.conflict === 'replace' &&
          (!dto.collisionVersion || target.existing.updatedAt.toISOString() !== dto.collisionVersion)))
    ) {
      return this.collision(
        session,
        target.existing.id,
        main.filename,
        this.renamedFilename(main.filename, await target.renamedStem()),
        target.existing.updatedAt
      );
    }

    const replacing = dto.conflict === 'replace' ? target.existing : null;
    const stem = !replacing && target.needsRename ? await target.renamedStem() : target.originalStem;
    const finalFiles = orderedComponents(session).map((component) => {
      const filename = this.renamedFilename(component.filename, stem);
      return {
        component,
        filename,
        source: this.stagingPath(component),
        filePath: path.join(target.directory, filename),
      };
    });
    fs.mkdirSync(target.directory, { recursive: true });
    let journal: DeviceMediaUploadSession | undefined;
    if (replacing) {
      // Reserve the entire stem across sessions before moving any component.
      const plan = planReplacement(
        session,
        replacing,
        finalFiles.map((file) => file.filePath)
      );
      try {
        journal = await this.prisma.deviceMediaUploadSession.update({ where: { id: session.id }, data: plan });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
        }
        throw error;
      }
    }
    const copiedPaths: string[] = [];
    let committed: DeviceMediaUploadFinalizeResponse | undefined;
    try {
      if (replacing && journal) {
        const current = await this.prisma.media.findUnique({
          where: { id: replacing.id, updatedAt: replacing.updatedAt, deletedAt: null },
          select: { id: true },
        });
        if (!current) throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
        await publishReplacement(
          journal,
          finalFiles.map((file) => file.source),
          replacing.files
        );
      } else {
        for (const file of finalFiles) {
          await fs.promises.copyFile(file.source, file.filePath, fs.constants.COPYFILE_EXCL);
          copiedPaths.push(file.filePath);
        }
      }

      const prepared = await this.media.prepareMediaManifest({
        shelfId: session.personalShelfId,
        capturedAt,
        files: finalFiles.map(({ component, filename, filePath }) => ({
          filePath,
          originalName: filename,
          hash: component.sha256,
          size: Number(component.size),
          modifiedAt: component.modifiedAt ?? undefined,
          role: component.role,
        })),
      });

      committed = await this.commitUpload(async (tx) => {
        // A collision choice can arrive long after the manifest check. Lock the owner
        // as before and confirm this session still targets their active personal shelf.
        const owners = await tx.$queryRaw<{ id: string }[]>`
          SELECT u."id" FROM "User" u JOIN "Shelf" s ON s."ownerId" = u."id"
          WHERE u."id" = ${user.sub} AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL
            AND s."id" = ${session.personalShelfId} AND s."personal" AND s."deletedAt" IS NULL
          FOR UPDATE OF u`;
        if (!owners.length) throw Err.Forbidden('api.shelvesAccessDenied');
        const key = session.manifestKey;
        await this.deviceMedia.assertBackupAllowed(tx, user.sub, key, session.allowDeletionOverride);

        const replacement = replacing
          ? await tx.media.findUnique({
              where: { id: replacing.id },
              select: {
                id: true,
                updatedAt: true,
                albums: { select: { id: true } },
                files: { select: { hash: true, role: true } },
              },
            })
          : null;
        if (
          replacing &&
          (!replacement || !dto.collisionVersion || replacement.updatedAt.toISOString() !== dto.collisionVersion)
        ) {
          throw Err.Conflict('api.deviceMediaUploadCollisionChanged');
        }

        const activeAlbum = session.albumId ? await targetAlbum(tx, session.albumId, session.personalShelfId) : null;
        const connectedAlbums = uniqueIds([
          ...(replacement?.albums.map((album) => album.id) ?? []),
          ...(activeAlbum ? [activeAlbum.id] : []),
        ]);
        if (replacement) {
          const marker = deletionMarker(user.sub, replacement.files);
          if (marker) {
            await this.deviceMedia.recordDeletions(tx, [marker]);
            await tx.deviceMediaReceipt.updateMany({
              where: marker,
              data: { state: 'purged' },
            });
          }
          await tx.media.delete({ where: { id: replacement.id } });
        }
        const created = await tx.media.create({
          data: {
            ...prepared,
            ownerId: user.sub,
            shelfId: session.personalShelfId,
            files: { create: prepared.files },
            albums: connectedAlbums.length ? { connect: connectedAlbums.map((id) => ({ id })) } : undefined,
          },
          select: { id: true },
        });

        const receipt = await this.deviceMedia.saveReceipt(
          tx,
          { ...session, manifest: normalizeManifest(session.components) },
          created.id,
          { newCopy: true, creationKey: dto.creationKey }
        );
        const placement: DeviceMediaPlacementStatus = session.albumId
          ? activeAlbum
            ? 'placed'
            : 'not-in-target-album'
          : 'not-requested';
        await tx.deviceMediaUploadSession.update({
          where: { id: session.id },
          data: {
            status: 'committed',
            completedAt: new Date(),
            mediaId: created.id,
            receiptId: receipt.id,
            placement,
          },
        });
        return {
          outcome: 'committed' as const,
          mediaId: created.id,
          shelfId: session.personalShelfId,
          contentVersion: mediaContentVersion(prepared.files),
          receiptId: receipt.id,
          creationKey: receipt.creationKey,
          placement,
        };
      });
      if (prepared.derivativeDueAt) this.derivatives.wake();

      if (replacing) {
        await this.assets.removeUnused(replacing);
        if (!(await this.recoverReplacement(session.id))) return committed;
      }
      await this.removeStaging(session.id);
      if (!replacing && session.albumId) await this.album.refreshAlbums([session.albumId]);
      return committed;
    } catch (error) {
      if (committed) {
        this.logger.error('Device media upload committed but post-commit cleanup failed', error);
        return committed;
      }
      if (replacing) {
        if (!(await this.recoverReplacement(session.id))) throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
        throw error;
      }
      // A failed exclusive copy can mean the destination belongs to someone else.
      await Promise.all(
        copiedPaths.map((filePath) =>
          fs.promises
            .rm(filePath, { force: true })
            .catch((cleanupError) => this.logger.error('Failed to remove a partial media upload', cleanupError))
        )
      );

      throw error;
    }
  }

  cancel(sessionId: string, user: TokenPayload) {
    return this.withSession(sessionId, async () => {
      const session = await this.getOpenSession(sessionId, user);
      if (session.status === 'committed' || session.status === 'skipped') return;
      await this.prisma.deviceMediaUploadSession.update({
        where: { id: session.id },
        data: { status: 'canceled', completedAt: new Date() },
      });
      await this.removeStaging(session.id);
    });
  }
}
