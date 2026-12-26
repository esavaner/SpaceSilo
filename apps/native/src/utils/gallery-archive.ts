import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  isNonNegativeSafeInteger,
  createArchiveNamer,
  FILENAME_SEGMENT,
  transferChunkSize,
  type GalleryArchiveEntry,
} from '@repo/shared/common';
// Use the worker-free entry point. Newer builds with dynamic codec imports fail to parse in Hermes.
import { ZipWriter } from '@zip.js/zip.js/index-native.cjs';
import type { SelectedSource } from '../components/gallery/gallery-sources';
import type { DownloadTarget } from '../hooks/useDownload';
import { LocalMessageError } from '../i18n/translate';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

function originalStream(entry: GalleryArchiveEntry, read: (offset: number) => Promise<Response>, signal: AbortSignal) {
  const hash = sha256.create();
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal.aborted) throw signal.reason;
      const response = await read(offset);
      const expected = Math.min(transferChunkSize, entry.size - offset);
      if (response.headers.get('content-length') !== String(expected)) {
        await response.body?.cancel();
        throw new Error('Invalid chunk length');
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== expected || signal.aborted) throw new Error('Interrupted download');
      hash.update(bytes);
      offset += bytes.length;
      if (offset === entry.size && bytesToHex(hash.digest()) !== entry.sha256) throw new Error('Original changed');
      controller.enqueue(bytes);
      if (offset === entry.size) controller.close();
    },
  });
}

export function galleryArchive(selected: SelectedSource[], servers: ServerConnectionWithClient[]): DownloadTarget {
  const archive = { name: 'photos.zip', mimeType: 'application/zip', archive: true } as const;
  const sources = selected.map(({ items, label }) => {
    const { serverId, baseUrl, accountId, shelfId } = items[0];
    const server = servers.find(({ id }) => id === serverId);
    const request = { shelfId, items: [...new Set(items.map((item) => item.id))] };
    const files = () => {
      if (!server || !accountId || server.client.account?.id !== accountId || server.baseUrl !== baseUrl) {
        throw new LocalMessageError('downloads.archive.failed', { source: label });
      }
      return server.client.files;
    };
    return { label, request, files };
  });
  if (sources.length === 1) {
    const { label, request, files } = sources[0];
    return {
      ...archive,
      download: async (signal) => {
        try {
          return await files().archive({ ...request, source: 'gallery' }, signal);
        } catch {
          throw new LocalMessageError('downloads.archive.failed', { source: label });
        }
      },
    };
  }

  return {
    ...archive,
    async write(output: WritableStream<Uint8Array>, signal: AbortSignal) {
      const entryName = createArchiveNamer();
      const zip = new ZipWriter(output, { level: 0, useWebWorkers: false, signal });
      for (const { label, request, files } of sources) {
        const { shelfId, items } = request;
        if (signal.aborted) throw signal.reason;
        try {
          const manifest = await files().archiveOriginals(request, signal);
          const byId = new Map(manifest.map((entry) => [entry.mediaId, entry]));
          if (manifest.length !== items.length) throw new Error('Incomplete manifest');
          for (const mediaId of items) {
            const entry = byId.get(mediaId);
            if (!entry || !isNonNegativeSafeInteger(entry.size)) throw new Error('Invalid entry');
            // Never interpret a server-provided name as a path.
            if (typeof entry.name !== 'string' || !FILENAME_SEGMENT.test(entry.name) || /^[. ]+$/.test(entry.name))
              throw new Error('Invalid archive name');
            const name = entryName(entry.name);
            const read = (offset: number) =>
              files().readArchiveChunk({ shelfId, mediaId, fileId: entry.fileId, offset }, signal);
            // Serialize entries to keep the ZIP writer from buffering concurrent inputs.
            const reader = { readable: originalStream(entry, read, signal), size: entry.size };
            await zip.add(name, reader, {
              lastModDate: entry.modifiedAt ? new Date(entry.modifiedAt) : undefined,
            });
          }
        } catch (error) {
          if (error instanceof LocalMessageError) throw error;
          throw new LocalMessageError('downloads.archive.failed', { source: label });
        }
      }
      if (signal.aborted) throw signal.reason;
      await zip.close();
    },
  };
}
