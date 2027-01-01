import { isNonNegativeSafeInteger, isRecord, isSha256 } from '@repo/shared/common';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { invalidCopy } from './api-message';
import { manifestLines, snapshotPath, validEntry } from './backup-manifest';
import { mediaFileVersion } from './media-assets';
import { parseNote, maxNoteBytes } from './backup-restore';
import { assertValidShelfId } from './shelf-path';

export const recoverySections = [
  'users',
  'removedAuthors',
  'shelves',
  'memberships',
  'media',
  'components',
  'albums',
  'albumMembers',
] as const;
type Section = (typeof recoverySections)[number];
export type RecoverySummary = { ownerId: string; counts: Record<Section, number>; sha256: string };

function check(condition: unknown): asserts condition {
  if (!condition) throw invalidCopy();
}

const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const nullable = (value: unknown) => value === null || typeof value === 'string';
const date = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const flag = (value: unknown) => typeof value === 'boolean';
const shape = {
  users: {
    id: text,
    email: text,
    name: nullable,
    color: nullable,
    role: (v: unknown) => v === 'owner' || v === 'admin' || v === 'user',
    disabled: flag,
  },
  removedAuthors: { id: text },
  shelves: { id: text, name: text, color: nullable, personal: flag, ownerId: text },
  memberships: { shelfId: text, userId: text, access: (v: unknown) => v === 'read' || v === 'edit' || v === 'admin' },
  media: {
    id: text,
    shelfId: text,
    ownerId: text,
    path: text,
    hash: isSha256,
    capturedAt: date,
    createdAt: date,
    captureDateEdited: flag,
  },
  components: {
    id: text,
    mediaId: text,
    path: text,
    hash: isSha256,
    size: isNonNegativeSafeInteger,
    role: text,
    originalName: text,
    modifiedAt: (v: unknown) => v === null || date(v),
  },
  albums: {
    id: text,
    shelfId: text,
    ownerId: text,
    parentId: nullable,
    name: text,
    capturedAt: (v: unknown) => v === null || date(v),
    createdAt: date,
    updatedAt: date,
  },
  albumMembers: { albumId: text, mediaId: text, shelfId: text, path: text, hash: isSha256 },
};

export async function exportVersion(directory: string) {
  const version = async (name: string) => {
    const stat = await lstat(join(directory, name), { bigint: true });
    check(stat.isFile());
    return mediaFileVersion(stat);
  };
  return { manifest: await version('manifest.ndjson'), recovery: await version('recovery.ndjson') };
}

