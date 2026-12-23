import type { GalleryItemType } from '@repo/shared/common';
import { Prisma, type FindGalleryImagesRequest } from '@repo/shared/server';
import { Err } from './api-message';

export type GalleryRow = { id: string; type: GalleryItemType; date: Date; direct: boolean };

// Store the actual sort values. Looking the ID up again would move the boundary
// on a date edit and lose it completely on deletion.
export const galleryCursor = (row: GalleryRow) => `${+row.date}:${row.type}:${row.id}`;

function parseCursor(value?: string) {
  if (value === undefined) return;
  const match = /^(-?\d{1,15}):(photo|album):([\w-]+)$/.exec(value);
  if (!match) throw Err.BadRequest('api.commonErrorBadRequest');
  const date = new Date(Number(match[1]));
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) throw Err.BadRequest('api.commonErrorBadRequest');
  return { date: date.toISOString(), type: match[2], id: match[3] };
}

export const albumDescendants = (parent: string, groupId: string) => Prisma.sql`
  WITH RECURSIVE descendants AS (
    SELECT id FROM "Album" WHERE "parentId" = ${parent} AND "groupId" = ${groupId} AND "deletedAt" IS NULL
    UNION
    SELECT a.id FROM "Album" a JOIN descendants d ON a."parentId" = d.id
    WHERE a."groupId" = ${groupId} AND a."deletedAt" IS NULL
  )`;

// Seek each permitted group independently so other groups cannot make a sparse
// feed scan through their rows. Only the winning page needs full media or covers.
export function galleryPageQuery(query: FindGalleryImagesRequest, groups: string[], limit?: number) {
  const pageLimit = limit ? Prisma.sql`LIMIT ${limit}` : Prisma.empty;
  const cursor = parseCursor(query.cursor);
  const mode = query.trash ? 'photos-only' : (query.viewMode ?? 'photos-only');
  const parent = query.trash ? null : query.parentAlbumId;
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
    const visible = query.trash
      ? Prisma.sql`"deletedAt" IS NOT NULL`
      : Prisma.sql`"deletedAt" IS NULL AND EXISTS (
          SELECT 1 FROM "MediaFile" f WHERE f."mediaId" = m.id AND f.available
        )`;
    sources.push(Prisma.sql`(
      SELECT id COLLATE "C", 'photo' AS type, "capturedAt" AS date, ${direct} AS direct
      FROM "Media" m WHERE "groupId" = g.gid AND ${visible} ${scope} ${ids}
        ${seek(Prisma.sql`"capturedAt"`, 'photo')}
      ${limit ? Prisma.sql`ORDER BY date DESC, id COLLATE "C" DESC ${pageLimit}` : Prisma.empty}
    )`);
  }
  if (mode === 'photos-and-albums' || mode === 'albums-only') {
    const date = Prisma.sql`COALESCE("capturedAt", "createdAt")`;
    // Include the fixed parent in ORDER BY so PostgreSQL can use the same
    // ordered index scan for root albums (IS NULL) and specific parents.
    const level = parent ? Prisma.sql`"parentId" = ${parent}` : Prisma.sql`"parentId" IS NULL`;
    sources.push(Prisma.sql`(
      SELECT id COLLATE "C", 'album' AS type, ${date} AS date, false AS direct
      FROM "Album" WHERE "groupId" = g.gid AND "deletedAt" IS NULL AND ${level} ${ids}
        ${seek(date, 'album')}
      ${limit ? Prisma.sql`ORDER BY "parentId" DESC, date DESC, id COLLATE "C" DESC ${pageLimit}` : Prisma.empty}
    )`);
  }

  const tree = parent && mode !== 'albums-only' ? albumDescendants(parent, groups[0]) : Prisma.empty;
  const from = Prisma.sql`FROM unnest(ARRAY[${Prisma.join(groups)}]::text[]) AS g(gid)
    CROSS JOIN LATERAL (${Prisma.join(sources, ' UNION ALL ')}) page`;
  // The exact same membership predicates apply to the index and direct ID reads.
  // Only a mixed phone feed needs original byte counts. Keep them aligned
  // with IDs even for albums and incomplete bundles without a main file.
  if (!limit) {
    // The cursor uses C ordering, but MediaFile.mediaId is indexed with the database default.
    const sizes = query.includeMainSizes
      ? Prisma.sql`, array_agg(CASE WHEN type = 'photo' THEN (
          SELECT f.size::float8 FROM "MediaFile" f
          WHERE f."mediaId" = page.id COLLATE "default" AND f.role = 'main' AND f.available LIMIT 1
        ) END) AS "mainSizes"`
      : Prisma.empty;
    return Prisma.sql`${tree}
    SELECT gid AS "groupId", type, array_agg(id) AS ids,
      array_agg((extract(epoch from date) * 1000)::float8) AS dates ${sizes}
    ${from} GROUP BY gid, type`;
  }
  return Prisma.sql`${tree}
    SELECT page.* ${from}
    ORDER BY date DESC, id COLLATE "C" DESC, type COLLATE "C" DESC
    ${pageLimit}`;
}
