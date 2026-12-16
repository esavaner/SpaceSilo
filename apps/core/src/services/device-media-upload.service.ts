import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  DEVICE_MEDIA_UPLOAD_SESSION_HOURS,
  Prisma,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaPlacementStatus,
  type DeviceMediaUploadFinalizeRequest,
  type DeviceMediaUploadFinalizeResponse,
  type DeviceMediaUploadStartRequest,
  type DeviceMediaUploadStartResponse,
  type DeviceMediaUploadSessionResponse,
  type DeviceMediaUploadSession,
  type ApiMessageKey,
  type TokenPayload,
  uniqueIds,
} from '@repo/shared/server';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Err } from '@/common/api-message';
import { environment } from '@/common/env.validation';
import { getStemKey, getUploadDirectory, hashFile, isSupportedVideo } from '@/common/media-assets';
import { extractCapturedAt } from '@/common/captured-at';
import { resolveStorageGroupPath } from '@/common/group-path';
import { PrismaService } from '@/common/prisma.service';
import { GroupAccess, GroupAccessService } from './group-access.service';
import { SettingsService } from './settings.service';
import { DeviceMediaService, manifestKey, normalizeManifest } from './device-media.service';
import { AlbumService } from './album.service';
import { MediaService } from './media.service';
import { MediaDerivativesService } from './media-derivatives.service';
import { DeviceMediaDerivativesService } from './device-media-derivatives.service';
import { planReplacement, publishReplacement, recoverReplacementFiles } from './device-media-replacement';

const UPLOAD_STAGING_DIRECTORY = 'device-media-uploads';
const RESUMABLE_STATUSES = ['open', 'collision', 'expired'];
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const MAX_COMMIT_ATTEMPTS = 5;

type SessionWithComponents = Prisma.DeviceMediaUploadSessionGetPayload<{
  include: { components: true };
}>;

const orderedComponents = (session: SessionWithComponents) =>
  session.components.toSorted((left, right) => left.position - right.position);

type ExistingMatch = {
  mediaId: string;
  receiptId: string;
  creationKey: string | null;
  placement: DeviceMediaPlacementStatus;
};

type ExistingMatchResult = ExistingMatch | { blocked: true; errorKey: ApiMessageKey } | null;

