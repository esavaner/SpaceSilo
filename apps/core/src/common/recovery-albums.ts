import { isSupportedMedia, type RecoveryGallery, type RecoveryPoint } from '@repo/shared/common';
import type { Prisma, RecoveryJob } from '@repo/shared/server';
import { DatabaseSync } from 'node:sqlite';
import { Err, invalidCopy } from './api-message';
import { manifestLines, snapshotPageSize } from './backup-manifest';
import type { PrismaService } from './prisma.service';
import { mapped, verifiedMetadata, type RecoveryMapping } from './recovery-access';
import { fileKey, stagingDirectories } from './recovery-transfer';

type Member = { albumId: string; mediaId: string; shelfId: string; path: string; hash: string };

// The source ID is unique within this recovery. Both paths must agree with the
// recorded shelf mapping, even if another shelf contains identical bytes.
async function resolveMembers(
  db: PrismaService,
  jobId: string,
  page: Member[],
  shelves: Map<string, string>,
  visiting: (path: string) => void
) {
  const refs = page.map(({ albumId, mediaId, shelfId, path, hash }, i) => {
    if (!path.startsWith(shelfId + '/')) throw invalidCopy();
    const shelf = mapped(shelves, shelfId);
    return {
      i,
      albumId,
      mediaId,
      shelf,
      path: 'photos/' + path,
      key: fileKey('photos/' + path),
      stored: shelf + path.slice(shelfId.length),
      hash,
    };
  });
  const rows = await db.$queryRaw<{ i: number; id: string; originalName: string; mains: number; linked: boolean }[]>`
    SELECT r.i, m.id, f."originalName", f.mains, link."B" IS NOT NULL AS linked
    FROM jsonb_to_recordset(${JSON.stringify(refs)}::jsonb)
      AS r(i int, "albumId" text, "mediaId" text, shelf text, path text, key text, stored text, hash text)
    JOIN "Album" a ON a.id=r."albumId" AND a."shelfId"=r.shelf AND a."deletedAt" IS NULL
    JOIN "Shelf" s ON s.id=a."shelfId" AND s."deletedAt" IS NULL
    JOIN "RecoveryPart" p ON p."jobId"=${jobId} AND p."sourceMediaId"=r."mediaId"
      AND p.key=r.key AND p.path=r.path AND p.sha256=r.hash AND p.version IS NOT NULL
    JOIN "Media" m ON m.id=p."mediaId" AND m."deletedAt" IS NULL
      AND m."shelfId"=r.shelf AND m.path=r.stored AND m.hash=r.hash
    JOIN LATERAL (
      SELECT *, (count(*) OVER ())::int AS mains FROM "MediaFile" WHERE "mediaId"=m.id AND role='main'
    ) f ON f.available AND f.path=m.path AND f.hash=m.hash AND f.size=p.offset AND f."fileVersion"=p."publishedVersion"
    LEFT JOIN "_AlbumToMedia" link ON link."A"=a.id AND link."B"=m.id`;
  const matches = new Map(rows.map((row) => [row.i, row]));
  return refs.map(({ i, albumId, path }) => {
    visiting(path);
    const match = matches.get(i);
    if (!match) throw Err.Conflict('api.backup.memberMissing');
    if (match.mains !== 1) throw Err.Conflict('api.backup.memberAmbiguous');
    if (!isSupportedMedia(path) || !isSupportedMedia(match.originalName))
      throw Err.Conflict('api.backup.memberUnsupported');
    return { albumId, mediaId: match.id, linked: match.linked };
  });
}

