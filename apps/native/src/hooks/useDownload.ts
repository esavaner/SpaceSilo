import { getFileMimeType, type DownloadArchiveRequest, type DownloadFileRequest } from '@repo/shared/common';
import { Icon } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';
import type { CoreApiClient } from '../api/core.client';
import { LocalMessageError, tApiErr } from '../i18n/translate';

export type ViewerFile = {
  name: string;
  mimeType: string;
  download: () => Promise<Response>;
  localUri?: string;
  resolveLocalUri?: () => Promise<string | null>;
  archive?: boolean;
};

export function fileDownload(
  client: CoreApiClient,
  dto: DownloadFileRequest,
  file: { name: string; mimeType?: string }
): ViewerFile {
  return {
    name: file.name,
    mimeType: file.mimeType ?? getFileMimeType(file.name),
    download: () => client.files.download(dto),
  };
}

export function archiveDownload(client: CoreApiClient, dto: DownloadArchiveRequest, folderName?: string): ViewerFile {
  return {
    name: (folderName ?? (dto.source === 'gallery' ? 'photos' : 'files')) + '.zip',
    mimeType: 'application/zip',
    archive: true,
    download: () => client.files.archive(dto),
  };
}

const safeFileName = (name: string) => {
  const sanitized = [...name.replace(/[<>:"/\\|?*]/g, '_')]
    .map((character) => (character.charCodeAt(0) < 32 ? '_' : character))
    .join('');
  return sanitized && !/^\.+$/.test(sanitized) ? sanitized : 'download';
};

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

async function downloadWeb(target: ViewerFile) {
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
    const response = await target.download();
    if (!response.body) throw new LocalMessageError('viewer.downloadFailed');
    await response.body.pipeTo(await handle.createWritable());
    return true;
  }
  const blob = await (await target.download()).blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFileName(target.name);
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

async function nativeFile(target: ViewerFile) {
  if (target.localUri && Platform.OS === 'ios') {
    const uri = target.resolveLocalUri ? await target.resolveLocalUri() : target.localUri;
    if (!uri?.startsWith('file://')) throw new LocalMessageError('viewer.downloadFailed');
    return uri;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Directory, File, Paths } = require('expo-file-system') as typeof import('expo-file-system');
  // A share target may still be reading a previous file with the same name.
  const directory = new Directory(Paths.cache, 'downloads', String(Date.now()));
  directory.create({ intermediates: true });
  const file = new File(directory, safeFileName(target.name));
  try {
    if (target.localUri) {
      // Android media-library content URIs must be copied into the sharing provider's cache.
      await new File(target.localUri).copy(file);
    } else {
      const response = await target.download();
      if (!response.body) throw new LocalMessageError('viewer.downloadFailed');
      file.create();
      await response.body.pipeTo(file.writableStream());
    }
    return file.uri;
  } catch (error) {
    directory.delete();
    throw error;
  }
}

export function useDownload() {
  const { t } = useTranslation();
  const web = Platform.OS === 'web';
  const mutation = useMutation({
    // Device photos can be shared offline. Server requests should fail visibly instead of queuing.
    networkMode: 'always',
    mutationFn: async (target: ViewerFile) => {
      if (web) {
        if (await downloadWeb(target)) toast.success(t('viewer.downloaded', { name: target.name }));
        return;
      }
      // Keep native modules lazy without invoking Metro's async development-bundle loader.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Sharing = require('expo-sharing') as typeof import('expo-sharing');
      if (!(await Sharing.isAvailableAsync())) throw new LocalMessageError('viewer.noSharing');
      await Sharing.shareAsync(await nativeFile(target), {
        mimeType: target.mimeType,
        dialogTitle: t('saveShare'),
      });
    },
    onError: (error) => {
      const message = tApiErr(t, error, 'viewer.downloadFailed');
      // The Gallery viewer opens in a native Modal above the app's toast host.
      if (web) toast.error(message);
      else Alert.alert(t('saveShare'), message);
    },
  });
  return {
    mutate: mutation.mutate,
    isPending: mutation.isPending,
    DownloadIcon: web ? Icon.Download : Icon.Share,
    fileLabel: web ? t('download') : t('saveShare'),
    zipLabel: web ? t('downloadZip') : t('saveShareZip'),
  };
}
