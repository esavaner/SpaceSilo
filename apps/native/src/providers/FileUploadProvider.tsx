import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@repo/shared/native/toast';
import type { FileUploadCheckResponse, UploadConflict } from '@repo/shared/common';
import { ApiError, type UploadRequestOptions } from '@/api/_client';
import type { FileUploadSource } from '@/api/core.client';
import { LocalMessageError, tApiErr } from '@/i18n/translate';
import { useServerContext } from '@/providers/ServerProvider';
import { useUploadCollision } from '@/hooks/useUploadCollision';
import { groupUploadBatches, isUploadFinished } from '@/utils/upload-summary';
import { notifyUpload } from '../lib/upload-notification';
import { createId } from '@/utils/common';

export type FileUploadStatus =
  'queued' | 'checking' | 'collision' | 'uploading' | 'uploaded' | 'skipped' | 'failed' | 'canceled';

export type FileUploadTarget = {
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
};

export type FileUploadCollision = FileUploadCheckResponse & {
  id: string;
  name: string;
  kind: 'file' | 'gallery';
};

type FileUploadContextType = {
  items: FileUploadItem[];
  collision: FileUploadCollision | null;
  hasActiveUploads: boolean;
  startUploads: (files: FileUploadSource[], target: FileUploadTarget) => void;
  cancelItem: (id: string) => void;
  cancelRemaining: () => void;
  retryItem: (id: string) => void;
  resolveCollision: (id: string, action: UploadConflict | 'cancel') => void;
};

const FileUploadContext = createContext<FileUploadContextType | undefined>(undefined);

const isAbortError = (error: unknown) =>
  error !== null &&
  typeof error === 'object' &&
  'name' in error &&
  (error.name === 'AbortError' || error.name === 'CanceledError');

