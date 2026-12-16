import type { TransferEntry } from '@repo/shared/common';
import { LocalMessageError } from '../i18n/translate';

type Relay = {
  prepare: (entry: TransferEntry) => Promise<{ offset: number }>;
  read: (entry: TransferEntry, offset: number) => Promise<Blob>;
  write: (entry: TransferEntry, offset: number, bytes: Blob) => Promise<{ offset: number }>;
  progress: (percent: number) => void;
  signal: AbortSignal;
};

// Only one chunk lives on the client at a time. Item-specific snapshot,
// verification and cleanup rules stay outside the relay.
export async function relayEntries(entries: TransferEntry[], relay: Relay) {
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  let done = 0;
  let previous = -1;
  const report = (completed: number) => {
    const value = Math.floor(100 * (total ? done / total : completed / entries.length));
    if (previous !== value) relay.progress(value);
    previous = value;
  };
  const check = () => {
    if (relay.signal.aborted) throw new LocalMessageError('transfers.status.canceled');
  };
  const invalid = () => new LocalMessageError('api.file.verificationFailed');
  for (const [index, entry] of entries.entries()) {
    check();
    let { offset } = await relay.prepare(entry);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.size) throw invalid();
    done += offset;
    report(index + 1);
    while (offset < entry.size) {
      check();
      const bytes = await relay.read(entry, offset);
      try {
        check();
        if (!bytes.size || offset + bytes.size > entry.size) throw invalid();
        const result = await relay.write(entry, offset, bytes);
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
  check();
}
