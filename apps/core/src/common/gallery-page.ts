import { galleryRowKey, isGalleryDate, type GalleryItemType } from '@repo/shared/common';
import { Prisma, type FindGalleryImagesRequest } from '@repo/shared/server';
import { Err } from './api-message';

export type GalleryRow = { id: string; type: GalleryItemType; date: Date; direct: boolean };

// Store the actual sort values. Looking the ID up again would move the boundary
// on a date edit and lose it completely on deletion.
export const galleryCursor = (row: GalleryRow) => `${+row.date}:${galleryRowKey(row.type, row.id)}`;

function parseCursor(value?: string) {
  if (value === undefined) return;
  const match = /^(-?\d{1,15}):(photo|album):([\w-]+)$/.exec(value);
  if (!match) throw Err.BadRequest('api.commonErrorBadRequest');
  const date = new Date(Number(match[1]));
  if (!isGalleryDate(date)) throw Err.BadRequest('api.commonErrorBadRequest');
  return { date: date.toISOString(), type: match[2], id: match[3] };
}

export const albumDescendants = (parent: string, shelfId: string) => Prisma.sql`
  WITH RECURSIVE descendants AS (
    SELECT id FROM "Album" WHERE "parentId" = ${parent} AND "shelfId" = ${shelfId} AND "deletedAt" IS NULL
    UNION
    SELECT a.id FROM "Album" a JOIN descendants d ON a."parentId" = d.id
    WHERE a."shelfId" = ${shelfId} AND a."deletedAt" IS NULL
  )`;

// Seek each permitted shelf independently so other shelves cannot make a sparse
// feed scan through their rows. Only the winning page needs full media or covers.
export function galleryPageQuery(query: FindGalleryImagesRequest, shelves: string[], limit?: number) {
  const pageLimit = limit ? Prisma.sql`LIMIT ${limit}` : Prisma.empty;
  const cursor = parseCursor(query.cursor);
  const { viewMode: mode = 'photos-only', parentAlbumId: parent } = query;
  const withSizes = !limit && query.includeMainSizes;
  const shelf = limit ? Prisma.sql`"shelfId" = s.shelf_id` : Prisma.sql`"shelfId" IN (${Prisma.join(shelves)})`;
  const ids = query.itemIds ? Prisma.sql`AND id IN (${Prisma.join(query.itemIds)})` : Prisma.empty;
  const seek = (date: Prisma.Sql, type: GalleryItemType) => {
    if (!cursor) return Prisma.empty;
    // Photos precede albums if even their IDs match.
    const operator = type === 'album' && cursor.type === 'photo' ? Prisma.sql`<=` : Prisma.sql`<`;
    return Prisma.sql`AND (${date}, id COLLATE "C") ${operator} (${cursor.date}::timestamp, ${cursor.id})`;
  };

  const sources: Prisma.Sql[] = [];
  if (mode !== 'albums-only') {
    const direct = parent
      ? Prisma.sql`EXISTS (SELECT 1 FROM "_AlbumToMedia" WHERE "A" = ${parent} AND "B" = m.id)`
      : Prisma.sql`false`;
    const descendant = Prisma.sql`EXISTS (
      SELECT 1 FROM "_AlbumToMedia" WHERE "B" = m.id AND "A" IN (SELECT id FROM descendants)
    )`;
    const unassigned = Prisma.sql`AND NOT EXISTS (SELECT 1 FROM "_AlbumToMedia" WHERE "B" = m.id)`;
    const scope = {
      'photos-only': parent ? Prisma.sql`AND (${direct} OR ${descendant})` : Prisma.empty,
      'photos-and-albums': parent ? Prisma.sql`AND ${direct} AND NOT ${descendant}` : unassigned,
      'photos-not-in-albums-only': parent ? Prisma.sql`AND false` : unassigned,
    }[mode];
    // Read visibility and main size together.
    const files = withSizes
      ? Prisma.sql`JOIN (
          SELECT "mediaId", path, size, role FROM "MediaFile" WHERE available
        ) f ON f."mediaId" = m.id`
      : Prisma.empty;
    const available = withSizes
      ? Prisma.empty
      : Prisma.sql`AND EXISTS (SELECT 1 FROM "MediaFile" f WHERE f."mediaId" = m.id AND f.available)`;
    sources.push(Prisma.sql`(
      SELECT "shelfId", id COLLATE "C", 'photo' AS type, "capturedAt" AS date, ${direct} AS direct
        ${withSizes ? Prisma.sql`, max(f.size) FILTER (WHERE f.role = 'main' AND f.path = m.path)::float8 AS "mainSize"` : Prisma.empty}
      FROM "Media" m ${files} WHERE ${shelf} AND "deletedAt" IS NULL ${available} ${scope} ${ids}
        ${seek(Prisma.sql`"capturedAt"`, 'photo')}
      ${withSizes ? Prisma.sql`GROUP BY m.id` : Prisma.empty}
      ${limit ? Prisma.sql`ORDER BY date DESC, id COLLATE "C" DESC ${pageLimit}` : Prisma.empty}
    )`);
  }
  if (mode === 'photos-and-albums' || mode === 'albums-only') {
    const date = Prisma.sql`COALESCE("capturedAt", "createdAt")`;
    // Include the fixed parent in ORDER BY so PostgreSQL can use the same
    // ordered index scan for root albums (IS NULL) and specific parents.
    const level = parent ? Prisma.sql`"parentId" = ${parent}` : Prisma.sql`"parentId" IS NULL`;
    sources.push(Prisma.sql`(
      SELECT "shelfId", id COLLATE "C", 'album' AS type, ${date} AS date, false AS direct
        ${withSizes ? Prisma.sql`, NULL::float8 AS "mainSize"` : Prisma.empty}
      FROM "Album" WHERE ${shelf} AND "deletedAt" IS NULL AND ${level} ${ids}
        ${seek(date, 'album')}
      ${limit ? Prisma.sql`ORDER BY "parentId" DESC, date DESC, id COLLATE "C" DESC ${pageLimit}` : Prisma.empty}
    )`);
  }

  const tree = parent && mode !== 'albums-only' ? albumDescendants(parent, shelves[0]) : Prisma.empty;
  const rows = Prisma.join(sources, ' UNION ALL ');
  // JSON avoids parsing large PostgreSQL arrays element by element in the driver.
  // Keep the arrays aligned even when a main file is missing.
  if (!limit) {
    return Prisma.sql`${tree}
    SELECT "shelfId", type, json_agg(id) AS ids,
      json_agg((extract(epoch from date) * 1000)::float8) AS dates
      ${withSizes ? Prisma.sql`, json_agg("mainSize") AS "mainSizes"` : Prisma.empty}
    FROM (${rows}) page GROUP BY "shelfId", type`;
  }
  return Prisma.sql`${tree}
    SELECT page.id, type, date, direct FROM unnest(ARRAY[${Prisma.join(shelves)}]::text[]) AS s(shelf_id)
    CROSS JOIN LATERAL (${rows}) page
    ORDER BY date DESC, id COLLATE "C" DESC, type COLLATE "C" DESC
    ${pageLimit}`;
}
