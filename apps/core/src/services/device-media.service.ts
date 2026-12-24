import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { Injectable } from '@nestjs/common';
import {
  appendToGroup,
  deviceMediaObservationKey,
  isRecord,
  type DeviceMediaResolvedStatus,
} from '@repo/shared/common';
import {
  Prisma,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaDeletionMarker,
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

type ReceiptSource = Pick<DeviceMediaReceipt, 'userId' | 'installationId' | 'sourceId' | 'assetId'> & {
  allowDeletionOverride?: boolean;
};

type CommitReceiptInput = ReceiptSource & {
  manifest: Manifest;
  mediaId: string;
  creationKey?: string;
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

type StoredComponent = { role: string; hash: string };

export function deletionMarker(userId: string, files: StoredComponent[]): DeviceMediaDeletionMarker | undefined {
  if (!files.length) return;
  const manifest = normalizeManifest(files.map(({ role, hash }) => ({ role, sha256: hash })));
  return { userId, manifestKey: manifestKey(manifest) };
}

const asManifest = (value: unknown): Manifest | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const manifest: Manifest = [];
  for (const component of value) {
    if (!isRecord(component) || typeof component.role !== 'string' || typeof component.sha256 !== 'string') return null;
    manifest.push({ role: component.role, sha256: component.sha256.toLowerCase() });
  }
  return manifest;
};

// Each candidate goes into every matching manifest's set once, in query order.
// A single matching component is enough to require verification, even if unavailable.
function indexManifests(entries: { key: string; manifest: Manifest }[]) {
  const matches = new Map<string, Set<CandidateMedia>>();
  const byHash = new Map<string, Set<CandidateMedia>[]>();
  for (const { key, manifest } of entries) {
    if (matches.has(key)) continue;
    const candidates = new Set<CandidateMedia>();
    matches.set(key, candidates);
    for (const { sha256 } of manifest) appendToGroup(byHash, sha256, candidates);
  }
  return {
    keys: [...matches.keys()],
    hashes: [...byHash.keys()],
    add(media: CandidateMedia) {
      for (const file of media.files) {
        for (const candidates of byHash.get(file.hash) ?? []) candidates.add(media);
      }
    },
    get: (key: string) => [...matches.get(key)!],
  };
}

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
    // Lock both sets of owners in a stable order before changing media or receipts.
    await tx.$queryRaw`
      SELECT id FROM "User" WHERE id IN (
        SELECT "userId" FROM "DeviceMediaReceipt" WHERE "mediaId" = ANY(${ids}::text[])
        UNION SELECT "ownerId" FROM "Media" WHERE id = ANY(${ids}::text[])
      ) ORDER BY id FOR UPDATE`;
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
    const index = indexManifests(assets);
    const { keys } = index;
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
          files: { some: { hash: { in: index.hashes } } },
        },
        include: { files: true },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    const markerKeys = new Set(markers.map((marker) => marker.manifestKey));
    const receiptsByKey = Map.groupBy(receipts, (receipt) => receipt.manifestKey);
    const destinations = new Map<string, CandidateMedia>();
    const movedIds = new Set(receipts.map((row) => row.movedToId));
    for (const candidate of candidates) {
      if (movedIds.has(candidate.id)) destinations.set(candidate.id, candidate);
      index.add(candidate);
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
        const relevant = index
          .get(key)
          .filter((candidate) => candidate.groupId === personalGroupId || bound.has(candidate.id));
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

      let partial: CandidateVerification | undefined;
      for (const candidate of verifications) {
        if (!candidate.complete && candidate.verifiedComponents > (partial?.verifiedComponents ?? 0))
          partial = candidate;
      }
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
      results.push(resultFor(asset, receipt || uncertain ? 'unknown' : 'local-only', manifest.length));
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

  async saveReceipt(
    tx: Prisma.TransactionClient,
    source: ReceiptSource & { manifestKey: string; manifest: Prisma.InputJsonValue },
    mediaId: string,
    creation: { newCopy: boolean; creationKey?: string }
  ) {
    const { userId, installationId, sourceId, assetId, manifestKey, manifest } = source;
    const where = { userId, manifestKey };
    if (source.allowDeletionOverride) {
      // An explicit new backup supersedes old bindings without crediting other phones.
      await tx.deviceMediaDeletionMarker.deleteMany({ where });
      await tx.deviceMediaReceipt.updateMany({
        where: { ...where, state: { in: ['trashed', 'purged'] } },
        data: { mediaId, state: 'active', lifecycleAt: null, creationKey: null, ...clearMove },
      });
    }
    const identity = { ...where, installationId, sourceId, assetId };
    const data = { manifest, mediaId, state: 'active' as const, lastVerifiedAt: new Date() };
    const creationKey = creation.creationKey ?? null;
    return tx.deviceMediaReceipt.upsert({
      where: { userId_installationId_sourceId_assetId_manifestKey: identity },
      create: { ...identity, ...data, creationKey: creation.newCopy ? creationKey : null },
      update: { ...data, creationKey, lifecycleAt: null },
    });
  }

  async commitReceipt(input: CommitReceiptInput) {
    const manifest = normalizeManifest(input.manifest);
    const key = manifestKey(manifest);
    return this.prisma.$transaction(async (tx) => {
      await this.lockUser(input.userId, tx);
      await this.assertBackupAllowed(tx, input.userId, key, input.allowDeletionOverride);
      return this.saveReceipt(tx, { ...input, manifest, manifestKey: key }, input.mediaId, {
        newCopy: false,
        creationKey: input.creationKey,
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

  recordDeletions(tx: Prisma.TransactionClient, data: DeviceMediaDeletionMarker[]) {
    return tx.deviceMediaDeletionMarker.createMany({ data, skipDuplicates: true });
  }

  // The caller holds the receipt owner and media locks through the permanent deletion.
  async markPurged(
    item: { id: string; ownerId: string; group: { personal: boolean | null }; files: StoredComponent[] },
    tx: Prisma.TransactionClient
  ) {
    const mediaId = item.id;
    const select = { userId: true, manifestKey: true };
    const markers = await tx.deviceMediaReceipt.findMany({
      where: { mediaId },
      select,
      distinct: ['userId', 'manifestKey'],
    });
    const personal = item.group.personal && deletionMarker(item.ownerId, item.files);
    if (personal) markers.push(personal);

    // Emptying Trash later must not suppress a new Personal backup of the same bytes.
    if (markers.length) {
      const active = await tx.deviceMediaReceipt.findMany({
        where: { state: 'active', mediaId: { not: mediaId }, OR: markers },
        select,
      });
      const key = (row: DeviceMediaDeletionMarker) => row.userId + '\0' + row.manifestKey;
      const keep = new Set(active.map(key));
      await this.recordDeletions(
        tx,
        markers.filter((marker) => !keep.has(key(marker)))
      );
    }
    await tx.deviceMediaReceipt.updateMany({
      where: { mediaId },
      data: { state: 'purged', lifecycleAt: new Date() },
    });
    await tx.deviceMediaReceipt.updateMany({ where: { movedToId: mediaId }, data: clearMove });
  }

  async reconcileAfterIndexReset() {
    const receipts = await this.prisma.deviceMediaReceipt.findMany({
      where: { state: 'trashed' },
      select: { id: true, userId: true, manifest: true, mediaId: true, state: true },
    });
    const pending = receipts.flatMap((receipt) => {
      const manifest = asManifest(receipt.manifest);
      return manifest?.length ? [{ key: receipt.id, receipt, manifest }] : [];
    });
    if (!pending.length) return;

    const index = indexManifests(pending);
    const media = await this.prisma.media.findMany({
      where: {
        group: { personal: true, deletedAt: null },
        files: { some: { hash: { in: index.hashes } } },
      },
      include: { files: true, group: { select: { ownerId: true } } },
    });
    for (const item of media) {
      if (item.group.ownerId === item.ownerId) index.add(item);
    }
    for (const { key, receipt, manifest } of pending) {
      const candidates = index.get(key).filter((candidate) => candidate.ownerId === receipt.userId);
      const verified = await Promise.all(candidates.map((item) => this.verifyCandidate(item, manifest, true)));
      const matches = verified.filter((candidate) => candidate.complete);
      if (matches.length === 1) await this.updateReceiptBinding(receipt, matches[0].media);
    }
  }
}
