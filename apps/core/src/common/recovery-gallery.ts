import { NotFoundException } from '@nestjs/common';
import {
  isRawImage,
  isSupportedImage,
  isSupportedMedia,
  isSupportedVideo,
  storedComponentRole,
  type RecoveryGallery,
  type RecoveryPoint,
} from '@repo/shared/common';
import type { Prisma, RecoveryJob } from '@repo/shared/server';
import { randomUUID } from 'node:crypto';
import { rmdir, stat, unlink } from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DeviceMediaDerivativesService } from '@/services/device-media-derivatives.service';
import type { MediaService } from '@/services/media.service';
import { invalidCopy } from './api-message';
import { manifestLines, snapshotPageSize } from './backup-manifest';
import { extractCapturedAt } from './captured-at';
import { environment } from './env.validation';
import { childPath, FileScope } from './file-scope';
import {
  getStemKeyForStoredPath,
  getStoredThumbnailPathForMedia,
  isIgnoredFile,
  mediaFileVersion,
  previewForThumbnail,
  verifiedMediaVersion,
} from './media-assets';
import type { PrismaService } from './prisma.service';
import { mapped, verifiedMetadata, type RecoveryMapping } from './recovery-access';
import { checkPart, parts, stagingDirectories } from './recovery-transfer';
import { ignoreMissing } from './utils';

type Original = {
  id: string;
  ownerId: string;
  path: string;
  hash: string;
  capturedAt: string;
  createdAt: string;
  captureDateEdited: boolean;
};
type Component = { role: string; originalName: string; modifiedAt: string | null; hash: string; size: number };
type Candidate = { key: string; stem: string; rank: number; original: string | null; component: string | null };

function stem(path: string) {
  const shelf = path.split('/')[0];
  return shelf + '/' + getStemKeyForStoredPath(path, shelf);
}

// Recorded bundles take precedence over stem matching. For unindexed files prefer
// a processed still to RAW, then a video, then a companion.
function priority(path: string) {
  if (isIgnoredFile(path)) return 5;
  if (isSupportedImage(path)) return isRawImage(path) ? 2 : 1;
  return isSupportedVideo(path) ? 3 : 4;
}

// The snapshot writes media and components in separate sections and neither is
// ordered by path. Sort their keys on disk, including loose files from the transfer.
async function* candidates(db: PrismaService, jobId: string, metadata: string, signal: AbortSignal) {
  using index = new DatabaseSync('');
  index.exec(`
    PRAGMA journal_mode=OFF;
    CREATE TABLE original(id TEXT PRIMARY KEY, stem TEXT UNIQUE, data TEXT);
    CREATE TABLE component(path TEXT PRIMARY KEY, id TEXT REFERENCES original, main INTEGER, data TEXT);
    CREATE TABLE file(key TEXT PRIMARY KEY, path TEXT UNIQUE, stem TEXT, rank INTEGER);
    BEGIN`);
  const original = index.prepare('INSERT INTO original VALUES (?,?,?)');
  const component = index.prepare('INSERT INTO component VALUES (?,?,?,?)');
  const file = index.prepare('INSERT INTO file VALUES (?,?,?,?)');
  let section = '';
  for await (const line of manifestLines(metadata)) {
    signal.throwIfAborted();
    const row = JSON.parse(line);
    if (row.section) {
      section = row.section;
      if (section === 'albums') break;
    } else if (section === 'media') original.run(row.id, stem(row.path), line);
    else if (section === 'components') component.run(row.path, row.mediaId, Number(row.role === 'main'), line);
  }
  for await (const part of parts(db, jobId, false)) {
    signal.throwIfAborted();
    if (!part.path.startsWith('photos/')) continue;
    const path = part.path.slice(7);
    file.run(part.key, path, stem(path), priority(path));
  }
  index.exec('COMMIT');
  if (index.prepare('SELECT 1 FROM component c LEFT JOIN file f USING(path) WHERE f.key IS NULL LIMIT 1').get())
    throw invalidCopy();
  const ordered = index.prepare(`
    SELECT f.key, coalesce(o.stem,f.stem) AS stem, CASE WHEN c.main THEN 0 ELSE f.rank END AS rank,
           CASE WHEN c.main THEN o.data END AS original, c.data AS component
    FROM file f LEFT JOIN component c USING(path)
    LEFT JOIN original o ON o.id=c.id OR (c.id IS NULL AND o.stem=f.stem)
    ORDER BY o.id IS NULL, stem, rank, f.path`);
  let page: Candidate[] = [];
  for (const row of ordered.iterate()) {
    page.push(row as Candidate);
    if (page.length === snapshotPageSize) {
      yield page;
      page = [];
    }
  }
  if (page.length) yield page;
}

