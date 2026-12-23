import { createContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useRequiredContext } from '../hooks/useRequiredContext';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import {
  isRecord,
  numberedFilename,
  uniqueIds,
  type FileUploadCheckResponse,
  type UploadConflict,
} from '@repo/shared/common';
import { ApiError, type UploadRequestOptions } from '@/api/_client';
import type { FileUploadSource } from '@/api/core.client';
import { LocalMessageError, tApiErr } from '@/i18n/translate';
import { useServerContext } from '@/providers/ServerProvider';
import { useUploadCollision } from '@/hooks/useUploadCollision';
import { groupUploadBatches, isUploadFinished } from '@/utils/upload-summary';
import { notifyUpload } from '../lib/upload-notification';
import { createId } from '@/utils/common';

type FileUploadStatus =
  'queued' | 'checking' | 'collision' | 'uploading' | 'uploaded' | 'skipped' | 'failed' | 'canceled';

type FileUploadTarget = {
  serverId: string;
  groupId: string;
  kind: 'file' | 'gallery';
  path?: string;
  albumId?: string;
};

export type FileUploadItem = {
  id: string;
  batchId: string;
  accountId: string;
  source: FileUploadSource;
  target: FileUploadTarget;
  name: string;
  size?: number;
  progress: number;
  status: FileUploadStatus;
  error?: string;
  warning?: string;
  pendingPhotoId?: string;
};

const isActive = (item: FileUploadItem) => !!item.pendingPhotoId || !isUploadFinished(item.status);
const ALBUM_BATCH_SIZE = 100;

export type FileUploadCollision = FileUploadCheckResponse & {
  id: string;
  name: string;
  kind: 'file' | 'gallery';
};

