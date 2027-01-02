import { backupSettings } from '@repo/shared/common';
import { expect, it, vi } from 'vitest';
import {
  backupPairs,
  createPair,
  deletionWarning,
  finishPair,
  pendingEdit,
  runningBackupServerIds,
  snapshotAccess,
  transferStatus,
  unlinkPair,
} from '@/utils/backup-pairs';

function fixture() {
  const server = (id) => ({
    id,
    label: id,
    baseUrl: `https://${id}.example.test`,
    client: { backups: { createOutgoing: vi.fn(), createIncoming: vi.fn(), update: vi.fn(), remove: vi.fn() } },
  });
  const source = server('home');
  const destination = server('archive');
  const settings = backupSettings({ schedule: '0 2 * * *', copyPhotos: true, copyNotes: true });
  const endpoints = {
    sourceServerLabel: source.label,
    sourceServerBaseUrl: source.baseUrl,
    sourceServerKey: 'home.example.test',
    destinationServerLabel: destination.label,
    destinationServerBaseUrl: destination.baseUrl,
    destinationServerKey: 'archive.example.test',
  };
  const base = { ...settings, ...endpoints, pairId: 'approved', pending: true, unlinked: false };
  const outgoing = {
    ...base,
    direction: 'outgoing',
    serverId: source.id,
    id: 'source-record',
    publicKey: 'sender-key',
  };
  const incoming = {
    ...base,
    direction: 'incoming',
    serverId: destination.id,
    id: 'target-record',
    publicKey: 'receiver-key',
  };
  const sender = source.client.backups;
  const receiver = destination.client.backups;
  sender.createOutgoing.mockResolvedValue(outgoing);
  receiver.createIncoming.mockResolvedValue(incoming);
  return { source, destination, settings, endpoints, outgoing, incoming, sender, receiver };
}

it('leaves interrupted pairing pending and retries approval with the same pair ID and public keys', async () => {
  const { source, destination, settings, endpoints, outgoing, sender, receiver } = fixture();
  receiver.createIncoming.mockRejectedValueOnce(new Error('offline'));
  await expect(createPair(source, destination, settings)).rejects.toThrow('offline');
  expect(sender.createOutgoing).toHaveBeenCalledWith({ ...settings, ...endpoints });
  expect(sender.update).not.toHaveBeenCalled();
  await finishPair(source, destination, outgoing);
  expect(sender.createOutgoing).toHaveBeenCalledTimes(1);
  expect(receiver.createIncoming.mock.calls).toEqual(
    Array(2).fill([{ ...settings, ...endpoints, pairId: 'approved', publicKey: 'sender-key' }])
  );
  expect(sender.update).toHaveBeenCalledWith(outgoing.id, { publicKey: 'receiver-key' });
  expect(sender.remove).not.toHaveBeenCalled();
  expect(receiver.remove).not.toHaveBeenCalled();
});

it('sends a new allowance only in the receiver admin request', async () => {
  const { source, destination, sender, receiver, settings, endpoints } = fixture();
  await createPair(source, destination, settings, 64);
  expect(sender.createOutgoing).toHaveBeenCalledExactlyOnceWith({ ...settings, ...endpoints });
  expect(receiver.createIncoming).toHaveBeenCalledWith(expect.objectContaining({ allowanceMiB: 64 }));
  expect(sender.update).toHaveBeenCalledWith('source-record', { publicKey: 'receiver-key' });
});

it('browses and deletes locally on the destination and restores through the source record', () => {
  const { source, destination, outgoing, incoming } = fixture();
  const pair = { source, destination, outgoing, incoming };
  const restoreFrom = { server: source, id: outgoing.id };
  expect(snapshotAccess(pair, true)).toEqual({ server: destination, backup: incoming, restoreFrom });
  outgoing.running = true;
  expect(snapshotAccess({ source, outgoing }, true)).toEqual({ server: source, backup: outgoing, restoreFrom });
  expect(snapshotAccess({ destination, incoming }, false)).toEqual({ server: destination, backup: incoming });
  incoming.unlinked = true;
  expect(snapshotAccess(pair, true)).toEqual({ server: destination, backup: incoming });
  expect(snapshotAccess({ source, outgoing }, false)).toBeUndefined();
});