export async function indexRecovery(
  db: PrismaService,
  job: RecoveryJob,
  media: MediaService,
  signal: AbortSignal,
  visiting: (path: string) => void,
  wake: () => void
) {
  const mapping = job.mapping as unknown as RecoveryMapping;
  const shelves = new Map(mapping.shelves);
  const users = new Map(mapping.users);
  const owners = new Map(
    (await db.shelf.findMany({ select: { id: true, ownerId: true } })).map((s) => [s.id, s.ownerId])
  );
  using scopes = new DisposableStack();
  const { notes } = await stagingDirectories(db, job.id, scopes);
  visiting('recovery.ndjson');
  const metadata = await verifiedMetadata(db, job.id, notes, 'recovery.ndjson');
  const progress: RecoveryGallery = {
    processed: 0,
    items: 0,
    duplicates: 0,
    unsupported: 0,
    orphaned: 0,
    albums: 0,
    albumMembers: 0,
  };
  const committed = (job.gallery as unknown as RecoveryGallery | null)?.processed ?? 0;
  using seen = new DatabaseSync('');
  seen.exec('PRAGMA journal_mode=OFF; CREATE TABLE seen(shelf TEXT, hash TEXT, PRIMARY KEY(shelf, hash)); BEGIN');
  const remember = seen.prepare('INSERT OR IGNORE INTO seen VALUES (?,?)');
  let group: string | undefined;
  let mediaId: string | undefined;
  for await (const page of candidates(db, job.id, metadata, signal)) {
    const rows = await db.recoveryPart.findMany({ where: { jobId: job.id, key: { in: page.map((row) => row.key) } } });
    const byKey = new Map(rows.map((part) => [part.key, part]));
    const items: Prisma.MediaCreateManyInput[] = [];
    const links: { key: string; mediaId: string; sourceMediaId?: string }[] = [];
    const files: Prisma.MediaFileCreateManyInput[] = [];
    const changes: Prisma.PrismaPromise<unknown>[] = [];
    for (const row of page) {
      signal.throwIfAborted();
      const part = byKey.get(row.key);
      if (!part?.publishedVersion || !part.sha256) throw invalidCopy();
      visiting(part.path);
      const path = part.path.slice(7);
      const [source, ...segments] = path.split('/');
      const shelfId = mapped(shelves, source);
      const stored = [shelfId, ...segments].join('/');
      using scope = new FileScope(environment.storagePath);
      const pinned = scope.storedFile(shelfId, stored).path;
      const stats = await stat(pinned, { bigint: true });
      checkPart(stats, part);
      const hash = part.sha256;
      if (stats.size !== part.offset) throw invalidCopy();
      const version = mediaFileVersion(stats);
      const where = { jobId_key: { jobId: job.id, key: part.key } };
      if (version !== part.publishedVersion) {
        if ((await verifiedMediaVersion(pinned, { hash, size: part.offset, fileVersion: null })) !== version)
          throw invalidCopy();
        changes.push(db.recoveryPart.update({ where, data: { publishedVersion: version } }));
        if (progress.processed < committed)
          changes.push(db.mediaFile.updateMany({ where: { path: stored, hash }, data: { fileVersion: version } }));
      }
      const original: Original | null = row.original && JSON.parse(row.original);
      const component: Component | null = row.component && JSON.parse(row.component);
      const size = Number(part.offset);
      if (component && (component.hash !== hash || component.size !== size)) throw invalidCopy();
      const main = group !== row.stem;
      const saved = ++progress.processed <= committed;
      if (main) {
        group = row.stem;
        mediaId = undefined;
        if (original && (original.path !== path || original.hash !== hash || row.rank !== 0)) throw invalidCopy();
        if (original || row.rank < 4) {
          if (original && !isSupportedMedia(path)) progress.unsupported++;
          const duplicate = !remember.run(shelfId, hash).changes;
          if (duplicate) progress.duplicates++;
          // Equal recorded originals may have distinct album references.
          if (original || !duplicate) {
            mediaId = saved ? (part.mediaId ?? undefined) : randomUUID();
            if (!mediaId || (saved && part.sourceMediaId !== (original?.id ?? null))) throw invalidCopy();
            progress.items++;
          }
        }
      }
      if (!component && (row.rank === 5 || !mediaId)) {
        if (row.rank === 4 && /\.(xmp|aae|thm|srt|json)$/i.test(path)) progress.orphaned++;
        else if (row.rank >= 4) progress.unsupported++;
        continue;
      }
      if (!mediaId) throw invalidCopy();
      if (saved) continue;
      const originalName = component?.originalName ?? basename(path);
      const file = {
        filePath: join(environment.storagePath, stored),
        originalName,
        hash,
        size,
        modifiedAt: component ? (component.modifiedAt ? new Date(component.modifiedAt) : null) : stats.mtime,
        role: component?.role ?? storedComponentRole(originalName, main),
      };
      if (main) {
        const capturedAt = original
          ? new Date(original.capturedAt)
          : (isSupportedImage(path) && (await extractCapturedAt(pinned, path))) || stats.mtime;
        if (mediaFileVersion(await stat(pinned, { bigint: true })) !== version) throw invalidCopy();
        items.push({
          ...media.manifestMain({ shelfId, capturedAt, captureDateEdited: original?.captureDateEdited }, file),
          id: mediaId,
          shelfId,
          ownerId: original ? mapped(users, original.ownerId) : mapped(owners, shelfId),
          createdAt: original ? new Date(original.createdAt) : undefined,
        });
        links.push({ key: part.key, sourceMediaId: original?.id, mediaId });
      }
      files.push({ ...media.manifestFile(file, version), mediaId });
    }
    signal.throwIfAborted();
    // The component list of one bundle may span pages. Commit new mains,
    // their snapshot references and the cursor together before continuing.
    if (items.length)
      changes.push(
        db.media.createMany({ data: items }),
        db.$executeRaw`UPDATE "RecoveryPart" p SET "sourceMediaId"=link."sourceMediaId", "mediaId"=link."mediaId"
        FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb) AS link(key text,"sourceMediaId" text,"mediaId" text)
        WHERE p."jobId"=${job.id} AND p.key=link.key`
      );
    if (files.length) changes.push(db.mediaFile.createMany({ data: files }));
    if (progress.processed > committed)
      changes.push(db.recoveryJob.update({ where: { id: job.id }, data: { gallery: { ...progress } } }));
    if (changes.length) await db.$transaction(changes);
    if (items.length) wake();
  }
  visiting('recovery.ndjson');
  await verifiedMetadata(db, job.id, notes, 'recovery.ndjson');
  if (progress.processed !== (job.point as unknown as RecoveryPoint).stats.photos.count) throw invalidCopy();
  return progress;
}