// Reconstruct only the keys needed for validation in a disposable SQLite
// database. A peer can supply rows, never SQL or a database file.
export async function* verifyRecovery(
  directory: string,
  capturedAt: string,
  expected: string,
  manifestSha256: string,
  signal?: AbortSignal,
  notePath = (path: string) => snapshotPath(directory, path)
): AsyncGenerator<void, RecoverySummary, AbortSignal | undefined> {
  // Return signed progress before the peer deadline. Resume on the same
  // stream and scratch database with the next request's cancellation signal.
  let until = Date.now() + 30_000;
  using db = new DatabaseSync('');
  db.exec(`
    PRAGMA journal_mode=OFF;
    CREATE TABLE authors(id TEXT PRIMARY KEY, active INTEGER);
    CREATE TABLE shelves(id TEXT PRIMARY KEY, owner TEXT REFERENCES authors);
    CREATE TABLE memberships(shelf TEXT REFERENCES shelves, user TEXT REFERENCES authors, PRIMARY KEY(shelf,user));
    CREATE TABLE media(id TEXT PRIMARY KEY, shelf TEXT REFERENCES shelves, owner TEXT REFERENCES authors, path TEXT UNIQUE, hash TEXT);
    CREATE TABLE components(id TEXT PRIMARY KEY, media TEXT REFERENCES media, path TEXT UNIQUE, hash TEXT, size INTEGER, main INTEGER, verified INTEGER DEFAULT 0);
    CREATE INDEX byMedia ON components(media);
    CREATE TABLE albums(id TEXT PRIMARY KEY, shelf TEXT REFERENCES shelves, owner TEXT REFERENCES authors, parent TEXT);
    CREATE INDEX byParent ON albums(parent);
    CREATE TABLE members(album TEXT REFERENCES albums, media TEXT REFERENCES media, PRIMARY KEY(album,media));
    BEGIN`);
  const author = db.prepare('INSERT INTO authors VALUES (?,?)');
  const shelf = db.prepare('INSERT INTO shelves VALUES (?,?)');
  const grant = db.prepare('INSERT INTO memberships VALUES (?,?)');
  const media = db.prepare('INSERT INTO media VALUES (?,?,?,?,?)');
  const component = db.prepare('INSERT INTO components(id,media,path,hash,size,main) VALUES (?,?,?,?,?,?)');
  const album = db.prepare('INSERT INTO albums VALUES (?,?,?,?)');
  const member = db.prepare(`INSERT INTO members SELECT a.id,m.id FROM albums a, media m
    WHERE a.id=? AND m.id=? AND a.shelf=m.shelf AND m.shelf=? AND m.path=? AND m.hash=?`);
  const counts = {} as Record<Section, number>;
  let section: Section | undefined;
  let next = 0;
  let ownerId: string | undefined;
  const digest = createHash('sha256');
  for await (const line of manifestLines(join(directory, 'recovery.ndjson'))) {
    if (Date.now() > until) {
      signal = yield;
      until = Date.now() + 30_000;
    }
    signal?.throwIfAborted();
    digest.update(line).update('\n');
    const row: unknown = JSON.parse(line);
    check(isRecord(row));
    if ('section' in row) {
      section = recoverySections[next++];
      check(section && row.section === section && Object.keys(row).length === 1);
      counts[section] = 0;
      continue;
    }
    check(section);
    const fields = Object.entries(shape[section]);
    check(fields.length === Object.keys(row).length && fields.every(([key, valid]) => valid(row[key])));
    counts[section]++;
    const { id, ownerId: owner, shelfId, path, hash, mediaId } = row as Record<string, string>;
    switch (section) {
      case 'users':
        if (row.role === 'owner') {
          check(!ownerId);
          ownerId = id;
        }
        author.run(id, 1);
        break;
      case 'removedAuthors':
        author.run(id, 0);
        break;
      case 'shelves':
        assertValidShelfId(id);
        shelf.run(id, owner);
        break;
      case 'memberships':
        grant.run(shelfId, String(row.userId));
        break;
      case 'media':
        check(path.startsWith(shelfId + '/'));
        media.run(id, shelfId, owner, path, hash);
        break;
      case 'components':
        component.run(id, mediaId, path, hash, Number(row.size), Number(row.role === 'main'));
        break;
      case 'albums':
        album.run(id, shelfId, owner, row.parentId === null ? null : String(row.parentId));
        break;
      case 'albumMembers':
        check(member.run(String(row.albumId), mediaId, shelfId, path, hash).changes === 1);
        break;
    }
  }
  const sha256 = digest.digest('hex');
  check(sha256 === expected && ownerId && next === recoverySections.length);
  check(!db.prepare('SELECT 1 FROM memberships m JOIN authors a ON a.id=m.user WHERE NOT a.active LIMIT 1').get());
  // A cycle or orphan cannot be reached from a root on the same shelf.
  check(
    db
      .prepare(
        `WITH RECURSIVE tree(id,shelf) AS (
    SELECT id,shelf FROM albums WHERE parent IS NULL UNION ALL
    SELECT a.id,a.shelf FROM albums a JOIN tree t ON a.parent=t.id AND a.shelf=t.shelf
  ) SELECT count(*) n FROM tree`
      )
      .get()?.n === counts.albums
  );
  check(
    !db
      .prepare(
        `SELECT 1 FROM media m LEFT JOIN components c ON c.media=m.id AND c.main
    GROUP BY m.id HAVING count(c.id)<>1 OR c.path<>m.path OR c.hash<>m.hash LIMIT 1`
      )
      .get()
  );
  check(
    !db
      .prepare(
        `SELECT 1 FROM components c JOIN media m ON m.id=c.media
    WHERE substr(c.path,1,length(m.shelf)+1)<>m.shelf||'/' LIMIT 1`
      )
      .get()
  );
  const knownShelf = db.prepare('SELECT 1 FROM shelves WHERE id=?');
  const knownAuthor = db.prepare('SELECT 1 FROM authors WHERE id=?');
  const verified = db.prepare('UPDATE components SET verified=1 WHERE path=? AND size=? AND hash=?');
  const manifestHash = createHash('sha256');
  let notes = 0;
  let noteCount: unknown;
  for await (const line of manifestLines(join(directory, 'manifest.ndjson'))) {
    if (Date.now() > until) {
      signal = yield;
      until = Date.now() + 30_000;
    }
    signal?.throwIfAborted();
    manifestHash.update(line).update('\n');
    const entry: unknown = JSON.parse(line);
    check(validEntry(entry));
    const [category, shelfId] = entry.path.split('/');
    if (category !== 'notes' && shelfId) check(knownShelf.get(shelfId));
    if (!entry.sha256) continue;
    if (category === 'photos') verified.run(entry.path.slice(7), entry.size, entry.sha256);
    if (category !== 'notes') continue;
    check(entry.size <= maxNoteBytes);
    const content = await readFile(notePath(entry.path), 'utf8');
    if (entry.path === 'notes/manifest.json') {
      const manifest: unknown = JSON.parse(content);
      check(isRecord(manifest) && manifest.exportedAt === capturedAt);
      noteCount = manifest.noteCount;
    } else {
      const note = parseNote(content, entry.path);
      check(knownShelf.get(note.shelfId) && knownAuthor.get(note.ownerId));
      notes++;
    }
  }
  check(
    manifestHash.digest('hex') === manifestSha256 &&
      notes === noteCount &&
      !db.prepare('SELECT 1 FROM components WHERE NOT verified LIMIT 1').get()
  );
  return { ownerId, counts, sha256 };
}