function useFileUploadQueue() {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const queryClient = useQueryClient();
  const [items, setItems] = useState<FileUploadItem[]>([]);
  const { collision, requestCollision, resolveCollision } = useUploadCollision<FileUploadCollision>();
  const itemsRef = useRef(items);
  const active = useRef<{ id: string; controller: AbortController } | null>(null);
  const notifiedBatches = useRef(new Set<string>());

  const updateItems = (update: (current: FileUploadItem[]) => FileUploadItem[]) => {
    const next = update(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
  };

  const updateItem = (id: string, patch: Partial<FileUploadItem>) => {
    updateItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const chooseConflict = async (item: FileUploadItem, result: FileUploadCheckResponse) => {
    updateItem(item.id, { status: 'collision' });
    const action = await requestCollision({ ...result, id: item.id, name: item.name, kind: item.target.kind });
    if (action === 'cancel') {
      updateItem(item.id, { status: 'canceled', error: undefined });
    } else if (action === 'skip') {
      updateItem(item.id, { status: 'skipped', progress: 100, error: undefined });
    } else {
      return item.target.kind === 'gallery' ? 'rename' : action;
    }
  };

  const getClient = (item: FileUploadItem) => {
    const server = serversRef.current.find((candidate) => candidate.id === item.target.serverId);
    if (!server || server.client.account?.id !== item.accountId) throw new LocalMessageError('uploads.noTarget');
    return server.client;
  };

  const uploadItem = async (item: FileUploadItem, signal: AbortSignal) => {
    const { id, source, name, target } = item;
    const { groupId, albumId } = target;
    const gallery = target.kind === 'gallery';
    const check = { groupId, name, newPath: target.path ?? '' };
    const options: UploadRequestOptions = {
      signal,
      onProgress: ({ loaded, total }) => {
        if (signal.aborted || total <= 0) return;
        updateItem(id, { progress: Math.max(1, Math.min(99, Math.round((loaded / total) * 100))) });
      },
    };
    let conflict: UploadConflict | undefined;
    if (!gallery) {
      updateItem(id, { status: 'checking', progress: 0, error: undefined });
      const result = await getClient(item).files.checkUpload(check, signal);
      if (signal.aborted) return;
      if (result.collision) {
        conflict = await chooseConflict(item, result);
        if (!conflict) return;
      }
    }

    while (!signal.aborted) {
      const client = getClient(item);
      updateItem(id, { status: 'uploading', progress: 0, error: undefined, warning: undefined });
      try {
        if (gallery) {
          const photo = await client.photo.uploadFile(groupId, source, name, options, conflict);
          updateItem(id, { status: 'uploaded', progress: 100, pendingPhotoId: albumId ? photo.id : undefined });
        } else {
          const result = await client.files.createFile({ ...check, conflict }, source, name, options);
          updateItem(id, { name: result.file.name, status: result.skipped ? 'skipped' : 'uploaded', progress: 100 });
        }
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        const latest = gallery
          ? { collision: true, canReplace: false, suggestedName: numberedFilename(name, 1) }
          : await getClient(item).files.checkUpload(check, signal);
        if (signal.aborted) return;
        conflict = await chooseConflict(item, latest);
        if (!conflict) return;
      }
    }
  };

  const placeUploads = async (item: FileUploadItem, albumId: string) => {
    const pending = itemsRef.current.flatMap((entry) =>
      entry.batchId === item.batchId && entry.pendingPhotoId ? [entry.pendingPhotoId] : []
    );
    if (!pending.length) return;
    let placed = new Set<string>();
    let warning = t('gallery.upload.placeFailed');
    try {
      const result = await getClient(item).album.addPhotos(albumId, { photoIds: uniqueIds(pending) });
      placed = new Set(result.photoIds);
    } catch (error) {
      warning = tApiErr(t, error, 'gallery.upload.placeFailed');
    }
    updateItems((current) =>
      current.map((entry) =>
        entry.batchId === item.batchId && entry.pendingPhotoId
          ? { ...entry, warning: placed.has(entry.pendingPhotoId) ? undefined : warning, pendingPhotoId: undefined }
          : entry
      )
    );
  };

  const drainQueue = async () => {
    if (active.current) return;
    let chunkSize = 0;
    while (true) {
      const next = itemsRef.current.find((item) => item.status === 'queued');
      if (!next) return;
      const controller = new AbortController();
      active.current = { id: next.id, controller };
      try {
        await uploadItem(next, controller.signal);
      } catch (error) {
        const aborted = isRecord(error) && (error.name === 'AbortError' || error.name === 'CanceledError');
        updateItem(
          next.id,
          controller.signal.aborted || aborted
            ? { status: 'canceled', error: undefined }
            : { status: 'failed', error: tApiErr(t, error, 'uploads.failed') }
        );
      } finally {
        // Commit bounded chunks during long runs, including the last partial chunk on cancellation.
        if (next.target.albumId) {
          chunkSize++;
          if (
            chunkSize >= ALBUM_BATCH_SIZE ||
            itemsRef.current.find((item) => item.status === 'queued')?.batchId !== next.batchId
          ) {
            chunkSize = 0;
            await placeUploads(next, next.target.albumId);
          }
        }
        active.current = null;
      }
    }
  };

  const startUploads = (files: FileUploadSource[], target: FileUploadTarget) => {
    if (files.length === 0) return;
    const accountId = serversRef.current.find((server) => server.id === target.serverId)?.client.account?.id;
    if (!accountId) {
      toast.error('uploadTargetMissing', t('uploads.noTarget'));
      return;
    }
    const batchId = createId();
    const hasPreviousActive = itemsRef.current.some(isActive);
    const orderedFiles =
      target.kind === 'gallery'
        ? [...files].sort(
            (left, right) =>
              Number(/\.(?:xmp|json|aae)$/i.test(left.name)) - Number(/\.(?:xmp|json|aae)$/i.test(right.name))
          )
        : files;
    const next = orderedFiles.map<FileUploadItem>((source) => ({
      id: createId(),
      batchId,
      accountId,
      source,
      target,
      name: source.name,
      size: source.size,
      progress: 0,
      status: 'queued',
    }));
    updateItems((current) => (hasPreviousActive ? [...current, ...next] : next));
    toast.info('uploadStarted', t('uploads.started', { count: files.length }));
    void drainQueue();
  };

  const abortItem = (id: string) => {
    if (active.current?.id === id) active.current.controller.abort();
    resolveCollision(id, 'cancel');
  };

  const cancelItem = (id: string) => {
    abortItem(id);
    updateItem(id, { status: 'canceled', error: undefined });
  };

  const cancelRemaining = () => {
    for (const item of itemsRef.current) {
      if (!isUploadFinished(item.status)) abortItem(item.id);
    }
    updateItems((current) =>
      current.map((item) => (isUploadFinished(item.status) ? item : { ...item, status: 'canceled', error: undefined }))
    );
  };

  const retryItem = (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || (item.status !== 'failed' && item.status !== 'canceled')) return;
    notifiedBatches.current.delete(item.batchId);
    updateItem(id, { status: 'queued', progress: 0, error: undefined });
    void drainQueue();
  };

  useEffect(() => {
    const batches = groupUploadBatches(items);

    batches.forEach((batch, batchId) => {
      if (notifiedBatches.current.has(batchId) || batch.some(isActive)) return;
      notifiedBatches.current.add(batchId);
      const { serverId, kind } = batch[0].target;
      if (batch.some((item) => item.status === 'uploaded')) {
        const resources =
          kind === 'gallery' ? ['server-gallery-stats'] : ['files', 'file-search', 'server-file-storage'];
        for (const resource of resources) void queryClient.invalidateQueries({ queryKey: [resource, serverId] });
      }
      if (kind === 'gallery') {
        for (const resource of ['gallery', 'albums', 'album-search'])
          void queryClient.invalidateQueries({ queryKey: [resource, serverId] });
      }
      const server = serversRef.current.find((candidate) => candidate.id === serverId);
      notifyUpload(t, queryClient, server, kind === 'file' ? 'files' : 'gallery', batch);
    });
  }, [items, queryClient, t]);

  useEffect(() => () => active.current?.controller.abort(), []);

  const hasActiveUploads = items.some(isActive);

  return {
    items,
    collision,
    hasActiveUploads,
    startUploads,
    cancelItem,
    cancelRemaining,
    retryItem,
    resolveCollision,
  };
}

const FileUploadContext = createContext<ReturnType<typeof useFileUploadQueue> | null>(null);
export const useFileUpload = () => useRequiredContext(FileUploadContext, 'FileUploadProvider');

export function FileUploadProvider({ children }: PropsWithChildren) {
  const value = useFileUploadQueue();
  return <FileUploadContext value={value}>{children}</FileUploadContext>;
}
