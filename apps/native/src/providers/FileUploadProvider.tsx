import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@repo/shared/native/toast';
import type { FileUploadCheckResponse, UploadConflict } from '@repo/shared/common';
import { ApiError } from '@/api/_client';
import type { FileUploadSource } from '@/api/core.client';
import { tApiErr } from '@/i18n/translate';
import { useServerContext } from '@/providers/ServerProvider';
import { createId } from '@/utils/common';

export type FileUploadStatus =
  | 'queued'
  | 'checking'
  | 'collision'
  | 'uploading'
  | 'uploaded'
  | 'skipped'
  | 'failed'
  | 'canceled';

export type FileUploadTarget = {
  serverId: string;
  groupId: string;
  path: string;
};

export type FileUploadItem = {
  id: string;
  batchId: string;
  source: FileUploadSource;
  target: FileUploadTarget;
  name: string;
  size?: number;
  progress: number;
  status: FileUploadStatus;
  error?: string;
};

export type FileUploadCollision = FileUploadCheckResponse & {
  id: string;
  name: string;
};

type FileUploadContextType = {
  items: FileUploadItem[];
  collision: FileUploadCollision | null;
  hasActiveUploads: boolean;
  uploadedCount: number;
  startUploads: (files: FileUploadSource[], target: FileUploadTarget) => void;
  cancelItem: (id: string) => void;
  cancelRemaining: () => void;
  retryItem: (id: string) => void;
  resolveCollision: (id: string, action: UploadConflict | 'cancel') => void;
};

const FileUploadContext = createContext<FileUploadContextType | undefined>(undefined);

const isTerminal = (status: FileUploadStatus) =>
  status === 'uploaded' || status === 'skipped' || status === 'failed' || status === 'canceled';

const isAbortError = (error: unknown) =>
  error !== null &&
  typeof error === 'object' &&
  'name' in error &&
  (error.name === 'AbortError' || error.name === 'CanceledError');

