import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { Injectable } from '@nestjs/common';
import { deviceMediaObservationKey, type DeviceMediaResolvedStatus } from '@repo/shared/common';
import {
  Prisma,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaHashCheckRequest,
  type DeviceMediaHashCheckResponse,
  type DeviceMediaHashCheckResult,
  type DeviceMediaManifestComponent,
  type DeviceMediaReceipt,
  type TokenPayload,
} from '@repo/shared/server';
import { Err } from '@/common/api-message';
import { hashFile, mediaContentVersion, mediaFileVersion, resolveStoredMediaPath } from '@/common/media-assets';
import { PrismaService } from '@/common/prisma.service';
import { GroupAccess, GroupAccessService } from './group-access.service';

type Manifest = Array<{ role: string; sha256: string }>;

type CandidateMedia = Prisma.MediaGetPayload<{
  include: {
    files: true;
  };
}>;

type CandidateVerification = {
  media: CandidateMedia;
  verifiedComponents: number;
  complete: boolean;
  uncertain: boolean;
};

async function verifyStoredFile(groupId: string, file: CandidateMedia['files'][number], strict: boolean) {
  const filePath = resolveStoredMediaPath(groupId, file.path);
  const stat = await fs.promises.lstat(filePath, { bigint: true });
  if (!stat.isFile() || stat.size !== file.size) return false;
  const version = mediaFileVersion(stat);
  if (!strict && file.fileVersion === version) return true;
  if ((await hashFile(filePath)) !== file.hash) return false;
  return mediaFileVersion(await fs.promises.lstat(filePath, { bigint: true })) === version;
}

const match = (media: CandidateMedia) => ({
  mediaId: media.id,
  groupId: media.groupId,
  contentVersion: mediaContentVersion(media.files),
});

const clearMove = { movedToId: null, movedToGroupId: null, movedToVersion: null };

type CommitReceiptInput = {
  userId: string;
  installationId: string;
  sourceId: string;
  assetId: string;
  manifest: Manifest;
  mediaId: string;
  creationKey?: string;
  allowDeletionOverride?: boolean;
};

export const normalizeManifest = (manifest: DeviceMediaManifestComponent[]): Manifest => {
  const components = manifest.map((component) => ({
    role: component.role,
    sha256: component.sha256.toLowerCase(),
  }));
  const identity = new Set<string>();
  for (const component of components) {
    const key = `${component.role}\0${component.sha256}`;
    if (identity.has(key)) {
      throw Err.BadRequest('api.deviceMediaInvalidManifest');
    }
    identity.add(key);
  }

  return components.sort((left, right) =>
    left.role === right.role ? left.sha256.localeCompare(right.sha256) : left.role.localeCompare(right.role)
  );
};

export const manifestKey = (manifest: Manifest) =>
  createHash('sha256')
    .update(manifest.map((component) => `${component.role}\0${component.sha256}`).join('\n'))
    .digest('hex');

const asManifest = (value: unknown): Manifest | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const manifest = value
    .filter((component): component is DeviceMediaManifestComponent =>
      Boolean(
        component &&
        typeof component === 'object' &&
        'role' in component &&
        'sha256' in component &&
        typeof component.role === 'string' &&
        typeof component.sha256 === 'string'
      )
    )
    .map((component) => ({ role: component.role, sha256: component.sha256.toLowerCase() }));
  return manifest.length === value.length ? manifest : null;
};

const resultFor = (
  asset: Pick<DeviceMediaAssetCheckRequest, 'sourceId' | 'assetId'>,
  status: DeviceMediaResolvedStatus,
  requiredComponents: number,
  verifiedComponents = 0,
  ids: Pick<
    DeviceMediaHashCheckResult,
    'receiptId' | 'mediaId' | 'creationKey' | 'groupId' | 'contentVersion' | 'movedTo'
  > = {}
): DeviceMediaHashCheckResult => ({
  sourceId: asset.sourceId,
  assetId: asset.assetId,
  status,
  requiredComponents,
  verifiedComponents,
  ...ids,
});

