import {
  backupSettings,
  normalizeServerUrl,
  sanitizeServerKey,
  type BackupResponse,
  type BackupSettings,
  type BackupSnapshot,
} from '@repo/shared/common';
import type { ServerConnectionWithClient as Server } from '../providers/ServerProvider';

type RecordOnServer = BackupResponse & { serverId: string };

export type BackupPair = {
  source?: Server;
  destination?: Server;
  outgoing?: RecordOnServer;
  incoming?: RecordOnServer;
};

// Browse locally when possible. Only the source can restore, and only the
// destination can issue a revision for destructive actions.
export function snapshotAccess({ source, destination, incoming, outgoing }: BackupPair, ready: boolean) {
  const restoreFrom =
    ready && source && outgoing && !incoming?.unlinked ? { server: source, id: outgoing.id } : undefined;
  if (incoming && destination) return { server: destination, backup: incoming, restoreFrom };
  if (restoreFrom && outgoing) return { server: restoreFrom.server, backup: outgoing, restoreFrom };
}

export function transferStatus(backup: BackupResponse) {
  if (backup.waiting) return 'waiting';
  if (backup.running) return backup.totalBytes == null ? 'preparing' : 'running';
  if (backup.lastError === 'api.backup.timeout') return 'stalled';
  if (backup.lastError === 'api.backup.interrupted' || backup.lastError === 'api.backup.peer') return 'interrupted';
}

export function deletionWarning(snapshots: BackupSnapshot[], id: string) {
  const dated = snapshots.filter((item) => item.id);
  if (dated[0]?.id === id) return dated.length === 1 ? 'last' : 'newest';
  if (dated.find((item) => !item.damage)?.id === id) return 'newestHealthy';
}

export function runningBackupServerIds(pairs: BackupPair[]) {
  const ids = new Set<string>();
  for (const { outgoing, incoming, source, destination } of pairs) {
    if (incoming?.frozen) continue;
    if (!outgoing?.running && !incoming?.running && !(incoming ?? outgoing)?.cleanupPending) continue;
    if (source) ids.add(source.id);
    if (destination) ids.add(destination.id);
  }
  return ids;
}

// A confirmation can reach the receiver even if the source never gets its response.
export function pendingEdit({ outgoing, incoming }: BackupPair) {
  if (!incoming || incoming.unlinked || !outgoing || outgoing.pending) return false;
  return incoming.pending || JSON.stringify(backupSettings(incoming)) !== JSON.stringify(backupSettings(outgoing));
}

// A pair ID alone is not enough to send admin commands to another connection.
export function backupPairs(servers: Server[], records: RecordOnServer[]): BackupPair[] {
  const incoming = new Map(
    records.filter((item) => item.direction === 'incoming').map((item) => [`${item.serverId}:${item.pairId}`, item])
  );
  const serverFor = (item: RecordOnServer) => servers.find((server) => server.id === item.serverId);
  const pairs: BackupPair[] = [];
  for (const outgoing of records) {
    if (outgoing.direction !== 'outgoing') continue;
    const source = serverFor(outgoing);
    const destination =
      source && normalizeServerUrl(source.baseUrl) === outgoing.sourceServerBaseUrl
        ? servers.find(
            (server) => server !== source && normalizeServerUrl(server.baseUrl) === outgoing.destinationServerBaseUrl
          )
        : undefined;
    const key = `${destination?.id}:${outgoing.pairId}`;
    const record = destination && incoming.get(key);
    if (
      record &&
      record.sourceServerBaseUrl === outgoing.sourceServerBaseUrl &&
      record.destinationServerBaseUrl === outgoing.destinationServerBaseUrl
    ) {
      incoming.delete(key);
      pairs.push({ source, destination, outgoing, incoming: record });
    } else {
      pairs.push({ source, destination, outgoing });
    }
  }
  for (const record of incoming.values()) pairs.push({ destination: serverFor(record), incoming: record });
  return pairs;
}

export async function finishPair(
  source: Server,
  destination: Server,
  outgoing: BackupResponse,
  allowanceMiB?: number | null
) {
  const incoming = await destination.client.backups.createIncoming({
    allowanceMiB,
    ...backupSettings(outgoing),
    sourceServerLabel: outgoing.sourceServerLabel,
    sourceServerBaseUrl: outgoing.sourceServerBaseUrl,
    sourceServerKey: outgoing.sourceServerKey,
    destinationServerLabel: outgoing.destinationServerLabel,
    destinationServerBaseUrl: outgoing.destinationServerBaseUrl,
    destinationServerKey: outgoing.destinationServerKey,
    pairId: outgoing.pairId,
    publicKey: outgoing.publicKey,
  });
  await source.client.backups.update(outgoing.id, { publicKey: incoming.publicKey });
}

export async function createPair(
  source: Server,
  destination: Server,
  settings: BackupSettings,
  allowanceMiB?: number | null
) {
  const outgoing = await source.client.backups.createOutgoing({
    ...settings,
    sourceServerLabel: source.label,
    sourceServerBaseUrl: source.baseUrl,
    sourceServerKey: sanitizeServerKey(new URL(source.baseUrl).host),
    destinationServerLabel: destination.label,
    destinationServerBaseUrl: destination.baseUrl,
    destinationServerKey: sanitizeServerKey(new URL(destination.baseUrl).host),
  });
  // Leave the source pending if either approval fails. Retrying never removes stored data.
  await finishPair(source, destination, outgoing, allowanceMiB);
}

export async function updatePair(pair: BackupPair, settings: BackupSettings) {
  const { source, destination, outgoing, incoming } = pair;
  if (!source || !destination || !outgoing || !incoming || incoming.unlinked) throw new Error();
  await destination.client.backups.update(incoming.id, settings);
  await source.client.backups.update(outgoing.id, settings);
}

export async function unlinkPair({ source, destination, outgoing, incoming }: BackupPair) {
  const requests = [];
  if (source && outgoing) requests.push(source.client.backups.remove(outgoing.id));
  if (destination && incoming && !incoming.unlinked) requests.push(destination.client.backups.remove(incoming.id));
  const results = await Promise.allSettled(requests);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure && results.every((result) => result.status === 'rejected')) throw failure.reason;
  return !failure && Boolean(source && outgoing && incoming);
}
