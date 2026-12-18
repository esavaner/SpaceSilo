import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { numberedFilename, transferChunkSize, type GalleryArchiveEntry } from '@repo/shared/common';
// Use the worker-free entry point. Newer builds with dynamic codec imports fail to parse in Hermes.
import { ZipWriter } from '@zip.js/zip.js/index-native.cjs';
import type { SelectedSource } from '../components/gallery/gallery-sources';
import type { DownloadTarget } from '../hooks/useDownload';
import { LocalMessageError } from '../i18n/translate';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

// Keep the flat names of Gallery ZIPs. Never interpret a server-provided name as a path.
function entryName(name: string, names: Set<string>) {
  if (!name || /[\\/:\0]/.test(name) || /^[. ]+$/.test(name)) throw new Error('Invalid archive name');
  let candidate = name;
  for (let i = 1; names.has(candidate.normalize().toLowerCase()); i++) candidate = numberedFilename(name, i);
  names.add(candidate.normalize().toLowerCase());
  return candidate;
}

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
    const { serverId, baseUrl, accountId, groupId } = items[0];
    const server = servers.find(({ id }) => id === serverId);
    const request = { groupId, items: [...new Set(items.map((item) => item.id))] };
    const files = () => {
      if (!server || !accountId || server.client.account?.id !== accountId || server.baseUrl !== baseUrl) {
        throw new LocalMessageError('gallery.archive.failed', { source: label });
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
          throw new LocalMessageError('gallery.archive.failed', { source: label });
        }
      },
    };
  }

  return {
    ...archive,
    async write(output: WritableStream<Uint8Array>, signal: AbortSignal) {
      const names = new Set<string>();
      const zip = new ZipWriter(output, { level: 0, useWebWorkers: false, signal });
      for (const { label, request, files } of sources) {
        const { groupId, items } = request;
        if (signal.aborted) throw signal.reason;
        try {
          const manifest = await files().archiveOriginals(request, signal);
          const byId = new Map(manifest.map((entry) => [entry.mediaId, entry]));
          if (manifest.length !== items.length) throw new Error('Incomplete manifest');
          for (const mediaId of items) {
            const entry = byId.get(mediaId);
            if (!entry || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error('Invalid entry');
            const name = entryName(entry.name, names);
            const read = (offset: number) =>
              files().readArchiveChunk({ groupId, mediaId, fileId: entry.fileId, offset }, signal);
            // Serialize entries to keep the ZIP writer from buffering concurrent inputs.
            const reader = { readable: originalStream(entry, read, signal), size: entry.size };
            await zip.add(name, reader, {
              lastModDate: entry.modifiedAt ? new Date(entry.modifiedAt) : undefined,
            });
          }
        } catch (error) {
          if (error instanceof LocalMessageError) throw error;
          throw new LocalMessageError('gallery.archive.failed', { source: label });
        }
      }
      if (signal.aborted) throw signal.reason;
      await zip.close();
    },
  };
}
