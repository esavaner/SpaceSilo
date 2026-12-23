import { backupSettings } from '@repo/shared/common';
import { expect, it, vi } from 'vitest';
import {
  backupPairs,
  createPair,
  finishPair,
  pendingEdit,
  runningBackupServerIds,
  unlinkPair,
  updatePair,
} from '../src/utils/backup-pairs';

function fixture() {
  const server = (id) => ({
    id,
    label: id,
    baseUrl: `https://${id}.example.test`,
    client: { backups: { createOutgoing: vi.fn(), createIncoming: vi.fn(), update: vi.fn(), remove: vi.fn() } },
  });
  const source = server('home');
  const destination = server('archive');
  const settings = {
    schedule: '0 2 * * *',
    active: true,
    copyPhotos: true,
    copyFiles: false,
    copyNotes: true,
    daily: 7,
    weekly: 4,
    monthly: 12,
  };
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

it('requires approval at the destination before applying scope, schedule or retention edits at the source', async () => {
  const pair = fixture();
  const { sender, receiver, outgoing, incoming } = pair;
  const next = { ...backupSettings(outgoing), active: false, weekly: 6 };
  receiver.update.mockRejectedValueOnce(new Error('offline'));
  await expect(updatePair(pair, next)).rejects.toThrow('offline');
  expect(sender.update).not.toHaveBeenCalled();
  await updatePair(pair, next);
  expect(receiver.update).toHaveBeenLastCalledWith(incoming.id, next);
  expect(sender.update).toHaveBeenCalledWith(outgoing.id, next);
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
});