export async function restoreAlbums(
  db: PrismaService,
  job: RecoveryJob,
  signal: AbortSignal,
  visiting: (path: string) => void
) {
  const mapping = job.mapping as unknown as RecoveryMapping;
  const shelves = new Map(mapping.shelves);
  const users = new Map(mapping.users);
  const point = job.point as unknown as RecoveryPoint;
  const saved = job.gallery as unknown as RecoveryGallery;
  const progress = { ...saved, albums: 0, albumMembers: 0 };
  const checkpoint = () => db.recoveryJob.update({ where: { id: job.id }, data: { gallery: { ...progress } } });
  using scopes = new DisposableStack();
  const { notes } = await stagingDirectories(db, job.id, scopes);
  const metadata = await verifiedMetadata(db, job.id, notes, 'recovery.ndjson');

  // Capture orders by ID, not ancestry. Keep source album IDs on the empty
  // replacement and replay the verified tree in deterministic parent-first order.
  using tree = new DatabaseSync('');
  tree.exec(`PRAGMA journal_mode=OFF;
    CREATE TABLE album(id TEXT PRIMARY KEY, parent TEXT, data TEXT);
    CREATE INDEX byParent ON album(parent);
    BEGIN`);
  const album = tree.prepare('INSERT INTO album VALUES (?,?,?)');
  async function createAlbums() {
    tree.exec('COMMIT');
    const ordered = tree.prepare(`WITH RECURSIVE branch(id, depth) AS (
      SELECT id, 0 FROM album WHERE parent IS NULL UNION ALL
      SELECT a.id, b.depth+1 FROM branch b JOIN album a ON a.parent=b.id
    ) SELECT data FROM branch JOIN album USING(id) ORDER BY depth, id`);
    const page: Prisma.AlbumCreateManyInput[] = [];
    for (const { data } of ordered.iterate()) {
      signal.throwIfAborted();
      if (++progress.albums <= saved.albums) continue;
      const row = JSON.parse(String(data));
      page.push({ ...row, ownerId: mapped(users, row.ownerId), shelfId: mapped(shelves, row.shelfId) });
      if (page.length === snapshotPageSize || progress.albums === point.albums) {
        await db.$transaction([db.album.createMany({ data: page }), checkpoint()]);
        page.length = 0;
      }
    }
    if (progress.albums !== point.albums || progress.albums < saved.albums) throw invalidCopy();
  }

  let section = '';
  const page: Member[] = [];
  for await (const line of manifestLines(metadata)) {
    signal.throwIfAborted();
    const row = JSON.parse(line);
    if (row.section) {
      if (row.section === 'albumMembers') {
        if (section !== 'albums') throw invalidCopy();
        await createAlbums();
      }
      section = row.section;
    } else if (section === 'albums') album.run(row.id, row.parentId, line);
    else if (section === 'albumMembers') {
      progress.albumMembers++;
      page.push(row);
      if (page.length === snapshotPageSize || progress.albumMembers === point.albumMembers) {
        const links = await resolveMembers(db, job.id, page, shelves, visiting);
        page.length = 0;
        // A restart rechecks committed references without inserting them again.
        if (progress.albumMembers <= saved.albumMembers) {
          if (links.some((link) => !link.linked)) throw invalidCopy();
          continue;
        }
        await db.$transaction([
          db.$executeRaw`INSERT INTO "_AlbumToMedia" ("A","B")
            SELECT "albumId","mediaId" FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb)
              AS link("albumId" text, "mediaId" text)`,
          checkpoint(),
        ]);
      }
    }
  }
  visiting('recovery.ndjson');
  await verifiedMetadata(db, job.id, notes, 'recovery.ndjson');
  if (
    section !== 'albumMembers' ||
    progress.albumMembers !== point.albumMembers ||
    progress.albumMembers < saved.albumMembers
  )
    throw invalidCopy();

  // Only this job can write library content until publication. Compare the
  // persisted totals with the verified export, including empty collections.
  const [totals] = await db.$queryRaw<{ imported: number; items: number; albums: number; members: number }[]>`
    SELECT (SELECT count(*) FROM "RecoveryPart" WHERE "jobId"=${job.id} AND "publishedVersion" IS NOT NULL)::int AS imported,
           (SELECT count(*) FROM "Media" WHERE "deletedAt" IS NULL)::int AS items,
           (SELECT count(*) FROM "Album" WHERE "deletedAt" IS NULL)::int AS albums,
           (SELECT count(*) FROM "_AlbumToMedia")::int AS members`;
  if (
    totals.imported !== point.stats.totalCount ||
    totals.items !== saved.items ||
    totals.albums !== point.albums ||
    totals.members !== point.albumMembers
  )
    throw invalidCopy();
}