@Injectable()
export class DeviceMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService
  ) {}

  private async verifyCandidate(
    media: CandidateMedia,
    manifest: Manifest,
    strict = false,
    fileChecks?: Map<string, Promise<boolean>>
  ): Promise<CandidateVerification> {
    const availableFiles = media.files.filter((file) => file.available);
    const matchedFiles = new Set<string>();
    let verifiedComponents = 0;
    let uncertain = availableFiles.length !== media.files.length;

    for (const component of manifest) {
      const file = availableFiles.find(
        (candidate) =>
          !matchedFiles.has(candidate.id) && candidate.role === component.role && candidate.hash === component.sha256
      );
      if (!file) {
        continue;
      }
      matchedFiles.add(file.id);

      try {
        let check = fileChecks?.get(file.id);
        if (!check) {
          check = verifyStoredFile(media.groupId, file, strict);
          fileChecks?.set(file.id, check);
        }
        if (!(await check)) {
          uncertain = true;
          continue;
        }
        verifiedComponents += 1;
      } catch {
        uncertain = true;
      }
    }

    return {
      media,
      verifiedComponents,
      complete: verifiedComponents === manifest.length && !uncertain,
      uncertain,
    };
  }

  private async updateReceiptBinding(
    receipt: Pick<DeviceMediaReceipt, 'id' | 'userId' | 'mediaId' | 'state'>,
    media: CandidateMedia
  ) {
    const trashed = receipt.state === 'trashed' || !!media.deletedAt;
    return this.prisma.$transaction(async (tx) => {
      await this.lockUser(receipt.userId, tx);
      const { count } = await tx.deviceMediaReceipt.updateMany({
        where: { id: receipt.id, userId: receipt.userId, mediaId: receipt.mediaId, state: receipt.state },
        data: {
          mediaId: media.id,
          creationKey: null,
          lastVerifiedAt: new Date(),
          state: trashed ? 'trashed' : 'active',
          lifecycleAt: trashed ? (media.deletedAt ?? new Date()) : null,
        },
      });
      if (count && receipt.state === 'trashed' && !media.deletedAt) {
        // Only reset reconciliation can restore Trash, and only in the receipt owner's personal group.
        await tx.media.update({
          where: {
            id: media.id,
            ownerId: receipt.userId,
            groupId: media.groupId,
            group: { ownerId: receipt.userId, personal: true, deletedAt: null },
          },
          data: { deletedAt: new Date() },
        });
      }
      return count > 0;
    });
  }

  async lockReceiptOwners(mediaIds: string[], tx: Prisma.TransactionClient) {
    const ids = [...new Set(mediaIds)];
    if (!ids.length) return;
    const [receiptRows, mediaRows] = await Promise.all([
      tx.deviceMediaReceipt.findMany({
        where: { mediaId: { in: ids } },
        select: { userId: true },
      }),
      tx.media.findMany({ where: { id: { in: ids } }, select: { ownerId: true } }),
    ]);
    const userIds = [...new Set([...receiptRows.map((row) => row.userId), ...mediaRows.map((row) => row.ownerId)])];
    if (!userIds.length) return;
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" IN (${Prisma.join(userIds)}) ORDER BY "id" FOR UPDATE`;
  }

  private async lockUser(userId: string, tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  }

  async recordMove(tx: Prisma.TransactionClient, userId: string, source: CandidateMedia, copy: CandidateMedia) {
    if (copy.ownerId !== userId) return;
    const personal = await tx.group.findFirst({
      where: { ownerId: userId, personal: true, deletedAt: null },
      select: { id: true },
    });
    if (!personal || personal.id === copy.groupId) return;
    // A second move must start at the exact destination of the first.
    const origin =
      source.groupId === personal.id
        ? { mediaId: source.id, state: 'trashed' as const }
        : { movedToId: source.id, movedToGroupId: source.groupId, movedToVersion: mediaContentVersion(source.files) };
    await tx.deviceMediaReceipt.updateMany({
      where: { userId, ...origin },
      data: { movedToId: copy.id, movedToGroupId: copy.groupId, movedToVersion: mediaContentVersion(copy.files) },
    });
  }

  private async verifyMove(
    receipt: DeviceMediaReceipt,
    destination: CandidateMedia | undefined,
    manifest: Manifest,
    checks: Map<string, Promise<boolean>>
  ) {
    if (
      !destination ||
      destination.deletedAt ||
      destination.groupId !== receipt.movedToGroupId ||
      mediaContentVersion(destination.files) !== receipt.movedToVersion
    )
      return;
    const files = destination.files.map(({ role, hash }) => ({ role, sha256: hash }));
    if (!manifest.every(({ role, sha256 }) => files.some((file) => file.role === role && file.sha256 === sha256)))
      return;
    // Verify the whole transferred bundle, including sidecars added after backup.
    if ((await this.verifyCandidate(destination, files, false, checks)).complete) return match(destination);
  }

  async check(
    dto: DeviceMediaHashCheckRequest,
    user: TokenPayload,
    strict = false
  ): Promise<DeviceMediaHashCheckResponse> {
    const personalGroupId = await this.groupAccess.resolveGroupId(user, undefined, GroupAccess.read);
    const seenObservations = new Set<string>();
    const assets = dto.assets.map((asset) => {
      const observation = deviceMediaObservationKey(asset);
      if (seenObservations.has(observation)) {
        throw Err.BadRequest('api.deviceMediaInvalidManifest');
      }
      seenObservations.add(observation);
      const manifest = normalizeManifest(asset.components);
      return { asset, manifest, key: manifestKey(manifest) };
    });
    const keys = [...new Set(assets.map((entry) => entry.key))];
    const keysByHash = new Map<string, Set<string>>();
    for (const { key, manifest } of assets) {
      for (const { sha256 } of manifest) {
        const matchingKeys = keysByHash.get(sha256) ?? new Set<string>();
        matchingKeys.add(key);
        keysByHash.set(sha256, matchingKeys);
      }
    }
    const [markers, receipts, candidates] = await this.prisma.$transaction([
      this.prisma.deviceMediaDeletionMarker.findMany({
        where: { userId: user.sub, manifestKey: { in: keys } },
        select: { manifestKey: true },
      }),
      this.prisma.deviceMediaReceipt.findMany({
        where: { userId: user.sub, manifestKey: { in: keys } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.media.findMany({
        where: {
          group: this.groupAccess.accessibleGroupFilter(user),
          files: { some: { hash: { in: [...keysByHash.keys()] } } },
        },
        include: { files: true },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    const markerKeys = new Set(markers.map((marker) => marker.manifestKey));
    const receiptsByKey = new Map<string, typeof receipts>();
    for (const receipt of receipts) {
      receiptsByKey.set(receipt.manifestKey, [...(receiptsByKey.get(receipt.manifestKey) ?? []), receipt]);
    }
    // Reproduce each single check's ordered candidates, including unavailable files.
    const candidatesByKey = new Map(keys.map((key) => [key, new Set<CandidateMedia>()]));
    const destinations = new Map<string, CandidateMedia>();
    const movedIds = new Set(receipts.map((row) => row.movedToId));
    for (const candidate of candidates) {
      if (movedIds.has(candidate.id)) destinations.set(candidate.id, candidate);
      for (const file of candidate.files) {
        for (const key of keysByHash.get(file.hash) ?? []) {
          candidatesByKey.get(key)!.add(candidate);
        }
      }
    }

    const verificationCache = new Map<string, CandidateVerification[]>();
    const fileChecks = new Map<string, Promise<boolean>>();
    const hashChecks = new Map<string, Promise<boolean>>();
    const verifiedBindings = new Map<string, string>();
    const results: DeviceMediaHashCheckResult[] = [];
    for (const { asset, manifest, key } of assets) {
      const matchingReceipts = receiptsByKey.get(key) ?? [];
      const receipt = matchingReceipts[0];
      // Strict upload/replay checks never consume a Gallery match.
      const movedTo =
        !strict && receipt?.movedToId && receipt.state !== 'active'
          ? await this.verifyMove(receipt, destinations.get(receipt.movedToId), manifest, fileChecks)
          : undefined;
      if (markerKeys.has(key) || receipt?.state === 'purged') {
        results.push(resultFor(asset, 'deleted-on-server', manifest.length, 0, { receiptId: receipt?.id, movedTo }));
        continue;
      }

      let verifications = verificationCache.get(key);
      if (!verifications) {
        const bound = new Set(matchingReceipts.map((row) => row.mediaId));
        const relevant = [...candidatesByKey.get(key)!].filter(
          (candidate) => candidate.groupId === personalGroupId || bound.has(candidate.id)
        );
        verifications = await Promise.all(
          relevant.map((candidate) => {
            const rehash = strict || (!!receipt && !bound.has(candidate.id));
            return this.verifyCandidate(candidate, manifest, rehash, rehash ? hashChecks : fileChecks);
          })
        );
        verificationCache.set(key, verifications);
      }
      const complete = verifications.filter((verification) => verification.complete);
      const receiptMedia = verifications.find((verification) =>
        matchingReceipts.some((candidateReceipt) => candidateReceipt.mediaId === verification.media.id)
      );
      const selected = receiptMedia?.complete
        ? receiptMedia
        : complete.length === 1 || !receipt
          ? complete[0]
          : undefined;
      if (receipt?.state === 'trashed') {
        results.push(
          resultFor(asset, 'in-server-trash', manifest.length, selected?.verifiedComponents ?? 0, {
            receiptId: receipt.id,
            movedTo,
            ...(selected && match(selected.media)),
          })
        );
        continue;
      }

      if (selected) {
        const status = selected.media.deletedAt ? 'in-server-trash' : 'on-server';
        // A manifest can match multiple installations and assets. Only the exact
        // observation that created this copy can claim it for its backup run.
        const origin = matchingReceipts.find(
          (row) =>
            row.installationId === dto.installationId &&
            row.sourceId === asset.sourceId &&
            row.assetId === asset.assetId &&
            row.mediaId === selected.media.id &&
            row.state === 'active'
        );
        if (receipt && (receipt.mediaId !== selected.media.id || selected.media.deletedAt)) {
          if (!(await this.updateReceiptBinding(receipt, selected.media))) {
            results.push(resultFor(asset, 'unknown', manifest.length));
            continue;
          }
        } else if (receipt) {
          verifiedBindings.set(receipt.id, selected.media.id);
        }
        results.push(
          resultFor(asset, status, manifest.length, selected.verifiedComponents, {
            creationKey: status === 'on-server' ? (origin?.creationKey ?? undefined) : undefined,
            ...(receipt ? { receiptId: receipt.id } : {}),
            ...match(selected.media),
          })
        );
        continue;
      }

      const partial = verifications
        .filter((verification) => !verification.complete)
        .reduce<CandidateVerification | undefined>((best, verification) => {
          if (
            verification.verifiedComponents > 0 &&
            (!best || verification.verifiedComponents > best.verifiedComponents)
          ) {
            return verification;
          }
          return best;
        }, undefined);
      if (partial) {
        results.push(
          resultFor(asset, 'partially-backed-up', manifest.length, partial.verifiedComponents, {
            ...(receipt ? { receiptId: receipt.id } : {}),
            ...match(partial.media),
          })
        );
        continue;
      }

      const uncertain = verifications.some((verification) => verification.uncertain);
      results.push(
        resultFor(
          asset,
          receipt || uncertain || matchingReceipts.length > 0 ? 'unknown' : 'local-only',
          manifest.length,
          0
        )
      );
    }

    // A concurrent rebind, Trash or purge must win over a timestamp refresh.
    if (verifiedBindings.size) {
      await this.prisma.deviceMediaReceipt.updateMany({
        where: {
          userId: user.sub,
          state: 'active',
          OR: Array.from(verifiedBindings, ([id, mediaId]) => ({ id, mediaId })),
        },
        data: { lastVerifiedAt: new Date() },
      });
    }
    return { personalGroupId, results };
  }

  async assertBackupAllowed(
    tx: Prisma.TransactionClient,
    userId: string,
    key: string,
    allowDeletionOverride?: boolean
  ) {
    const where = { userId, manifestKey: key };
    const [marker, suppressed] = await Promise.all([
      tx.deviceMediaDeletionMarker.findUnique({ where: { userId_manifestKey: where }, select: { userId: true } }),
      tx.deviceMediaReceipt.findFirst({
        where: { ...where, state: { in: ['trashed', 'purged'] } },
        select: { id: true },
      }),
    ]);
    if ((marker || suppressed) && !allowDeletionOverride) {
      throw Err.Conflict('api.deviceMediaBackupAgainRequired');
    }
  }

  async activateBackup(tx: Prisma.TransactionClient, userId: string, key: string, mediaId: string) {
    const where = { userId, manifestKey: key };
    await tx.deviceMediaDeletionMarker.deleteMany({ where });
    // Suppression is account-wide. An explicit new backup supersedes the old
    // bindings without giving another phone credit for creating this copy.
    await tx.deviceMediaReceipt.updateMany({
      where: { ...where, state: { in: ['trashed', 'purged'] } },
      data: { mediaId, state: 'active', lifecycleAt: null, creationKey: null, ...clearMove },
    });
  }

  async commitReceipt(input: CommitReceiptInput) {
    const manifest = normalizeManifest(input.manifest);
    const key = manifestKey(manifest);
    return this.prisma.$transaction(async (tx) => {
      await this.lockUser(input.userId, tx);
      await this.assertBackupAllowed(tx, input.userId, key, input.allowDeletionOverride);
      if (input.allowDeletionOverride) await this.activateBackup(tx, input.userId, key, input.mediaId);
      const identity = {
        userId: input.userId,
        installationId: input.installationId,
        sourceId: input.sourceId,
        assetId: input.assetId,
        manifestKey: key,
      };
      const data = { manifest, mediaId: input.mediaId, state: 'active' as const, lastVerifiedAt: new Date() };
      return tx.deviceMediaReceipt.upsert({
        where: { userId_installationId_sourceId_assetId_manifestKey: identity },
        create: { ...identity, ...data },
        update: { ...data, creationKey: input.creationKey ?? null, lifecycleAt: null },
      });
    });
  }

  async markTrashed(mediaIds: string[], tx: Prisma.TransactionClient = this.prisma) {
    if (!mediaIds.length) return;
    await this.lockReceiptOwners(mediaIds, tx);
    await tx.deviceMediaReceipt.updateMany({
      where: { mediaId: { in: mediaIds }, state: { not: 'purged' } },
      data: { state: 'trashed', lifecycleAt: new Date() },
    });
  }

  async markRestored(mediaIds: string[], tx: Prisma.TransactionClient = this.prisma) {
    if (!mediaIds.length) return;
    await this.lockReceiptOwners(mediaIds, tx);
    const purged = await tx.deviceMediaReceipt.count({
      where: { mediaId: { in: mediaIds }, state: 'purged' },
    });
    if (purged) {
      throw Err.Conflict('api.deviceMediaPurgedRestore');
    }
    await tx.deviceMediaReceipt.updateMany({
      where: { mediaId: { in: mediaIds }, state: 'trashed' },
      data: { state: 'active', lifecycleAt: null, ...clearMove },
    });
  }

  async markPurged(mediaIds: string[]) {
    if (!mediaIds.length) return;
    await this.prisma.$transaction(async (tx) => {
      await this.lockReceiptOwners(mediaIds, tx);
      const [receipts, media] = await Promise.all([
        tx.deviceMediaReceipt.findMany({
          where: { mediaId: { in: mediaIds } },
          select: { userId: true, manifestKey: true, manifest: true },
        }),
        tx.media.findMany({
          where: { id: { in: mediaIds }, group: { personal: true } },
          select: { ownerId: true, files: { select: { role: true, hash: true } } },
        }),
      ]);
      const markers = new Map<string, { userId: string; manifestKey: string; manifest: Prisma.InputJsonValue }>();
      for (const receipt of receipts) {
        const manifest = asManifest(receipt.manifest);
        if (manifest) {
          const key = `${receipt.userId}\0${receipt.manifestKey}`;
          markers.set(key, { userId: receipt.userId, manifestKey: receipt.manifestKey, manifest });
        }
      }
      for (const item of media) {
        const manifest = normalizeManifest(item.files.map((file) => ({ role: file.role, sha256: file.hash })));
        if (!manifest.length) continue;
        const key = manifestKey(manifest);
        markers.set(`${item.ownerId}\0${key}`, { userId: item.ownerId, manifestKey: key, manifest });
      }

      // Emptying Trash later must not suppress a new Personal backup of the same bytes.
      if (markers.size) {
        const active = await tx.deviceMediaReceipt.findMany({
          where: {
            state: 'active',
            mediaId: { notIn: mediaIds },
            userId: { in: [...new Set(Array.from(markers.values(), (marker) => marker.userId))] },
            manifestKey: { in: Array.from(markers.values(), (marker) => marker.manifestKey) },
          },
          select: { userId: true, manifestKey: true },
        });
        for (const row of active) markers.delete(`${row.userId}\0${row.manifestKey}`);
      }
      for (const marker of markers.values()) {
        await tx.deviceMediaDeletionMarker.upsert({
          where: { userId_manifestKey: { userId: marker.userId, manifestKey: marker.manifestKey } },
          create: { ...marker, purgedAt: new Date() },
          update: { manifest: marker.manifest, purgedAt: new Date() },
        });
      }
      await tx.deviceMediaReceipt.updateMany({
        where: { mediaId: { in: mediaIds } },
        data: { state: 'purged', lifecycleAt: new Date() },
      });
      await tx.deviceMediaReceipt.updateMany({ where: { movedToId: { in: mediaIds } }, data: clearMove });
    });
  }

  async reconcileAfterIndexReset() {
    const receipts = await this.prisma.deviceMediaReceipt.findMany({
      where: { state: 'trashed' },
      select: { id: true, userId: true, manifest: true, mediaId: true, state: true },
    });
    if (!receipts.length) return;

    const hashes = [
      ...new Set(
        receipts.flatMap((receipt) => asManifest(receipt.manifest)?.map((component) => component.sha256) ?? [])
      ),
    ];
    const media = await this.prisma.media.findMany({
      where: {
        group: { personal: true, deletedAt: null },
        files: { some: { hash: { in: hashes } } },
      },
      include: { files: true, group: { select: { ownerId: true } } },
    });

    for (const receipt of receipts) {
      const manifest = asManifest(receipt.manifest);
      if (!manifest || media.every((candidate) => candidate.ownerId !== receipt.userId)) {
        continue;
      }
      const verifications = await Promise.all(
        media
          .filter((candidate) => candidate.ownerId === receipt.userId && candidate.group.ownerId === receipt.userId)
          .map((candidate) => this.verifyCandidate(candidate, manifest, true))
      );
      const matches = verifications.filter((verification) => verification.complete);
      if (matches.length !== 1) {
        continue;
      }
      await this.updateReceiptBinding(receipt, matches[0].media);
    }
  }
}
