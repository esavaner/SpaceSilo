import { getFileMimeType, type FileLookupRequest } from '@repo/shared/common';
import { Icon } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import type { CoreApiClient } from '../api/core.client';
import { LocalMessageError, tApiErr } from '../i18n/translate';
import { downloadStream } from '../utils/download-stream';

export type ViewerFile = {
  name: string;
  mimeType: string;
  download: (signal: AbortSignal) => Promise<Response>;
  localUri?: string;
  resolveLocalUri?: () => Promise<string | null>;
  archive?: boolean;
};

type StreamArchive = {
  name: string;
  mimeType: 'application/zip';
  archive: true;
  write: (output: WritableStream<Uint8Array>, signal: AbortSignal) => Promise<void>;
  localUri?: never;
};

export type DownloadTarget = ViewerFile | StreamArchive;

export function fileDownload(
  client: CoreApiClient,
  dto: FileLookupRequest,
  file: { name: string; mimeType?: string; isDirectory?: boolean }
): ViewerFile {
  if (file.isDirectory) return archiveDownload(client, dto.shelfId, [dto.fileUri], file.name);
  return {
    name: file.name,
    mimeType: file.mimeType ?? getFileMimeType(file.name),
    download: () => client.files.download(dto),
  };
}

export function archiveDownload(client: CoreApiClient, shelfId: string, items: string[], name = 'files'): ViewerFile {
  return {
    name: name + '.zip',
    mimeType: 'application/zip',
    archive: true,
    download: () => client.files.archive({ shelfId, source: 'files', items }),
  };
}