// Recovery reserves a fresh server. Stop selecting these jobs before waiting
// for in-flight writes, including a writer about to publish its preview.
export async function undoGallery(db: PrismaService, job: RecoveryJob, worker: DeviceMediaDerivativesService) {
  if (!job.gallery) return;
  // The replacement was empty and is still exclusively reserved for this job.
  const saved = job.gallery as unknown as RecoveryGallery;
  if (saved.albums && job.mapping) {
    const shelves = (job.mapping as unknown as RecoveryMapping).shelves.map(([, id]) => id);
    await db.$transaction(async (tx) => {
      const { count } = await tx.album.deleteMany({ where: { shelfId: { in: shelves } } });
      if (count > saved.albums) throw invalidCopy();
    });
  }
  await db.$executeRaw`UPDATE "Media" SET "derivativeDueAt"=NULL
    WHERE id IN (SELECT "mediaId" FROM "RecoveryPart" WHERE "jobId"=${job.id})`;
  await worker.drain();
  let after = '';
  for (;;) {
    const items = await db.$queryRaw<{ key: string; id: string; shelfId: string; capturedAt: Date; hash: string }[]>`
      SELECT p.key, m.id, m."shelfId", m."capturedAt", m.hash FROM "Media" m
      JOIN "RecoveryPart" p ON p."mediaId"=m.id WHERE p."jobId"=${job.id} AND p.key>${after}
      ORDER BY p.key LIMIT ${snapshotPageSize}`;
    if (!items.length) break;
    after = items.at(-1)!.key;
    const paths = items.flatMap((item) => {
      const thumbnail = getStoredThumbnailPathForMedia(item);
      return [thumbnail, previewForThumbnail(thumbnail)];
    });
    const directories = new Set<string>();
    for (const path of paths) {
      const [root, ...segments] = path.split('/');
      const name = segments.pop()!;
      try {
        using scope = new FileScope(environment.appDataPath);
        const directory = scope.directory(root, segments.join('/')).path;
        await unlink(childPath(directory, name)).catch(ignoreMissing);
        await unlink(childPath(directory, name + '.pending.jpg')).catch(ignoreMissing);
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
      for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) directories.add(dir);
    }
    for (const dir of [...directories].sort((a, b) => b.length - a.length)) {
      try {
        using scope = new FileScope(environment.appDataPath);
        const [root, ...segments] = dir.split('/');
        const name = segments.pop();
        const parent = name ? scope.directory(root, segments.join('/')) : scope.root();
        await rmdir(childPath(parent.path, name ?? root)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOTEMPTY') ignoreMissing(error);
        });
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    await db.$transaction([
      db.mediaDerivative.deleteMany({ where: { path: { in: paths } } }),
      db.media.deleteMany({ where: { id: { in: items.map((item) => item.id) } } }),
    ]);
  }
}
