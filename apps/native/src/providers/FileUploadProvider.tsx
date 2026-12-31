import { fileResources, galleryLists, galleryResources, invalidateServerQueries } from '@/utils/list-state';
import { useEffect, useRef, useState } from 'react';
import { createProvider } from '../hooks/useRequiredContext';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import {
  appendToGroup,
  getMediaFileStem,
  isRawImage,
  isRawPair,
  isRecord,
  isSupportedImage,
  mediaStemKey,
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
import { groupUploadBatches, isUploadFinished, onProgressChange } from '@/utils/upload-summary';
import { notifyUpload } from '../lib/upload-notification';
import { createId, findAccountServer } from '@/utils/common';

type FileUploadStatus =
  'queued' | 'checking' | 'collision' | 'uploading' | 'uploaded' | 'skipped' | 'failed' | 'canceled';

type FileUploadTarget = {
  serverId: string;
  shelfId: string;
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
  rawName?: string;
  pairedPhotoId?: string;
};

const isActive = (item: FileUploadItem) => !!item.pendingPhotoId || !isUploadFinished(item.status);
const canRetry = (item: FileUploadItem) => item.status === 'failed' || item.status === 'canceled';
const ALBUM_BATCH_SIZE = 100;

// Keep companions and potential "Keep both" destinations in selection order.
function uploadKey({ name, target }: FileUploadItem) {
  const key = target.kind === 'gallery' ? mediaStemKey(name) : name.toLowerCase();
  return key.normalize().replace(/(?: \(\d+\))+(?=\.[^.]*$|$)/, '');
}

function galleryUploadOrder(name: string) {
  if (/\.(?:xmp|json|aae)$/i.test(name)) return 2;
  return isRawImage(name) ? 1 : 0;
}

function prepareGalleryUploads(batch: FileUploadItem[]) {
  batch.sort((left, right) => galleryUploadOrder(left.name) - galleryUploadOrder(right.name));
  const images = new Map<string, FileUploadItem[]>();
  for (const item of batch) {
    if (isSupportedImage(item.name)) appendToGroup(images, mediaStemKey(item.name), item);
  }
  // Only link unambiguous pairs in this selection. The processed photo goes first.
  for (const [photo, raw, extra] of images.values()) {
    if (!raw || extra || !isRawPair(photo.name, raw.name)) continue;
    photo.rawName = raw.name;
    raw.pairedPhotoId = photo.id;
  }
}

export type FileUploadCollision = FileUploadCheckResponse & {
  id: string;
  name: string;
  kind: 'file' | 'gallery';
  rawName?: string;
};

function useFileUploadQueue() {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const queryClient = useQueryClient();
  const [items, setItems] = useState<FileUploadItem[]>([]);
  const { collision, requestCollision, resolveCollision, finishBatch } = useUploadCollision<FileUploadCollision>();
  const itemsRef = useRef(items);
  const positions = useRef(new Map<string, number>());
  const active = useRef<Map<string, AbortController> | null>(null);
  const notifiedBatches = useRef(new Set<string>());

  const updateItems = (next: FileUploadItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };

  const updateItem = (id: string, patch: Partial<FileUploadItem>) => {
    const index = positions.current.get(id);
    if (index === undefined) return;
    const next = itemsRef.current.slice();
    next[index] = { ...next[index], ...patch };
    updateItems(next);
  };

  const chooseConflict = async (item: FileUploadItem, result: FileUploadCheckResponse, signal: AbortSignal) => {
    updateItem(item.id, { status: 'collision' });
    const action = await requestCollision({
      ...result,
      id: item.id,
      batchId: item.batchId,
      name: item.name,
      kind: item.target.kind,
      rawName: item.rawName,
    });
    if (signal.aborted) return;
    if (action === 'cancel') {
      updateItem(item.id, { status: 'canceled', error: undefined });
    } else if (action === 'skip') {
      updateItem(item.id, { status: 'skipped', progress: 100, error: undefined });
    } else {
      return item.target.kind === 'gallery' ? 'rename' : action;
    }
  };

  const getClient = (item: FileUploadItem) => {
    const server = findAccountServer(serversRef.current, { serverId: item.target.serverId, accountId: item.accountId });
    if (!server) throw new LocalMessageError('uploads.noTarget');
    return server.client;
  };

  const uploadItem = async (item: FileUploadItem, signal: AbortSignal, earlier: Promise<void>[]) => {
    const { id, source, target } = item;
    if (item.pairedPhotoId) {
      const photo = itemsRef.current.find((entry) => entry.id === item.pairedPhotoId);
      // Never attach a RAW to the older photo if Keep both failed or was canceled.
      if (photo?.status !== 'uploaded') {
        updateItem(id, photo?.status === 'skipped' ? { status: 'skipped', progress: 100 } : { status: 'canceled' });
        return;
      }
      if (photo.name !== photo.source.name) {
        const name = getMediaFileStem(photo.name) + source.name.slice(getMediaFileStem(source.name).length);
        item = { ...item, name };
        updateItem(id, { name });
      }
    }
    const { name } = item;
    const { shelfId, albumId } = target;
    const gallery = target.kind === 'gallery';
    const check = { shelfId, name, newPath: target.path ?? '' };
    // Only one prompt may be open. Finish earlier decisions and their retries first.
    const resolveConflict = async (result: FileUploadCheckResponse) => {
      await Promise.all(earlier);
      if (!signal.aborted) return chooseConflict(item, result, signal);
    };
    let conflict: UploadConflict | undefined;
    if (!gallery) {
      updateItem(id, { status: 'checking', progress: 0, error: undefined });
      const result = await getClient(item).files.checkUpload(check, signal);
      if (signal.aborted) return;
      if (result.collision) {
        conflict = await resolveConflict(result);
        if (!conflict) return;
      }
    }

    while (!signal.aborted) {
      const client = getClient(item);
      const report = onProgressChange((progress) => updateItem(id, { progress }));
      const options: UploadRequestOptions = {
        signal,
        onProgress: ({ loaded, total }) => {
          if (signal.aborted || total <= 0) return;
          report(Math.max(1, Math.min(99, Math.round((loaded / total) * 100))));
        },
      };
      updateItem(id, { status: 'uploading', progress: 0, error: undefined, warning: undefined });
      try {
        if (gallery) {
          const photo = await client.photo.uploadFile(shelfId, source, name, options, conflict);
          updateItem(id, {
            name: conflict && photo.name ? photo.name : name,
            status: 'uploaded',
            progress: 100,
            pendingPhotoId: albumId ? photo.id : undefined,
          });
        } else {
          const result = await client.files.createFile({ ...check, conflict }, source, options);
          updateItem(id, { name: result.file.name, status: result.skipped ? 'skipped' : 'uploaded', progress: 100 });
        }
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        const key = error.responseBody?.message;
        const nameConflict = gallery
          ? key === 'api.photosUploadCollision'
          : key === 'api.filesUploadCollision' || key === 'api.filesUploadCannotReplaceFolder';
        if (!nameConflict) throw error;
        const latest = gallery
          ? { collision: true, canReplace: false, suggestedName: numberedFilename(name, 1) }
          : await getClient(item).files.checkUpload(check, signal);
        if (signal.aborted) return;
        conflict = await resolveConflict(latest);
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
    updateItems(
      itemsRef.current.map((entry) =>
        entry.batchId === item.batchId && entry.pendingPhotoId
          ? { ...entry, warning: placed.has(entry.pendingPhotoId) ? undefined : warning, pendingPhotoId: undefined }
          : entry
      )
    );
  };

  const drainQueue = async () => {
    if (active.current) return;
    const controllers = new Map<string, AbortController>();
    active.current = controllers;
    try {
      while (active.current) {
        const first = itemsRef.current.find((item) => item.status === 'queued');
        if (!first) return;
        const running = new Map<string, Promise<void>>();
        let remaining = first.target.albumId ? ALBUM_BATCH_SIZE : Infinity;
        const work = async () => {
          while (active.current && remaining) {
            const next = itemsRef.current.find(
              (item) => item.batchId === first.batchId && item.status === 'queued' && !running.has(uploadKey(item))
            );
            if (!next) return;
            remaining--;
            const key = uploadKey(next);
            const controller = new AbortController();
            controllers.set(next.id, controller);
            const done = uploadItem(next, controller.signal, [...running.values()]).catch((error) => {
              // Cancellation already updated the queue. A retry may be waiting for this slot.
              if (controller.signal.aborted) return;
              const aborted = isRecord(error) && (error.name === 'AbortError' || error.name === 'CanceledError');
              updateItem(
                next.id,
                aborted
                  ? { status: 'canceled', error: undefined }
                  : { status: 'failed', error: tApiErr(t, error, 'uploads.failed') }
              );
            });
            running.set(key, done);
            await done;
            running.delete(key);
            controllers.delete(next.id);
          }
        };
        await Promise.all(Array.from({ length: first.target.kind === 'gallery' ? 2 : 4 }, work));
        // Wait for this chunk to settle, including any successes before cancellation.
        if (first.target.albumId) await placeUploads(first, first.target.albumId);
      }
    } finally {
      active.current = null;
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
    const next = files.map<FileUploadItem>((source) => ({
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
    if (target.kind === 'gallery') prepareGalleryUploads(next);
    // Items retain their positions across progress, cancellation and retries.
    if (!hasPreviousActive) positions.current.clear();
    const offset = positions.current.size;
    next.forEach((item, index) => positions.current.set(item.id, offset + index));
    updateItems(hasPreviousActive ? [...itemsRef.current, ...next] : next);
    toast.info('uploadStarted', t('uploads.started', { count: files.length }));
    void drainQueue();
  };

  const abortItem = (id: string) => {
    active.current?.get(id)?.abort();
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
    updateItems(
      itemsRef.current.map((item) =>
        isUploadFinished(item.status) ? item : { ...item, status: 'canceled', error: undefined }
      )
    );
  };

  const retryItem = (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || !canRetry(item)) return;
    notifiedBatches.current.delete(item.batchId);
    const photoId = item.pairedPhotoId ?? id;
    updateItems(
      itemsRef.current.map((entry) =>
        (entry.id === photoId || entry.pairedPhotoId === photoId) && canRetry(entry)
          ? { ...entry, status: 'queued', progress: 0, error: undefined }
          : entry
      )
    );
    void drainQueue();
  };

  useEffect(() => {
    const batches = groupUploadBatches(items);

    batches.forEach((batch, batchId) => {
      if (notifiedBatches.current.has(batchId) || batch.some(isActive)) return;
      finishBatch(batchId);
      notifiedBatches.current.add(batchId);
      const { serverId, kind } = batch[0].target;
      const uploaded = batch.some((item) => item.status === 'uploaded');
      if (kind === 'gallery')
        invalidateServerQueries(queryClient, serverId, uploaded ? galleryResources : galleryLists);
      else if (uploaded) invalidateServerQueries(queryClient, serverId, fileResources);
      const server = serversRef.current.find((candidate) => candidate.id === serverId);
      notifyUpload(t, queryClient, server, kind === 'file' ? 'files' : 'gallery', batch);
    });
  }, [items, queryClient, t]);

  useEffect(
    () => () => {
      active.current?.forEach((controller) => controller.abort());
      active.current = null;
    },
    []
  );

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

export const [FileUploadProvider, useFileUpload] = createProvider('FileUploadProvider', useFileUploadQueue);