it('distinguishes preparation, transfer, waiting, interruption and stalls', () => {
  expect(transferStatus({ running: true })).toBe('preparing');
  expect(transferStatus({ running: true, totalBytes: 123 })).toBe('running');
  expect(transferStatus({ running: true, waiting: true })).toBe('waiting');
  expect(transferStatus({ lastError: 'api.backup.peer' })).toBe('interrupted');
  expect(transferStatus({ lastError: 'api.backup.timeout' })).toBe('stalled');
  expect(transferStatus({})).toBeUndefined();
});

it('warns for the newest, last and newest healthy copies even with damaged entries', () => {
  const unknown = { id: null, damage: 'identifier' };
  const damaged = { id: 'later', damage: 'manifest' };
  const recent = { id: 'newest' };
  const old = { id: 'older' };
  expect(deletionWarning([unknown, recent, old], recent.id)).toBe('newest');
  expect(deletionWarning([recent, old], old.id)).toBeUndefined();
  expect(deletionWarning([unknown, old], old.id)).toBe('last');
  expect(deletionWarning([damaged, recent, old], recent.id)).toBe('newestHealthy');
});

it('matches only the configured receiver and leaves unrelated and unlinked copies visible', async () => {
  const { source, destination, outgoing, incoming, receiver, sender } = fixture();
  const other = { ...incoming, sourceServerBaseUrl: 'https://other.example.test', pairId: 'another', unlinked: true };
  const impostor = { ...incoming, serverId: 'unrelated', id: 'wrong-target' };
  const rows = backupPairs([source, destination], [impostor, outgoing, incoming, other]);
  expect(rows).toHaveLength(3);
  expect(rows[0].incoming).toEqual(incoming);
  expect(rows[2].incoming).toEqual(other);
  sender.remove.mockRejectedValueOnce(new Error('offline'));
  expect(await unlinkPair(rows[0])).toBe(false);
  expect(receiver.remove).toHaveBeenCalledWith(incoming.id);
  expect(await unlinkPair(rows[0])).toBe(true);
  expect(backupPairs([destination], [other])).toEqual([{ destination, incoming: other }]);
});

it('offers review if the receiver approved a change but the source lost the confirmation', () => {
  const pair = fixture();
  pair.incoming.pending = false;
  pair.outgoing.pending = false;
  expect(pendingEdit(pair)).toBe(false);
  pair.incoming.copyFiles = true;
  expect(pendingEdit(pair)).toBe(true);
  pair.incoming.unlinked = true;
  expect(pendingEdit(pair)).toBe(false);
});

it('polls both sides of running pairs once and leaves unrelated backups alone', () => {
  const { source, destination, outgoing, incoming } = fixture();
  const idle = { ...destination, id: 'idle', baseUrl: 'https://idle.example.test' };
  const pairs = backupPairs(
    [source, destination, idle],
    [
      { ...outgoing, running: true },
      { ...outgoing, pairId: 'other', running: true },
      incoming,
      { ...incoming, serverId: idle.id },
    ]
  );
  expect([...runningBackupServerIds(pairs)]).toEqual(['home', 'archive']);
  expect([...runningBackupServerIds([{ destination: idle, incoming: { ...incoming, running: true } }])]).toEqual([
    'idle',
  ]);
  expect([...runningBackupServerIds([{ source, destination, outgoing, incoming }])]).toEqual([]);
  expect([...runningBackupServerIds([{ source, outgoing: { ...outgoing, cleanupPending: true } }])]).toEqual(['home']);
  expect([...runningBackupServerIds([{ destination, incoming: { ...incoming, cleanupPending: true } }])]).toEqual([
    'archive',
  ]);
});
