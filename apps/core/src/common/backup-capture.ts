import type { BackupScope } from '@repo/shared/common';
import { NOTE_SNAPSHOT_SELECT, type Prisma } from '@repo/shared/server';
import { createHash, hash } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidPath, sourceChanged } from './api-message';
import type { PrismaService } from './prisma.service';
import { recoverySections } from './backup-recovery';

// Only these projections leave the database. Keep deleted authors as opaque
// references, without reviving an account or carrying its profile or grants.
const queries = {
  users: `SELECT id, email, name, color, role::text, "disabledAt" IS NOT NULL AS disabled
    FROM "User" WHERE "deletedAt" IS NULL ORDER BY id`,
  removedAuthors: `SELECT id FROM "User" WHERE "deletedAt" IS NOT NULL AND id IN (
    SELECT "ownerId" FROM "Shelf" WHERE "deletedAt" IS NULL
    UNION SELECT m."ownerId" FROM "Media" m JOIN "Shelf" s ON s.id=m."shelfId" WHERE m."deletedAt" IS NULL AND s."deletedAt" IS NULL
    UNION SELECT a."ownerId" FROM "Album" a JOIN "Shelf" s ON s.id=a."shelfId" WHERE a."deletedAt" IS NULL AND s."deletedAt" IS NULL
    UNION SELECT n."ownerId" FROM "Note" n JOIN "Shelf" s ON s.id=n."shelfId" WHERE n."deletedAt" IS NULL AND s."deletedAt" IS NULL
  ) ORDER BY id`,
  shelves: `SELECT id, name, color, personal, "ownerId" FROM "Shelf" WHERE "deletedAt" IS NULL ORDER BY id`,
  memberships: `SELECT m."shelfId", m."userId", m.access::text FROM "ShelfMember" m
    JOIN "Shelf" s ON s.id=m."shelfId" JOIN "User" u ON u.id=m."userId"
    WHERE s."deletedAt" IS NULL AND u."deletedAt" IS NULL ORDER BY 1,2`,
  media: `SELECT m.id, m."shelfId", m."ownerId", m.path, m.hash, m."capturedAt", m."createdAt",
    COALESCE(m.metadata->'captureDateEdited' = 'true'::jsonb,false) AS "captureDateEdited"
    FROM "Media" m JOIN "Shelf" s ON s.id=m."shelfId"
    WHERE m."deletedAt" IS NULL AND s."deletedAt" IS NULL ORDER BY m.id`,
  components: `SELECT f.id, f."mediaId", f.path, f.hash, f.size::float8 AS size, f.role, f."originalName", f."modifiedAt"
    FROM "MediaFile" f JOIN "Media" m ON m.id=f."mediaId" JOIN "Shelf" s ON s.id=m."shelfId"
    WHERE m."deletedAt" IS NULL AND s."deletedAt" IS NULL AND f.available ORDER BY f.id`,
  albums: `SELECT a.id, a."shelfId", a."ownerId", a."parentId", a.name, a."capturedAt", a."createdAt", a."updatedAt"
    FROM "Album" a JOIN "Shelf" s ON s.id=a."shelfId"
    WHERE a."deletedAt" IS NULL AND s."deletedAt" IS NULL ORDER BY a.id`,
  albumMembers: `SELECT a.id AS "albumId", m.id AS "mediaId", m."shelfId", m.path, m.hash
    FROM "_AlbumToMedia" link JOIN "Album" a ON a.id=link."A" JOIN "Media" m ON m.id=link."B"
    JOIN "Shelf" s ON s.id=a."shelfId"
    WHERE a."deletedAt" IS NULL AND m."deletedAt" IS NULL AND s."deletedAt" IS NULL ORDER BY 1,2`,
};
const trash = `SELECT path FROM "Media" WHERE "deletedAt" IS NOT NULL
  UNION SELECT f.path FROM "MediaFile" f JOIN "Media" m ON m.id=f."mediaId" WHERE m."deletedAt" IS NOT NULL
  ORDER BY 1`;
const noteFields = Object.keys(NOTE_SNAPSHOT_SELECT)
  .map((key) => `n."${key}"`)
  .join(', ');

// Server-side cursors also bound large many-to-many relations. SQL comes
// exclusively from the fixed projections above, never from a peer or a path.
async function* pages(tx: Prisma.TransactionClient, query: string, signal: AbortSignal) {
  await tx.$executeRawUnsafe('DECLARE capture NO SCROLL CURSOR FOR ' + query);
  for (;;) {
    signal.throwIfAborted();
    const rows = await tx.$queryRaw<Record<string, unknown>[]>`FETCH 128 FROM capture`;
    if (!rows.length) break;
    yield rows;
  }
  await tx.$executeRaw`CLOSE capture`;
}

