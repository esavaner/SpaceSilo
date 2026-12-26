import { isNonNegativeSafeInteger, totalFileSize, type TransferEntry, type TransferReceipt } from '@repo/shared/common';
import { ApiError } from '../api/_client';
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

export const invalidTransfer = () => new LocalMessageError('api.file.verificationFailed');

export function checkTransferReceipt(receipt: TransferReceipt, digest: string) {
  if (!receipt?.filePath || !receipt.signature || receipt.digest !== digest) throw invalidTransfer();
}

type Relay = {
  id: string;
  destination: Pick<Endpoint, 'prepare' | 'write'>;
  read: (path: string, offset: number) => Promise<Blob>;
  signal: AbortSignal;
  update: UpdateTransfer;
};

// Keep one relay per item across retries. A lost commit reply can be replayed.
// Only stage bytes again if verification failed before the copy was confirmed.
export class TransferRelay {
  private state: 'pending' | 'staged' | 'copied' = 'pending';

  // Only one chunk lives on the client at a time.
  async stage(entries: TransferEntry[], { id, destination, read, signal, update }: Relay) {
    if (this.state !== 'pending') return;
    update({ status: 'relaying' });
    const total = totalFileSize(entries);
    let done = 0;
    let previous = -1;
    const report = (completed: number) => {
      const value = Math.floor(100 * (total ? done / total : completed / entries.length));
      if (previous !== value) update({ progress: value });
      previous = value;
    };
    for (const [index, entry] of entries.entries()) {
      checkTransfer(signal);
      const { path, sha256, size } = entry;
      let { offset } = await destination.prepare({ id, path, sha256, size }, signal);
      if (!isNonNegativeSafeInteger(offset) || offset > size) throw invalidTransfer();
      done += offset;
      report(index + 1);
      while (offset < size) {
        checkTransfer(signal);
        const bytes = await read(path, offset);
        try {
          checkTransfer(signal);
          if (!bytes.size || offset + bytes.size > size) throw invalidTransfer();
          const result = await destination.write({ id, path, offset }, bytes, signal);
          if (result.offset !== offset + bytes.size) throw invalidTransfer();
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

    this.state = 'staged';
  }

  onCommitError = (error: unknown): never => {
    if (
      this.state === 'staged' &&
      error instanceof ApiError &&
      error.responseBody?.message === 'api.file.verificationFailed'
    )
      this.state = 'pending';
    throw error;
  };

  async finish(
    source: Pick<Endpoint, 'complete'>,
    receipt: TransferReceipt,
    moveTicket: string | undefined,
    signal: AbortSignal,
    update: UpdateTransfer
  ) {
    this.state = 'copied';
    update({ filePath: receipt.filePath, progress: 100, status: moveTicket ? 'cleaning' : 'copied' });
    if (!moveTicket) return;
    checkTransfer(signal);
    const result = await source.complete({ ticket: moveTicket, signature: receipt.signature }, signal);
    if (!result.moved) throw invalidTransfer();
    update({ status: 'moved' });
  }
}