@Injectable()
export class DeviceMediaUploadService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeviceMediaUploadService.name);
  private readonly sessionOperations = new Map<string, Promise<void>>();
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService,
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

  private async withSession<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    // The single core process owns staging; serialize changes without holding DB locks during disk I/O.
    const result = (this.sessionOperations.get(sessionId) ?? Promise.resolve()).then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    this.sessionOperations.set(sessionId, tail);
    try {
      return await result;
    } finally {
      if (this.sessionOperations.get(sessionId) === tail) this.sessionOperations.delete(sessionId);
    }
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
        `Unresolved device media replacement for session ${id}. Keep .spacesilo-replace-${id}-* files for retry.`,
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
      where: { status: { in: RESUMABLE_STATUSES }, expiresAt: { lte: now } },
      select: { id: true },
    });
    const root = path.resolve(environment.appDataPath, UPLOAD_STAGING_DIRECTORY);
    const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const ids = new Set([
      ...expired.map(({ id }) => id),
      ...entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    ]);
    for (const id of ids) {
      await this.withSession(id, async () => {
        const session = await this.prisma.deviceMediaUploadSession.findUnique({
          where: { id },
          select: { status: true, expiresAt: true, replacementStemKey: true },
        });
        if (session?.replacementStemKey) return;
        if (session && RESUMABLE_STATUSES.includes(session.status)) {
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

  private async committedResponse(session: SessionWithComponents) {
    const receipt =
      session.receiptId && session.mediaId
        ? await this.prisma.deviceMediaReceipt.findUnique({
            where: { id: session.receiptId, userId: session.userId, mediaId: session.mediaId, state: 'active' },
            select: { creationKey: true },
          })
        : null;
    return {
      outcome: 'committed' as const,
      mediaId: session.mediaId ?? undefined,
      receiptId: session.receiptId ?? undefined,
      creationKey: receipt?.creationKey ?? null,
      placement: (session.placement as DeviceMediaPlacementStatus) ?? undefined,
    };
  }

  private async terminalResponse(session: SessionWithComponents): Promise<DeviceMediaUploadStartResponse> {
    if (session.status === 'committed') {
      return this.committedResponse(session);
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
    personalGroupId: string,
    mediaGroupId: string,
    albumId?: string | null
  ): Promise<DeviceMediaPlacementStatus> {
    if (!albumId) return 'not-requested';
    if (mediaGroupId !== personalGroupId) return 'not-in-target-album';

    const album = await this.prisma.album.findFirst({
      where: { id: albumId, groupId: personalGroupId, deletedAt: null },
      select: { id: true },
    });
    if (!album) return 'not-in-target-album';

    await this.prisma.album.update({
      where: { id: album.id },
      data: { media: { connect: { id: mediaId } } },
    });
    await this.album.refreshAlbumCapturedAtCascade(album.id);
    return 'placed';
  }

  private async commitExistingMatch(
    dto: DeviceMediaAssetCheckRequest & {
      installationId: string;
      albumId?: string | null;
      allowDeletionOverride?: boolean;
    },
    user: TokenPayload,
    personalGroupId: string
  ): Promise<ExistingMatchResult> {
    const check = await this.deviceMedia.check(
      {
        installationId: dto.installationId,
        assets: [{ sourceId: dto.sourceId, assetId: dto.assetId, components: dto.components }],
      },
      user
    );
    if (check.personalGroupId !== personalGroupId) throw Err.Forbidden('api.groupsAccessDenied');
    const result = check.results[0];
    if (result?.status === 'unknown') {
      return { blocked: true, errorKey: 'api.deviceMediaBackupUnverifiable' };
    }
    if (
      (result?.status === 'in-server-trash' || result?.status === 'deleted-on-server') &&
      !dto.allowDeletionOverride
    ) {
      return { blocked: true, errorKey: 'api.deviceMediaBackupAgainRequired' };
    }
    if (result?.status !== 'on-server' || !result.mediaId) return null;

    const candidate = await this.prisma.media.findUnique({
      where: { id: result.mediaId },
      select: { id: true, groupId: true },
    });
    if (!candidate) return { blocked: true, errorKey: 'api.deviceMediaBackupUnverifiable' };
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
    const placement = await this.placeMedia(candidate.id, personalGroupId, candidate.groupId, dto.albumId);
    return { mediaId: candidate.id, receiptId: receipt.id, creationKey: receipt.creationKey, placement };
  }

  async start(dto: DeviceMediaUploadStartRequest, user: TokenPayload): Promise<DeviceMediaUploadStartResponse> {
    if (
      dto.components.filter((component) => component.role === 'main').length !== 1 ||
      new Set(dto.components.map((component) => component.filename.toLowerCase())).size !== dto.components.length
    ) {
      throw Err.BadRequest('api.deviceMediaInvalidManifest');
    }
    const totalSize = dto.components.reduce((sum, component) => sum + component.size, 0);
    if (!Number.isSafeInteger(totalSize) || totalSize > this.settings.getMaxUploadSize()) {
      throw Err.BadRequest('api.deviceMediaUploadLimit');
    }
    const personalGroupId = await this.groupAccess.resolveGroupId(user, undefined, GroupAccess.edit);

    const manifest = normalizeManifest(dto.components);
    const key = manifestKey(manifest);
    const session = await this.prisma.deviceMediaUploadSession.findFirst({
      where: {
        userId: user.sub,
        OR: [
          { clientUploadId: dto.clientUploadId },
          {
            installationId: dto.installationId,
            sourceId: dto.sourceId,
            assetId: dto.assetId,
            manifestKey: key,
            status: { in: RESUMABLE_STATUSES },
          },
        ],
      },
      include: { components: true },
    });
    if (session) {
      if (session.expiresAt > new Date() || !RESUMABLE_STATUSES.includes(session.status)) {
        this.assertSameSession(session, dto, key);
        return this.terminalResponse(session);
      }
      const { id } = session;
      const resumed = await this.withSession(id, async () => {
        const current = await this.prisma.deviceMediaUploadSession.findUnique({
          where: { id },
          include: { components: true },
        });
        if (!current) return null;
        this.assertSameSession(current, dto, key);
        if (current.expiresAt > new Date() || !RESUMABLE_STATUSES.includes(current.status)) return current;
        if (current.replacementStemKey) throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
        await this.removeStaging(id);
        return this.prisma.deviceMediaUploadSession.update({
          where: { id },
          data: {
            expiresAt: this.sessionExpiry(),
            status: 'open',
            collisionMediaId: null,
            collisionVersion: null,
            collisionAction: null,
            allowDeletionOverride: dto.allowDeletionOverride ?? false,
            components: {
              updateMany: {
                where: {},
                data: { bytesReceived: 0n, stagingPath: null },
              },
            },
          },
          include: { components: true },
        });
      });
      if (resumed) return this.terminalResponse(resumed);
    }

    if (dto.albumId) {
      const album = await this.prisma.album.findFirst({
        where: { id: dto.albumId, groupId: personalGroupId, deletedAt: null },
        select: { id: true },
      });
      if (!album) throw Err.NotFound('api.albumsErrorNotFound');
    }

    const existing = await this.commitExistingMatch(dto, user, personalGroupId);
    if (existing && 'blocked' in existing) {
      return { outcome: 'blocked', errorKey: existing.errorKey };
    }
    if (existing) {
      return { outcome: 'committed', ...existing };
    }

    const created = await this.prisma.deviceMediaUploadSession.create({
      data: {
        userId: user.sub,
        clientUploadId: dto.clientUploadId,
        installationId: dto.installationId,
        sourceId: dto.sourceId,
        assetId: dto.assetId,
        manifestKey: key,
        manifest,
        capturedAt: dto.capturedAt,
        albumId: dto.albumId,
        personalGroupId,
        allowDeletionOverride: dto.allowDeletionOverride ?? false,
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
    if (session.replacementStemKey && session.status !== 'committed') {
      throw Err.ServiceUnavailable('api.deviceMediaUploadBusy');
    }
    if (session.status === 'canceled') throw Err.Conflict('api.deviceMediaUploadCanceled');
    if (session.expiresAt <= new Date() && RESUMABLE_STATUSES.includes(session.status)) {
      await this.prisma.deviceMediaUploadSession.update({
        where: { id: session.id },
        data: { status: 'expired' },
      });
      throw Err.Conflict('api.deviceMediaUploadExpired');
    }
    return session;
  }

  async writeChunk(
    sessionId: string,
    componentId: string,
    offset: number,
    file: { buffer?: Buffer; originalname?: string } | undefined,
    user: TokenPayload
  ) {
    if (!file?.buffer || file.buffer.length === 0) {
      throw Err.BadRequest('api.deviceMediaFileRequired');
    }
    if (file.buffer.length > DEVICE_MEDIA_UPLOAD_CHUNK_MAX) {
      throw Err.BadRequest('api.deviceMediaUploadChunkLimit');
    }
    const chunk = file.buffer;
    return this.withSession(sessionId, async () => {
      const session = await this.getOpenSession(sessionId, user);
      if (session.status !== 'open') throw Err.Conflict('api.deviceMediaUploadNotOpen');
      const component = session.components.find((candidate) => candidate.id === componentId);
      if (!component) throw Err.NotFound('api.deviceMediaUploadComponentNotFound');
      const end = offset + chunk.length;
      if (end > Number(component.size)) throw Err.BadRequest('api.deviceMediaUploadChunkRange');
      const received = Number(component.bytesReceived);
      if (offset < received) {
        if (end <= received) {
          return { componentId, bytesReceived: received, chunkSize: chunk.length };
        }
        throw Err.Conflict('api.deviceMediaUploadChunkRange');
      }
      if (offset > received) throw Err.Conflict('api.deviceMediaUploadChunkRange');

      const relativePath = path.posix.join(
        UPLOAD_STAGING_DIRECTORY,
        session.id,
        `${component.position}-${component.id}`
      );
      const stagingPath = path.resolve(environment.appDataPath, ...relativePath.split('/'));
      const stagingRoot = this.sessionRoot(session.id);
      if (!stagingPath.startsWith(`${stagingRoot}${path.sep}`)) {
        throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
      }
      await fs.promises.mkdir(stagingRoot, { recursive: true });
      const handle = await fs.promises.open(stagingPath, 'r+').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' || offset !== 0) throw error;
        return fs.promises.open(stagingPath, 'wx');
      });
      try {
        // A restart between write and acknowledgment must overwrite the unacknowledged bytes, not append.
        for (let written = 0; written < chunk.length;) {
          const { bytesWritten } = await handle.write(chunk, written, chunk.length - written, offset + written);
          if (!bytesWritten) throw new Error('Device media staging write made no progress');
          written += bytesWritten;
        }
      } finally {
        await handle.close();
      }
      await this.prisma.deviceMediaUploadComponent.update({
        where: { id: component.id },
        data: { bytesReceived: BigInt(end), stagingPath: relativePath },
      });
      return { componentId, bytesReceived: end, chunkSize: chunk.length };
    });
  }

  private async verifyComponents(session: SessionWithComponents) {
    for (const component of session.components) {
      const expectedSize = Number(component.size);
      if (Number(component.bytesReceived) !== expectedSize || !component.stagingPath) {
        throw Err.Conflict('api.deviceMediaUploadIncomplete');
      }
      const filePath = path.resolve(environment.appDataPath, ...component.stagingPath.split('/'));
      const relative = path.relative(path.resolve(environment.appDataPath), filePath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw Err.BadRequest('api.deviceMediaInvalidUploadIdentity');
      }
      const stat = await fs.promises.stat(filePath).catch(() => null);
      if (!stat?.isFile() || stat.size !== expectedSize || (await hashFile(filePath)) !== component.sha256) {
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
    const directory = getUploadDirectory(session.personalGroupId, capturedAt);
    const relativeDirectory = path.relative(resolveStorageGroupPath(session.personalGroupId), directory);
    const originalStem = path.parse(main.filename).name;
    const originalStemKey = getStemKey(relativeDirectory, main.filename);
    const existing = await this.prisma.media.findFirst({
      where: { groupId: session.personalGroupId, stemKey: originalStemKey, deletedAt: null },
      select: {
        id: true,
        stemKey: true,
        groupId: true,
        hash: true,
        thumbnailPath: true,
        updatedAt: true,
        files: { select: { path: true, hash: true } },
      },
    });

    const blockedStemKeys = await this.prisma.media.findMany({
      where: {
        groupId: session.personalGroupId,
        stemKey: { startsWith: getStemKey(relativeDirectory, `${originalStem}.`) },
      },
      select: { stemKey: true },
    });
    const unavailable = new Set(blockedStemKeys.map((item) => item.stemKey.toLowerCase()));
    const renamedStem = (start: number) => {
      for (let index = start; ; index += 1) {
        const name = `${originalStem} (${index})`;
        const stemKey = getStemKey(relativeDirectory, `${name}${path.extname(main.filename)}`);
        if (
          !unavailable.has(stemKey.toLowerCase()) &&
          session.components.every(
            (component) => !fs.existsSync(path.join(directory, this.renamedFilename(component.filename, name)))
          )
        ) {
          return name;
        }
      }
    };

    const needsRenamedBase =
      !existing &&
      (unavailable.has(originalStemKey.toLowerCase()) ||
        session.components.some((component) =>
          fs.existsSync(path.join(directory, this.renamedFilename(component.filename, originalStem)))
        ));
    return { directory, originalStem, existing, needsRenamedBase, renamedStem };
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
      data: {
        status: 'collision',
        collisionMediaId: mediaId,
        collisionVersion: version.toISOString(),
        collisionAction: null,
      },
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
    return this.withSession(sessionId, () => this.finalizeSession(sessionId, dto, user));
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
    sessionId: string,
    dto: DeviceMediaUploadFinalizeRequest,
    user: TokenPayload
  ): Promise<DeviceMediaUploadFinalizeResponse> {
    const session = await this.getOpenSession(sessionId, user);
    if (session.status === 'committed') {
      return this.committedResponse(session);
    }
    if (session.status === 'skipped') return { outcome: 'skipped' };
    const resolvingCollision = session.status === 'collision' && (dto.conflict === 'rename' || dto.conflict === 'skip');
    if (!resolvingCollision) {
      await this.verifyComponents(session);
      const existingMatch = await this.commitExistingMatch(session, user, session.personalGroupId);
      if (existingMatch && !('blocked' in existingMatch)) {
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
        return { outcome: 'committed', ...existingMatch };
      }
      if (
        existingMatch &&
        'blocked' in existingMatch &&
        (existingMatch.errorKey === 'api.deviceMediaBackupUnverifiable' || !session.allowDeletionOverride)
      ) {
        throw Err.Conflict(existingMatch.errorKey);
      }
    }

    if (dto.conflict === 'skip') {
      await this.prisma.deviceMediaUploadSession.update({
        where: { id: session.id },
        data: { status: 'skipped', completedAt: new Date(), collisionAction: 'skip' },
      });
      await this.removeStaging(session.id);
      return { outcome: 'skipped' };
    }

    const main = session.components.find((component) => component.role === 'main') ?? session.components[0];
    if (!main?.stagingPath) throw Err.Conflict('api.deviceMediaUploadIncomplete');
    const mainPath = path.resolve(environment.appDataPath, ...main.stagingPath.split('/'));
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
        this.renamedFilename(main.filename, target.renamedStem(1)),
        target.existing.updatedAt
      );
    }

    const replacing = dto.conflict === 'replace' ? target.existing : null;
    const stem = replacing
      ? target.originalStem
      : target.existing || target.needsRenamedBase
        ? target.renamedStem(1)
        : target.originalStem;
    const finalFiles = orderedComponents(session).map((component) => {
      const filename = this.renamedFilename(component.filename, stem);
      return {
        component,
        filename,
        source: path.resolve(environment.appDataPath, ...component.stagingPath!.split('/')),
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

      const prepared = await this.media.prepareDeviceMediaManifest({
        groupId: session.personalGroupId,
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
        // as before and confirm this session still targets their active personal group.
        const owners = await tx.$queryRaw<{ id: string }[]>`
          SELECT u."id" FROM "User" u JOIN "Group" g ON g."ownerId" = u."id"
          WHERE u."id" = ${user.sub} AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL
            AND g."id" = ${session.personalGroupId} AND g."personal" AND g."deletedAt" IS NULL
          FOR UPDATE OF u`;
        if (!owners.length) throw Err.Forbidden('api.groupsAccessDenied');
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

        const activeAlbum = session.albumId
          ? await tx.album.findFirst({
              where: { id: session.albumId, groupId: session.personalGroupId, deletedAt: null },
              select: { id: true },
            })
          : null;
        const connectedAlbums = uniqueIds([
          ...(replacement?.albums.map((album) => album.id) ?? []),
          ...(activeAlbum ? [activeAlbum.id] : []),
        ]);
        if (replacement) {
          const oldManifest = normalizeManifest(
            replacement.files.map((file) => ({ role: file.role, sha256: file.hash }))
          );
          if (oldManifest.length) {
            const oldKey = manifestKey(oldManifest);
            await tx.deviceMediaDeletionMarker.upsert({
              where: { userId_manifestKey: { userId: user.sub, manifestKey: oldKey } },
              create: { userId: user.sub, manifestKey: oldKey, manifest: oldManifest, purgedAt: new Date() },
              update: { manifest: oldManifest, purgedAt: new Date() },
            });
            await tx.deviceMediaReceipt.updateMany({
              where: { userId: user.sub, manifestKey: oldKey },
              data: { state: 'purged', lifecycleAt: new Date() },
            });
          }
          await tx.media.delete({ where: { id: replacement.id } });
        }
        const created = await tx.media.create({
          data: {
            url: '',
            ...prepared,
            ownerId: user.sub,
            groupId: session.personalGroupId,
            files: { create: prepared.files },
            albums: connectedAlbums.length ? { connect: connectedAlbums.map((id) => ({ id })) } : undefined,
          },
          select: { id: true },
        });

        await tx.deviceMediaDeletionMarker.deleteMany({
          where: { userId: user.sub, manifestKey: key },
        });
        const identity = {
          userId: user.sub,
          installationId: session.installationId,
          sourceId: session.sourceId,
          assetId: session.assetId,
          manifestKey: key,
        };
        const data = {
          manifest: session.manifest as Prisma.InputJsonValue,
          mediaId: created.id,
          creationKey: dto.creationKey ?? null,
          state: 'active' as const,
          lastVerifiedAt: new Date(),
        };
        const receipt = await tx.deviceMediaReceipt.upsert({
          where: { userId_installationId_sourceId_assetId_manifestKey: identity },
          create: { ...identity, ...data },
          update: { ...data, lifecycleAt: null },
        });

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
            collisionAction: dto.conflict,
          },
        });
        return {
          outcome: 'committed' as const,
          mediaId: created.id,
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
      if (!replacing && session.albumId) await this.album.refreshAlbumCapturedAtCascade(session.albumId);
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