export async function captureLibrary(
  prisma: PrismaService,
  backup: BackupScope,
  directory: string,
  signal: AbortSignal,
  { indexedPhotosOnly = false, onProgress }: { indexedPhotosOnly?: boolean; onProgress?: () => void } = {}
) {
  const capturedAt = new Date().toISOString();
  const notes = join(directory, 'notes');
  const recovery = join(directory, 'recovery.ndjson');
  if (backup.copyNotes) await mkdir(join(notes, 'data'), { recursive: true });

  // Private, disk-backed lookup tables. Never load a database supplied by a peer.
  const index = new DatabaseSync(join(directory, 'index.db'));
  try {
    index.exec(
      `PRAGMA journal_mode=OFF;
       CREATE TABLE shelves(id TEXT PRIMARY KEY);
       CREATE TABLE trash(path TEXT PRIMARY KEY);
       CREATE TABLE components(path TEXT PRIMARY KEY, hash TEXT);
       BEGIN`
    );
    const shelf = index.prepare('INSERT INTO shelves VALUES (?)');
    const exclude = index.prepare('INSERT INTO trash VALUES (?)');
    const component = index.prepare('INSERT INTO components VALUES (?,?)');
    const writeNote = async (path: string, value: unknown) => {
      const content = JSON.stringify(value, null, 2);
      component.run('notes/' + path, hash('sha256', content));
      await writeFile(join(notes, path), content, { flag: 'wx', signal });
    };
    const read = (exporting: boolean) =>
      prisma.$transaction(
        async (tx) => {
          const digest = createHash('sha256');
          for (const section of recoverySections) {
            if (!backup.entireLibrary && section !== 'shelves') continue;
            const header = JSON.stringify({ section }) + '\n';
            digest.update(header);
            if (exporting && backup.entireLibrary) await appendFile(recovery, header);
            for await (const rows of pages(tx, queries[section], signal)) {
              onProgress?.();
              const lines = rows.map((row) => JSON.stringify(row) + '\n').join('');
              digest.update(lines);
              if (!exporting) continue;
              if (section === 'shelves') for (const row of rows) shelf.run(String(row.id));
              if (section === 'components')
                for (const row of rows) component.run('photos/' + row.path, String(row.hash));
              if (backup.entireLibrary) await appendFile(recovery, lines);
            }
          }
          const recoverySha256 = backup.entireLibrary ? digest.copy().digest('hex') : undefined;
          if (backup.copyPhotos) {
            for await (const rows of pages(tx, trash, signal)) {
              onProgress?.();
              digest.update(JSON.stringify(rows));
              if (exporting) for (const row of rows) exclude.run('photos/' + String(row.path).replaceAll('\\', '/'));
            }
          }
          if (backup.copyNotes) {
            let noteCount = 0;
            // xmin detects a rewrite without fetching note bodies again during validation.
            const query = `SELECT ${exporting ? noteFields : 'n.id'}, n.xmin::text AS revision FROM "Note" n JOIN "Shelf" s ON s.id=n."shelfId"
          WHERE n."deletedAt" IS NULL AND s."deletedAt" IS NULL ORDER BY n.id`;
            for await (const rows of pages(tx, query, signal)) {
              for (const { revision, ...note } of rows) {
                onProgress?.();
                digest.update(JSON.stringify([note.id, revision]));
                if (!exporting) continue;
                if (typeof note.id !== 'string' || !/^[\w-]+$/.test(note.id)) throw invalidPath();
                await writeNote('data/' + note.id + '.json', note);
                noteCount++;
              }
            }
            if (exporting) await writeNote('manifest.json', { exportedAt: capturedAt, noteCount });
          }
          return { digest: digest.digest('hex'), recoverySha256 };
        },
        { isolationLevel: 'RepeatableRead', timeout: 30 * 60_000 }
      );
    const { digest, recoverySha256 } = await read(true);
    index.exec('COMMIT');
    const active = index.prepare('SELECT 1 FROM shelves WHERE id=?');
    const hidden = index.prepare('SELECT 1 FROM trash WHERE path=?');
    const expected = index.prepare('SELECT hash FROM components WHERE path=?');
    let skippedGalleryFiles = 0;
    return {
      capturedAt,
      directory,
      notes,
      recovery,
      recoverySha256,
      get skippedGalleryFiles() {
        return skippedGalleryFiles;
      },
      includesFile(path: string) {
        if (!indexedPhotosOnly || !path.startsWith('photos/') || expected.get(path)) return true;
        skippedGalleryFiles++;
        return false;
      },
      noteVersion(path: string) {
        const row = expected.get(path);
        if (typeof row?.hash !== 'string') throw sourceChanged();
        return row.hash;
      },
      includes(path: string, name: string) {
        if (path === 'files' || path === 'photos') return Boolean(active.get(name));
        if (!path.startsWith('photos/')) return true;
        return !/^\.stowfinch-(purge|replace|transfer)-/.test(name) && !hidden.get(path + '/' + name);
      },
      checkFile(path: string, sha256: string | null) {
        if (!backup.entireLibrary || !path.startsWith('photos/')) return;
        const row = expected.get(path);
        if (row && row.hash !== sha256) throw sourceChanged();
      },
      async validate() {
        if ((await read(false)).digest !== digest) throw sourceChanged();
      },
      [Symbol.dispose]() {
        index.close();
      },
    };
  } catch (error) {
    index.close();
    throw error;
  }
}
export type LibraryCapture = Awaited<ReturnType<typeof captureLibrary>>;
