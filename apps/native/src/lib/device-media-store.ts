import type { DeviceMediaHashCheckResult, DeviceMediaResolvedStatus, GalleryImageResponse } from '@repo/shared/common';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';
import { openDeviceMediaDatabase } from './device-media-sqlite';
import { getAppDocumentFile } from './document-store';

export const supportsDeviceMediaStore = () => !Platform.isTV && (Platform.OS === 'android' || Platform.OS === 'ios');

let opening: Promise<SQLiteDatabase> | undefined;

async function openStore() {
  const db = await openDeviceMediaDatabase();
  try {
    await db.execAsync(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS hashes (
        key TEXT PRIMARY KEY NOT NULL, assetId TEXT NOT NULL, sha256 TEXT NOT NULL, writtenAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS hashes_asset ON hashes (assetId);
      CREATE TABLE IF NOT EXISTS statuses (
        serverId TEXT NOT NULL, accountId TEXT NOT NULL, assetId TEXT NOT NULL,
        version TEXT NOT NULL, observation TEXT, modificationTime REAL, status TEXT NOT NULL, mediaId TEXT, receiptId TEXT,
        groupId TEXT, contentVersion TEXT, movedTo TEXT, creationKey TEXT, placedAlbumIds TEXT NOT NULL, placementMappingIds TEXT NOT NULL, lastVerifiedAt INTEGER NOT NULL,
        PRIMARY KEY (serverId, accountId, assetId)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS statuses_matches ON statuses (serverId, accountId, mediaId)
        WHERE mediaId IS NOT NULL;
      CREATE TABLE IF NOT EXISTS upload_queue (id TEXT PRIMARY KEY NOT NULL, item TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_outcomes (
        run TEXT NOT NULL, key TEXT NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY (run, key)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sync_discovery (
        scope TEXT PRIMARY KEY NOT NULL, token TEXT NOT NULL, scannedAt INTEGER NOT NULL, members TEXT NOT NULL
      ) WITHOUT ROWID;
    `);
    const columns = () => db.getAllAsync<{ name: string }>('PRAGMA table_info(statuses)');
    const existing = await columns();
    for (const column of ['observation', 'creationKey', 'groupId', 'contentVersion', 'movedTo']) {
      if (existing.some(({ name }) => name === column)) continue;
      try {
        await db.execAsync(`ALTER TABLE statuses ADD COLUMN ${column} TEXT`);
      } catch (error) {
        // A foreground and headless runtime can open the same ledger concurrently.
        if (!(await columns()).some(({ name }) => name === column)) throw error;
      }
    }
    await db.execAsync(`CREATE INDEX IF NOT EXISTS statuses_moves ON statuses (serverId, accountId, movedTo->>'mediaId')
      WHERE movedTo IS NOT NULL`);
    for (const filename of [
      'device-media-hash-cache-v1.json',
      'device-media-status-cache-v1.json',
      'device-media-upload-queue-v1.json',
    ]) {
      try {
        const { file } = getAppDocumentFile(filename);
        if (file.exists) file.delete();
      } catch (error) {
        console.warn(`Failed to remove obsolete ${filename}`, error);
      }
    }
    return db;
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

const getStore = () => {
  if (!supportsDeviceMediaStore()) return null;
  return (opening ??= openStore().catch((error) => {
    opening = undefined;
    throw error;
  }));
};

// Keep one atomic snapshot per scope. Split the JSON into pages so no individual
// row returned through Android's CursorWindow has to hold the whole library.
export type DiscoveryMember = [
  assetId: string,
  version: string,
  sourceId: string,
  companionStem?: number,
  companionIds?: string[],
];

export async function readDiscoveryCheckpoint(scope: string) {
  const db = await getStore();
  const rows = await db?.getAllAsync<{ token: string; scannedAt: number; page: string }>(
    `SELECT token, scannedAt, CASE WHEN type = 'array' THEN value END AS page FROM sync_discovery,
       json_each(CASE WHEN json_valid(members) THEN members END) WHERE scope = ?`,
    scope
  );
  if (!rows?.length) return;
  const { token, scannedAt } = rows[0];
  const members: DiscoveryMember[] = [];
  for (const { page } of rows) {
    if (!page) return;
    const batch = JSON.parse(page) as DiscoveryMember[];
    if (
      batch.length > 100 ||
      !batch.every(
        (entry) =>
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string' &&
          typeof entry[2] === 'string' &&
          (entry[4] === undefined || (Array.isArray(entry[4]) && entry[4].every((id) => typeof id === 'string')))
      )
    )
      return;
    members.push(...batch);
  }
  return { token, scannedAt, members };
}

export async function writeDiscoveryCheckpoint(
  scope: string,
  token: string,
  scannedAt: number,
  members: DiscoveryMember[],
  expiresBefore: number
) {
  const db = await getStore();
  const pages = [];
  for (let i = 0; i < members.length; i += 100) pages.push(members.slice(i, i + 100));
  // Removed mappings will never revisit their checkpoints.
  await db?.runAsync('DELETE FROM sync_discovery WHERE scannedAt <= ?', expiresBefore);
  await db?.runAsync(
    'INSERT OR REPLACE INTO sync_discovery (scope, token, scannedAt, members) VALUES (?, ?, ?, ?)',
    scope,
    token,
    scannedAt,
    JSON.stringify(pages.length ? pages : [[]])
  );
}

export async function forgetDiscoveryCheckpoint(scope: string) {
  const db = await getStore();
  await db?.runAsync('DELETE FROM sync_discovery WHERE scope = ?', scope);
}

// A provider edit can preserve both file size and the (second-resolution)
// modification time. Don't let that old digest validate the new bytes.
export async function invalidateEditedComponents(serverId: string, accountId: string, ids: string[], owners: string[]) {
  if (!ids.length) return;
  const db = await getStore();
  await db?.runAsync('DELETE FROM hashes WHERE assetId IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  await db?.runAsync(
    'UPDATE statuses SET observation = NULL WHERE serverId = ? AND accountId = ? AND assetId IN (SELECT value FROM json_each(?))',
    serverId,
    accountId,
    JSON.stringify(owners)
  );
}

// Only one automatic profile can be active. Retain its latest run for resume and retries.
export async function readSyncOutcomes(run: string) {
  const db = await getStore();
  await db?.runAsync('DELETE FROM sync_outcomes WHERE run <> ?', run);
  return (
    (await db?.getAllAsync<{ key: string; outcome: string }>(
      'SELECT key, outcome FROM sync_outcomes WHERE run = ?',
      run
    )) ?? []
  );
}

export async function writeSyncOutcomes(run: string, changes: Map<string, string>) {
  const db = await getStore();
  await db?.runAsync(
    `INSERT OR REPLACE INTO sync_outcomes (run, key, outcome)
     SELECT ?, key, value FROM json_each(?)`,
    run,
    JSON.stringify(Object.fromEntries(changes))
  );
}

type HashRow = { key: string; assetId: string; sha256: string };

export async function readDeviceMediaHashes(assetIds: string[]) {
  const db = assetIds.length ? await getStore() : null;
  const rows = db
    ? await db.getAllAsync<HashRow>(
        'SELECT key, sha256 FROM hashes WHERE assetId IN (SELECT value FROM json_each(?))',
        JSON.stringify(assetIds)
      )
    : [];
  return new Map(rows.map(({ key, sha256 }) => [key, sha256]));
}

export async function writeDeviceMediaHashes(rows: HashRow[]) {
  const db = rows.length ? await getStore() : null;
  await db?.runAsync(
    `
    INSERT OR IGNORE INTO hashes (key, assetId, sha256, writtenAt)
    SELECT value->>'key', value->>'assetId', value->>'sha256', ? FROM json_each(?)
  `,
    Date.now(),
    JSON.stringify(rows)
  );
}

export type DeviceMediaStatusRow = {
  observation?: string | null;
  assetId: string;
  version: string;
  modificationTime: number | null;
  status: DeviceMediaResolvedStatus;
  mediaId?: string | null;
  groupId?: string | null;
  contentVersion?: string | null;
  movedTo?: DeviceMediaHashCheckResult['movedTo'];
  receiptId?: string | null;
  creationKey?: string | null;
  placedAlbumIds: string[];
  placementMappingIds: string[];
  lastVerifiedAt: number;
};

// A server page can arrive before the corresponding Camera Roll page. These
// rows only locate candidates. They never authorize a badge or a transfer.
export async function readGalleryCandidates(
  serverId: string,
  accountId: string,
  installationId: string,
  mediaIds: string[]
) {
  const db = mediaIds.length ? await getStore() : null;
  type Candidate = Pick<DeviceMediaStatusRow, 'assetId' | 'lastVerifiedAt' | 'status' | 'version'> & {
    mediaId: string;
    sourceId: string;
    movedGroupId: string | null;
    movedVersion: string | null;
  };
  const scope = `serverId = ? AND accountId = ? AND observation ->> 0 = ? AND observation ->> 2 = assetId`;
  const args = [serverId, accountId, installationId, JSON.stringify(mediaIds)];
  return (
    (await db?.getAllAsync<Candidate>(
      `SELECT assetId, mediaId, observation ->> 1 AS sourceId, status, lastVerifiedAt, version,
        NULL AS movedGroupId, NULL AS movedVersion FROM statuses
       WHERE ${scope} AND status = 'on-server' AND mediaId IN (SELECT value FROM json_each(?))
       UNION ALL
       SELECT assetId, movedTo->>'mediaId', observation ->> 1, status, lastVerifiedAt, version,
        movedTo->>'groupId', movedTo->>'contentVersion' FROM statuses
       WHERE ${scope} AND movedTo IS NOT NULL AND movedTo->>'mediaId' IN (SELECT value FROM json_each(?))`,
      ...args,
      ...args
    )) ?? []
  );
}

export async function readDeviceMediaStatuses(serverId: string, accountId: string, assetIds: string[]) {
  const db = assetIds.length ? await getStore() : null;
  const rows = await db?.getAllAsync<
    Omit<DeviceMediaStatusRow, 'placedAlbumIds' | 'placementMappingIds' | 'movedTo'> & {
      movedTo: string | null;
      placedAlbumIds: string;
      placementMappingIds: string;
    }
  >(
    `
    SELECT assetId, version, observation, modificationTime, status, mediaId, groupId, contentVersion, movedTo, receiptId, creationKey, placedAlbumIds, placementMappingIds, lastVerifiedAt
    FROM statuses WHERE serverId = ? AND accountId = ? AND assetId IN (SELECT value FROM json_each(?))
  `,
    serverId,
    accountId,
    JSON.stringify(assetIds)
  );
  return new Map(
    rows?.map((row) => [
      row.assetId,
      {
        ...row,
        movedTo: row.movedTo ? (JSON.parse(row.movedTo) as DeviceMediaStatusRow['movedTo']) : undefined,
        placedAlbumIds: JSON.parse(row.placedAlbumIds) as string[],
        placementMappingIds: JSON.parse(row.placementMappingIds) as string[],
      },
    ])
  );
}

// Only a returned photo can contradict a match. Absence from a filtered page
// says nothing about deletion. Only a complete group list proves loss of access.
export async function reconcileServerMedia(
  serverId: string,
  accountId: string,
  observedAt: number,
  evidence: { groups: string[] } | { items: GalleryImageResponse[]; trash?: boolean }
) {
  const photos = 'items' in evidence ? evidence.items.filter((item) => item.type === 'photo') : [];
  if ('items' in evidence && !photos.length) return [];
  const db = await getStore();
  const matches = `serverId = ? AND accountId = ? AND lastVerifiedAt <= ? AND observation IS NOT NULL`;
  const args = [serverId, accountId, observedAt];
  const page = JSON.stringify(photos.map(({ id, contentVersion, groupId }) => [id, contentVersion, groupId]));
  const query =
    'groups' in evidence
      ? {
          sql: `WHERE ${matches} AND ((groupId IS NOT NULL AND groupId NOT IN (SELECT value FROM json_each(?)))
            OR (movedTo IS NOT NULL AND movedTo->>'groupId' NOT IN (SELECT value FROM json_each(?))))`,
          params: [...args, JSON.stringify(evidence.groups), JSON.stringify(evidence.groups)],
        }
      : {
          // Start from this page and look up its media IDs. UPDATE FROM would
          // scan every status in the account against every photo on each page.
          sql: `WHERE (serverId, accountId, assetId) IN (
          SELECT serverId, accountId, assetId FROM json_each(?) AS photo
          CROSS JOIN statuses INDEXED BY statuses_matches
          WHERE ${matches} AND mediaId = (photo.value->>0)
            AND (contentVersion IS NOT (photo.value->>1) OR groupId IS NOT (photo.value->>2)
              OR (status = 'in-server-trash') <> ?)
          UNION ALL
          SELECT serverId, accountId, assetId FROM json_each(?) AS photo
          CROSS JOIN statuses INDEXED BY statuses_moves
          WHERE ${matches} AND movedTo IS NOT NULL AND movedTo->>'mediaId' = (photo.value->>0)
            AND (movedTo->>'contentVersion' IS NOT (photo.value->>1) OR movedTo->>'groupId' IS NOT (photo.value->>2) OR ?)
        )`,
          params: [page, ...args, evidence.trash ? 1 : 0, page, ...args, evidence.trash ? 1 : 0],
        };
  const rows = await db?.getAllAsync<{ assetId: string }>(
    `UPDATE statuses SET observation = NULL, lastVerifiedAt = ? ${query.sql} RETURNING assetId`,
    Date.now(),
    ...query.params
  );
  return rows?.map(({ assetId }) => assetId) ?? [];
}

// Keep receipts and placement evidence. Only matching photos need another check.
export async function invalidateDeviceMediaMatches(serverId: string, accountId: string, mediaIds: string[] | 'trash') {
  const db = await getStore();
  const ids = JSON.stringify(mediaIds === 'trash' ? [] : mediaIds);
  const rows = await db?.getAllAsync<{ assetId: string }>(
    `UPDATE statuses SET observation = NULL, lastVerifiedAt = ?
     WHERE serverId = ? AND accountId = ? AND
       (mediaId IN (SELECT value FROM json_each(?)) OR movedTo->>'mediaId' IN (SELECT value FROM json_each(?))
         OR (? AND (status = 'in-server-trash' OR movedTo IS NOT NULL)))
     RETURNING assetId`,
    Date.now(),
    serverId,
    accountId,
    ids,
    ids,
    mediaIds === 'trash' ? 1 : 0
  );
  return rows?.map(({ assetId }) => assetId) ?? [];
}

// A lost commit response makes an earlier negative answer uncertain. Never displace
// a concurrent success, a deletion marker or evidence for a different version.
export async function invalidateUnconfirmedUploads(
  serverId: string,
  accountId: string,
  versions: { assetId: string; version: string }[]
) {
  const db = versions.length ? await getStore() : null;
  const rows = await db?.getAllAsync<{ assetId: string }>(
    `UPDATE statuses SET observation = NULL, lastVerifiedAt = ?
     WHERE serverId = ? AND accountId = ? AND observation IS NOT NULL
       AND status IN ('local-only', 'partially-backed-up')
       AND (assetId, version) IN (SELECT value->>'assetId', value->>'version' FROM json_each(?))
     RETURNING assetId`,
    Date.now(),
    serverId,
    accountId,
    JSON.stringify(versions)
  );
  return rows?.map(({ assetId }) => assetId) ?? [];
}

export async function writeDeviceMediaStatuses(
  serverId: string,
  accountId: string,
  rows: DeviceMediaStatusRow[],
  fromCheck = false
) {
  const db = rows.length ? await getStore() : null;
  // A role-less legacy version can keep acknowledgements only after rechecking the same components and media.
  const sameVersion = `(statuses.version = excluded.version OR (
    excluded.status = 'on-server' AND statuses.mediaId = excluded.mediaId
    AND statuses.version = (excluded.version->'keys')
  ))`;
  await db?.runAsync(
    `
    INSERT INTO statuses (serverId, accountId, assetId, version, observation, modificationTime, status, mediaId, groupId, contentVersion, movedTo, receiptId, creationKey,
                          placedAlbumIds, placementMappingIds, lastVerifiedAt)
    SELECT ?, ?, value->>'assetId', value->>'version', value->>'observation', value->>'modificationTime', value->>'status',
           value->>'mediaId', value->>'groupId', value->>'contentVersion', value->>'movedTo', value->>'receiptId', value->>'creationKey', value->'placedAlbumIds', value->'placementMappingIds',
           value->>'lastVerifiedAt'
    FROM json_each(?) WHERE true
    ON CONFLICT (serverId, accountId, assetId) DO UPDATE SET
      version = excluded.version, observation = excluded.observation, modificationTime = excluded.modificationTime, status = excluded.status,
      mediaId = excluded.mediaId,
      groupId = excluded.groupId, contentVersion = excluded.contentVersion,
      movedTo = excluded.movedTo,
      creationKey = excluded.creationKey,
      receiptId = CASE WHEN excluded.status = 'on-server' AND ${sameVersion}
          AND statuses.mediaId = excluded.mediaId THEN coalesce(excluded.receiptId, statuses.receiptId)
        ELSE excluded.receiptId END,
      lastVerifiedAt = excluded.lastVerifiedAt,
      placedAlbumIds = CASE
        WHEN excluded.status = 'on-server' AND ${sameVersion}
          AND statuses.mediaId = excluded.mediaId THEN (
            SELECT json_group_array(value) FROM (
              SELECT value FROM json_each(statuses.placedAlbumIds)
              UNION SELECT value FROM json_each(excluded.placedAlbumIds)
            )
          )
        ELSE excluded.placedAlbumIds
      END,
      placementMappingIds = CASE
        WHEN ${sameVersion} THEN (
          SELECT json_group_array(value) FROM (
            SELECT value FROM json_each(statuses.placementMappingIds)
            UNION SELECT value FROM json_each(excluded.placementMappingIds)
          )
        )
        ELSE excluded.placementMappingIds
      END
    WHERE excluded.lastVerifiedAt >= statuses.lastVerifiedAt
      AND (? = 0 OR excluded.lastVerifiedAt > statuses.lastVerifiedAt OR statuses.status <> 'on-server'
           OR statuses.version <> excluded.version OR statuses.observation IS NOT excluded.observation)
  `,
    serverId,
    accountId,
    JSON.stringify(rows),
    fromCheck ? 1 : 0
  );
}

export async function writeDeviceMediaPlacements(
  serverId: string,
  accountId: string,
  rows: Array<{ assetId: string; version: string; mediaId: string }>,
  albumId: string,
  mappingKey: string
) {
  const db = rows.length ? await getStore() : null;
  await db?.runAsync(
    `
    UPDATE statuses
    SET placedAlbumIds = (
          SELECT json_group_array(value) FROM (
            SELECT value FROM json_each(statuses.placedAlbumIds)
            UNION SELECT ?
          )
        ),
        placementMappingIds = json_insert(placementMappingIds, '$[#]', ?)
    WHERE serverId = ? AND accountId = ? AND status = 'on-server'
      AND (assetId, version, mediaId) IN (
        SELECT value->>'assetId', value->>'version', value->>'mediaId' FROM json_each(?)
      )
      AND ? NOT IN (SELECT value FROM json_each(statuses.placementMappingIds))
  `,
    albumId,
    mappingKey,
    serverId,
    accountId,
    JSON.stringify(rows),
    mappingKey
  );
}

export async function readDeviceMediaUploadQueue<T>() {
  const db = await getStore();
  const rows = await db?.getAllAsync<{ item: string }>('SELECT item FROM upload_queue ORDER BY rowid');
  return rows?.map(({ item }) => JSON.parse(item) as T) ?? [];
}

export async function writeDeviceMediaUploadQueue<T extends { id: string; progress: number }>(
  changed: T[],
  removed: string[]
) {
  const db = changed.length || removed.length ? await getStore() : null;
  if (!db) return;
  if (changed.length) {
    await db.runAsync(
      `
      INSERT INTO upload_queue (id, item)
      SELECT value->>'id', value FROM json_each(?) WHERE true
      ON CONFLICT (id) DO UPDATE SET item = excluded.item
    `,
      JSON.stringify(changed, (key, value: unknown) => (key === 'progress' ? undefined : value))
    );
  }
  if (removed.length) {
    await db.runAsync('DELETE FROM upload_queue WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(removed));
  }
}
