import type { TransferEntry, TransferReceipt } from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import { LocalMessageError } from '../i18n/translate';

type TransferStatus =
  | 'queued'
  | 'checking'
  | 'collision'
  | 'relaying'
  | 'verifying'
  | 'cleaning'
  | 'local'
  | 'copied'
  | 'moved'
  | 'skipped'
  | 'failed'
  | 'canceled';

export type TransferProgress = {
  status: TransferStatus;
  progress: number;
  filePath?: string;
  error?: unknown;
};

type Endpoint = CoreApiClient['fileTransfer'];
export type UpdateTransfer = (patch: Partial<TransferProgress>) => void;

export function checkTransfer(signal: AbortSignal) {
  if (signal.aborted) throw new LocalMessageError('transfers.status.canceled');
}

type Relay = {
  id: string;
  destination: Pick<Endpoint, 'prepare' | 'write'>;
  read: (path: string, offset: number) => Promise<Blob>;
  signal: AbortSignal;
  update: UpdateTransfer;
};

// Only one chunk lives on the client at a time.
export async function relayEntries(entries: TransferEntry[], { id, destination, read, signal, update }: Relay) {
  update({ status: 'relaying' });
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  let done = 0;
  let previous = -1;
  const report = (completed: number) => {
    const value = Math.floor(100 * (total ? done / total : completed / entries.length));
    if (previous !== value) update({ progress: value });
    previous = value;
  };
  const invalid = () => new LocalMessageError('api.file.verificationFailed');
  for (const [index, entry] of entries.entries()) {
    checkTransfer(signal);
    const { path, sha256, size } = entry;
    let { offset } = await destination.prepare({ id, path, sha256, size }, signal);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw invalid();
    done += offset;
    report(index + 1);
    while (offset < size) {
      checkTransfer(signal);
      const bytes = await read(path, offset);
      try {
        checkTransfer(signal);
        if (!bytes.size || offset + bytes.size > size) throw invalid();
        const result = await destination.write({ id, path, offset }, bytes, signal);
        if (result.offset !== offset + bytes.size) throw invalid();
        offset = result.offset;
        done += bytes.size;
        report(index + 1);
      } finally {
        // React Native blobs can own native storage until explicitly closed.
        (bytes as Blob & { close?: () => void }).close?.();
      }
    }
  }
  checkTransfer(signal);
}

export async function finishTransfer(
  source: Pick<Endpoint, 'complete'>,
  receipt: TransferReceipt,
  moveTicket: string | undefined,
  signal: AbortSignal,
  update: UpdateTransfer
) {
  update({ filePath: receipt.filePath, progress: 100, status: moveTicket ? 'cleaning' : 'copied' });
  if (!moveTicket) return;
  checkTransfer(signal);
  const result = await source.complete({ ticket: moveTicket, signature: receipt.signature }, signal);
  if (!result.moved) throw new LocalMessageError('api.file.verificationFailed');
  update({ status: 'moved' });
}