const safeFileName = (name: string) => {
  const sanitized = [...name.replace(/[<>:"/\\|?*]/g, '_')]
    .map((character) => (character.charCodeAt(0) < 32 ? '_' : character))
    .join('');
  return sanitized && !/^\.+$/.test(sanitized) ? sanitized : 'download';
};

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

async function writeDownload(target: DownloadTarget, output: WritableStream<Uint8Array>, signal: AbortSignal) {
  try {
    if ('write' in target) return await target.write(output, signal);
    const { body } = await target.download(signal);
    if (!body) throw new LocalMessageError('viewer.downloadFailed');
    await body.pipeTo(output, { signal });
  } catch (error) {
    await output.abort(error).catch(() => {});
    throw error;
  }
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFileName(name);
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function saveWebArchive(target: StreamArchive, signal: AbortSignal) {
  // Browsers without a picker can still stage the entire ZIP on disk before offering it.
  const root = await navigator.storage?.getDirectory?.().catch(() => undefined);
  if (root) {
    const name = crypto.randomUUID() + '.zip';
    const file = await root.getFileHandle(name, { create: true });
    const cleanup = () => root.removeEntry(name).catch(() => {});
    try {
      if (file.createWritable) {
        await writeDownload(target, await file.createWritable(), signal);
        const blob = await file.getFile();
        if (signal.aborted) return cleanup();
        saveBlob(blob, target.name);
        // Give the browser time to open the file behind the object URL.
        const remove = () => {
          window.removeEventListener('pagehide', remove);
          void cleanup();
        };
        window.addEventListener('pagehide', remove, { once: true });
        setTimeout(remove, 60_000);
        return;
      }
    } catch (error) {
      await cleanup();
      throw error;
    }
    await cleanup();
  }
  // Plain HTTP on a LAN may have neither disk API. Bound the in-memory fallback.
  let bytes = 0;
  const parts: BlobPart[] = [];
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      bytes += chunk.length;
      if (bytes > 128 * 1024 * 1024) throw new LocalMessageError('downloads.archive.browserLimit');
      parts.push(new Uint8Array(chunk));
    },
  });
  await writeDownload(target, output, signal);
  if (!signal.aborted) saveBlob(new Blob(parts, { type: target.mimeType }), target.name);
}

async function downloadWeb(target: DownloadTarget, signal: AbortSignal) {
  // Stream ZIPs directly to disk where the browser supports the File System Access API.
  const browser = window as Window & { showSaveFilePicker?: SavePicker };
  if (target.archive && browser.showSaveFilePicker) {
    let handle: FileSystemFileHandle;
    try {
      handle = await browser.showSaveFilePicker({ suggestedName: safeFileName(target.name) });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return false;
      throw error;
    }
    await writeDownload(target, await handle.createWritable(), signal);
    return true;
  }
  if ('write' in target) await saveWebArchive(target, signal);
  else {
    const blob = await (await target.download(signal)).blob();
    if (!signal.aborted) saveBlob(blob, target.name);
  }
  return true;
}

async function nativeFile(target: DownloadTarget, signal: AbortSignal) {
  if (target.localUri && Platform.OS === 'ios') {
    const uri = target.resolveLocalUri ? await target.resolveLocalUri() : target.localUri;
    if (!uri?.startsWith('file://')) throw new LocalMessageError('viewer.downloadFailed');
    return { uri };
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Directory, File, FileMode, Paths } = require('expo-file-system') as typeof import('expo-file-system');
  // A share target may still be reading a previous file with the same name.
  const directory = new Directory(Paths.cache, 'downloads', String(Date.now()));
  directory.create({ intermediates: true });
  const file = new File(directory, safeFileName(target.name));
  try {
    if (target.localUri) {
      // Android media-library content URIs must be copied into the sharing provider's cache.
      await new File(target.localUri).copy(file);
    } else {
      file.create();
      const handle = file.open(FileMode.WriteOnly);
      try {
        await writeDownload(
          target,
          downloadStream((bytes) => handle.writeBytes(bytes)),
          signal
        );
      } finally {
        handle.close();
      }
    }
    return { uri: file.uri, cleanup: () => directory.delete() };
  } catch (error) {
    directory.delete();
    throw error;
  }
}

export function useDownload() {
  const { t } = useTranslation();
  const web = Platform.OS === 'web';
  const active = useRef<AbortController | null>(null);
  const cancel = useCallback(() => active.current?.abort(), []);
  const mutation = useMutation({
    // Device photos can be shared offline. Server requests should fail visibly instead of queuing.
    networkMode: 'always',
    mutationFn: async (target: DownloadTarget) => {
      const controller = new AbortController();
      const { signal } = controller;
      active.current = controller;
      try {
        if (web) {
          if ((await downloadWeb(target, signal)) && !signal.aborted)
            toast.success('downloadFinished', t('viewer.downloaded', { name: target.name }));
          return;
        }
        // Keep native modules lazy without invoking Metro's async development-bundle loader.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const Sharing = require('expo-sharing') as typeof import('expo-sharing');
        if (!(await Sharing.isAvailableAsync())) throw new LocalMessageError('viewer.noSharing');
        const file = await nativeFile(target, signal);
        if (signal.aborted) return file.cleanup?.();
        try {
          await Sharing.shareAsync(file.uri, { mimeType: target.mimeType, dialogTitle: t('downloads.saveShare') });
        } catch (error) {
          file.cleanup?.();
          throw error;
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        // Stop any outstanding input when the destination fails.
        controller.abort();
        if (active.current === controller) active.current = null;
      }
    },
    onError: (error) => {
      const message = tApiErr(t, error, 'viewer.downloadFailed');
      // The Gallery viewer opens in a native Modal above the app's toast host.
      if (web) toast.error('downloadFailed', message);
      else Alert.alert(t('downloads.saveShare'), message);
    },
  });
  return {
    cancel,
    mutate: mutation.mutate,
    isPending: mutation.isPending,
    DownloadIcon: web ? Icon.Download : Icon.Share,
    fileLabel: web ? t('download') : t('downloads.saveShare'),
    zipLabel: web ? t('downloads.zip') : t('downloads.saveShareZip'),
  };
}