export const FileUploadProvider = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<FileUploadItem[]>([]);
  const [collision, setCollision] = useState<FileUploadCollision | null>(null);
  const itemsRef = useRef(items);
  const collisionRef = useRef(collision);
  const collisionResolvers = useRef(new Map<string, (action: UploadConflict | 'cancel') => void>());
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

  const setCurrentCollision = (next: FileUploadCollision | null) => {
    collisionRef.current = next;
    setCollision(next);
  };

  const resolvePendingCollision = (id: string, action: UploadConflict | 'cancel') => {
    if (collisionRef.current?.id === id) setCurrentCollision(null);
    const resolve = collisionResolvers.current.get(id);
    collisionResolvers.current.delete(id);
    resolve?.(action);
  };

  const awaitCollision = (item: FileUploadItem, result: FileUploadCheckResponse) =>
    new Promise<UploadConflict | 'cancel'>((resolve) => {
      collisionResolvers.current.set(item.id, resolve);
      updateItem(item.id, { status: 'collision' });
      setCurrentCollision({
        id: item.id,
        name: item.name,
        collision: result.collision,
        canReplace: result.canReplace,
        suggestedName: result.suggestedName,
      });
    });

  const getClient = (serverId: string) => {
    const server = servers.find((candidate) => candidate.id === serverId);
    if (!server) throw new Error(t('files.upload.errors.target'));
    return server.client;
  };

  const uploadItem = async (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || isTerminal(item.status)) return;

    const controller = new AbortController();
    controllers.current.set(id, controller);

    try {
      const client = getClient(item.target.serverId);
      const checkDto = {
        groupId: item.target.groupId,
        newPath: item.target.path,
        name: item.name,
      };
      updateItem(id, { status: 'checking', progress: 0, error: undefined });
      const check = await client.files.checkUpload(checkDto, { signal: controller.signal });
      if (controller.signal.aborted) return;

      let conflict: UploadConflict | undefined;
      if (check.collision) {
        const action = await awaitCollision(item, check);
        if (action === 'cancel') {
          updateItem(id, { status: 'canceled', error: undefined });
          return;
        }
        if (action === 'skip') {
          updateItem(id, { status: 'skipped', progress: 100, error: undefined });
          return;
        }
        conflict = action;
      }

      updateItem(id, { status: 'uploading', progress: 0, error: undefined });
      while (!controller.signal.aborted) {
        try {
          const result = await client.files.createFile(
            { ...checkDto, conflict },
            item.source,
            item.name,
            {
              signal: controller.signal,
              onProgress: ({ loaded, total }) => {
                if (controller.signal.aborted || total <= 0) return;
                updateItem(id, { progress: Math.max(1, Math.min(99, Math.round((loaded / total) * 100))) });
              },
            }
          );
          updateItem(id, {
            name: result.file.name,
            status: result.skipped ? 'skipped' : 'uploaded',
            progress: 100,
            error: undefined,
          });
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          const latest = await client.files.checkUpload(checkDto, { signal: controller.signal });
          const action = await awaitCollision(item, latest);
          if (action === 'cancel') {
            updateItem(id, { status: 'canceled', error: undefined });
            return;
          }
          if (action === 'skip') {
            updateItem(id, { status: 'skipped', progress: 100, error: undefined });
            return;
          }
          conflict = action;
        }
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        updateItem(id, { status: 'canceled', error: undefined });
      } else {
        updateItem(id, {
          status: 'failed',
          error: error instanceof ApiError ? tApiErr(t, error, 'files.upload.errors.single') : t('files.upload.errors.single'),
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
    const batchId = createId();
    const hasPreviousActive = itemsRef.current.some((item) => !isTerminal(item.status));
    const next = files.map<FileUploadItem>((source) => ({
      id: createId(),
      batchId,
      source,
      target,
      name: source.name,
      size: source.size,
      progress: 0,
      status: 'queued',
    }));
    updateItems((current) => (hasPreviousActive ? [...current, ...next] : next));
    toast.info(t('files.upload.toasts.started', { count: files.length }));
    void drainQueue();
  };

  const cancelItem = (id: string) => {
    controllers.current.get(id)?.abort();
    resolvePendingCollision(id, 'cancel');
    updateItem(id, { status: 'canceled', error: undefined });
  };

  const cancelRemaining = () => {
    const batchIds = new Set(
      itemsRef.current.filter((item) => !isTerminal(item.status)).map((item) => item.batchId)
    );
    itemsRef.current
      .filter((item) => batchIds.has(item.batchId) && !isTerminal(item.status))
      .forEach((item) => {
        controllers.current.get(item.id)?.abort();
        resolvePendingCollision(item.id, 'cancel');
      });
    updateItems((current) =>
      current.map((item) =>
        batchIds.has(item.batchId) && !isTerminal(item.status)
          ? { ...item, status: 'canceled', error: undefined }
          : item
      )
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
    const batches = new Map<string, FileUploadItem[]>();
    items.forEach((item) => {
      const batch = batches.get(item.batchId) ?? [];
      batch.push(item);
      batches.set(item.batchId, batch);
    });

    batches.forEach((batch, batchId) => {
      if (notifiedBatches.current.has(batchId) || batch.some((item) => !isTerminal(item.status))) return;
      notifiedBatches.current.add(batchId);
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      const uploaded = batch.filter((item) => item.status === 'uploaded').length;
      const skipped = batch.filter((item) => item.status === 'skipped').length;
      const failed = batch.filter((item) => item.status === 'failed').length;
      const canceled = batch.filter((item) => item.status === 'canceled').length;
      if (canceled === batch.length) {
        toast.info(t('files.upload.toasts.canceled'));
      } else if (failed > 0 || skipped > 0 || canceled > 0) {
        toast.warning(t('files.upload.toasts.summary', { uploaded, skipped, failed, canceled }));
      } else {
        toast.success(t('files.upload.toasts.summary', { uploaded, skipped, failed, canceled }));
      }
    });
  }, [items, queryClient, t]);

  useEffect(
    () => () => {
      controllers.current.forEach((controller) => controller.abort());
      collisionResolvers.current.forEach((resolve) => resolve('cancel'));
    },
    []
  );

  const hasActiveUploads = items.some((item) => !isTerminal(item.status));
  const uploadedCount = items.filter((item) => item.status === 'uploaded').length;

  return (
    <FileUploadContext.Provider
      value={{
        items,
        collision,
        hasActiveUploads,
        uploadedCount,
        startUploads,
        cancelItem,
        cancelRemaining,
        retryItem,
        resolveCollision: resolvePendingCollision,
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