export const FileUploadProvider = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const queryClient = useQueryClient();
  const [items, setItems] = useState<FileUploadItem[]>([]);
  const { collision, requestCollision, resolveCollision } = useUploadCollision<FileUploadCollision>();
  const itemsRef = useRef(items);
  const controllers = useRef(new Map<string, AbortController>());
  const processing = useRef<Promise<void> | null>(null);
  const notifiedBatches = useRef(new Set<string>());
  const drainRef = useRef<() => Promise<void>>(async () => {});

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

  const uploadItem = async (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || isUploadFinished(item.status)) return;

    const controller = new AbortController();
    controllers.current.set(id, controller);
    const options: UploadRequestOptions = {
      signal: controller.signal,
      onProgress: ({ loaded, total }) => {
        if (controller.signal.aborted || total <= 0) return;
        updateItem(id, { progress: Math.max(1, Math.min(99, Math.round((loaded / total) * 100))) });
      },
    };

    try {
      const client = getClient(item);
      if (item.target.kind === 'gallery') {
        updateItem(id, { status: 'uploading', progress: 0, error: undefined, warning: undefined });
        let conflict: UploadConflict | undefined;
        let result;
        while (true) {
          try {
            result = await client.photo.uploadFile(item.target.groupId, item.source, item.name, options, conflict);
            break;
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 409) throw error;
            const extensionIndex = item.name.lastIndexOf('.');
            const stem = extensionIndex > 0 ? item.name.slice(0, extensionIndex) : item.name;
            const extension = extensionIndex > 0 ? item.name.slice(extensionIndex) : '';
            conflict = await chooseConflict(item, {
              collision: true,
              canReplace: false,
              suggestedName: `${stem} (1)${extension}`,
            });
            if (!conflict) return;
          }
        }
        let warning: string | undefined;
        if (item.target.albumId) {
          try {
            await client.album.addPhotos(item.target.albumId, { photoIds: [result.id] });
          } catch (error) {
            warning = tApiErr(t, error, 'gallery.upload.placeFailed');
          }
        }
        updateItem(id, {
          status: 'uploaded',
          progress: 100,
          error: undefined,
          warning,
        });
        return;
      }

      const checkDto = {
        groupId: item.target.groupId,
        newPath: item.target.path ?? '',
        name: item.name,
      };
      updateItem(id, { status: 'checking', progress: 0, error: undefined });
      const check = await client.files.checkUpload(checkDto, controller.signal);
      if (controller.signal.aborted) return;

      let conflict: UploadConflict | undefined;
      if (check.collision) {
        conflict = await chooseConflict(item, check);
        if (!conflict) return;
      }

      updateItem(id, { status: 'uploading', progress: 0, error: undefined });
      while (!controller.signal.aborted) {
        try {
          const result = await client.files.createFile({ ...checkDto, conflict }, item.source, item.name, options);
          updateItem(id, {
            name: result.file.name,
            status: result.skipped ? 'skipped' : 'uploaded',
            progress: 100,
            error: undefined,
          });
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          const latest = await client.files.checkUpload(checkDto, controller.signal);
          conflict = await chooseConflict(item, latest);
          if (!conflict) return;
        }
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        updateItem(id, { status: 'canceled', error: undefined });
      } else {
        updateItem(id, {
          status: 'failed',
          error: tApiErr(t, error, 'uploads.failed'),
        });
      }
    } finally {
      controllers.current.delete(id);
    }
  };

  const drainQueue = () => {
    if (processing.current) return processing.current;
    processing.current = (async () => {
      while (true) {
        const next = itemsRef.current.find((item) => item.status === 'queued');
        if (!next) return;
        await uploadItem(next.id);
      }
    })().finally(() => {
      processing.current = null;
      if (itemsRef.current.some((item) => item.status === 'queued')) void drainRef.current();
    });
    return processing.current;
  };
  drainRef.current = drainQueue;

  const startUploads = (files: FileUploadSource[], target: FileUploadTarget) => {
    if (files.length === 0) return;
    const accountId = serversRef.current.find((server) => server.id === target.serverId)?.client.account?.id;
    if (!accountId) {
      toast.error(t('uploads.noTarget'));
      return;
    }
    const batchId = createId();
    const hasPreviousActive = itemsRef.current.some((item) => !isUploadFinished(item.status));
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
    toast.info(t('uploads.started', { count: files.length }));
    void drainQueue();
  };

  const abortItem = (id: string) => {
    controllers.current.get(id)?.abort();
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
      if (notifiedBatches.current.has(batchId) || batch.some((item) => !isUploadFinished(item.status))) return;
      notifiedBatches.current.add(batchId);
      const uploaded = batch.find((item) => item.status === 'uploaded');
      if (uploaded) {
        const { kind, serverId } = uploaded.target;
        if (kind === 'file') {
          void queryClient.invalidateQueries({ queryKey: ['files', serverId] });
          void queryClient.invalidateQueries({ queryKey: ['file-search', serverId] });
        }
        const resource = kind === 'gallery' ? 'server-gallery-stats' : 'server-file-storage';
        void queryClient.invalidateQueries({ queryKey: [resource, serverId] });
      }
      if (batch.some((item) => item.target.kind === 'gallery')) {
        void queryClient.invalidateQueries({ queryKey: ['gallery'] });
        void queryClient.invalidateQueries({ queryKey: ['albums'] });
        void queryClient.invalidateQueries({ queryKey: ['album-search'] });
      }
      const { serverId, kind } = batch[0].target;
      const server = serversRef.current.find((candidate) => candidate.id === serverId);
      notifyUpload(t, queryClient, server, kind === 'file' ? 'files' : 'gallery', batch);
    });
  }, [items, queryClient, t]);

  useEffect(
    () => () => {
      controllers.current.forEach((controller) => controller.abort());
    },
    []
  );

  const hasActiveUploads = items.some((item) => !isUploadFinished(item.status));

  return (
    <FileUploadContext.Provider
      value={{
        items,
        collision,
        hasActiveUploads,
        startUploads,
        cancelItem,
        cancelRemaining,
        retryItem,
        resolveCollision,
      }}
    >
      {children}
    </FileUploadContext.Provider>
  );
};

export const useFileUpload = () => {
  const context = useContext(FileUploadContext);
  if (!context) throw new Error('useFileUpload must be used within a FileUploadProvider');
  return context;
};
