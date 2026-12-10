import { useQueryClient } from '@tanstack/react-query';
import {
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  type DeviceMediaPlacementStatus,
  type DeviceMediaUploadStartRequest,
  type UploadConflict,
} from '@repo/shared/common';
import { toast } from '@repo/shared/native/toast';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ClientStatus } from '@/api/_client';
import { ApiError } from '@/api/_client';
import { useServerContext } from '@/providers/ServerProvider';
import {
  getDeviceMediaManifestRole,
  getDeviceMediaItemSourceIdentity,
  getDeviceMediaSourceId,
  hashDeviceMediaItem,
  type DeviceMediaItem,
} from '@/lib/device-media-library';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { createId } from '@/utils/common';
import { tApiErr } from '@/i18n/translate';
import { cacheVerifiedDeviceMediaItems } from '@/utils/device-media-status-cache';
import {
  canRunDeviceMediaUpload,
  cancelDeviceMediaUploadItem,
  isDeviceMediaUploadTerminal,
  restoreDeviceMediaUploadQueue,
  type DeviceMediaUploadStatus,
} from '@/utils/device-media-upload-state';

const QUEUE_DIRECTORY = 'SpaceSilo';
const QUEUE_FILENAME = 'device-media-upload-queue-v1.json';

export type { DeviceMediaUploadStatus } from '@/utils/device-media-upload-state';

export type DeviceMediaUploadTarget = {
  serverId: string;
  albumId?: string;
};

export type DeviceMediaAutomaticUploadOptions = {
  runId: string;
  mappingId: string;
  profileRevision: number;
  collisionPolicy: 'rename' | 'skip';
  placementSourceIds?: readonly string[];
};

type DeviceMediaAutomaticUploadBinding = Omit<DeviceMediaAutomaticUploadOptions, 'placementSourceIds'> & {
  requestPlacement: boolean;
};

export type DeviceMediaUploadResult = 'uploaded' | 'deduplicated' | 'excluded';

export type DeviceMediaUploadCollision = {
  id: string;
  name: string;
  kind: 'filename' | 'deleted';
  suggestedName: string;
  version?: string;
  canReplace: boolean;
};

export type DeviceMediaUploadItem = {
  id: string;
  batchId: string;
  clientUploadId: string;
  sourceIdentity: string;
  accountId: string;
  serverId: string;
  albumId?: string;
  deviceItem: DeviceMediaItem;
  sessionId?: string;
  mediaId?: string;
  name: string;
  size: number;
  progress: number;
  status: DeviceMediaUploadStatus;
  error?: string;
  placement?: DeviceMediaPlacementStatus;
  allowDeletionOverride?: boolean;
  automatic?: DeviceMediaAutomaticUploadBinding;
  collisionAction?: 'rename' | 'skip';
  result?: DeviceMediaUploadResult;
};

type DeviceMediaUploadContextType = {
  items: DeviceMediaUploadItem[];
  collision: DeviceMediaUploadCollision | null;
  hasActiveUploads: boolean;
  startUploads: (
    items: DeviceMediaItem[],
    target: DeviceMediaUploadTarget,
    automatic?: DeviceMediaAutomaticUploadOptions
  ) => string | null;
  waitForBatch: (batchId: string) => Promise<DeviceMediaUploadItem[]>;
  cancelItem: (id: string) => void;
  cancelRemaining: () => void;
  cancelRun: (runId: string) => void;
  cancelMapping: (mappingId: string) => void;
  cancelAutomatic: () => void;
  resumeRun: (runId: string) => void;
  setAutomaticEligibility: (callback: ((item: DeviceMediaUploadItem) => Promise<boolean>) | null) => void;
  retryItem: (id: string) => void;
  resolveCollision: (id: string, action: UploadConflict | 'cancel') => void;
};

const DeviceMediaUploadContext = createContext<DeviceMediaUploadContextType | undefined>(undefined);

const isAbortError = (error: unknown) =>
  error !== null && typeof error === 'object' && 'name' in error && error.name === 'AbortError';

const getQueueFile = () => {
  const directory = new Directory(Paths.document, QUEUE_DIRECTORY);
  return { directory, file: new File(directory, QUEUE_FILENAME) };
};

const readQueue = (): DeviceMediaUploadItem[] => {
  if (Platform.OS === 'web') return [];
  try {
    const { file } = getQueueFile();
    if (!file.exists) return [];
    const parsed: unknown = JSON.parse(file.textSync());
    return Array.isArray(parsed)
      ? (parsed as DeviceMediaUploadItem[]).filter(
          (item) => item && typeof item.id === 'string' && item.deviceItem && typeof item.serverId === 'string'
        )
      : [];
  } catch (error) {
    console.error('Failed to restore device media upload queue', error);
    return [];
  }
};

const writeQueue = (items: DeviceMediaUploadItem[]) => {
  if (Platform.OS === 'web') return true;
  try {
    const { directory, file } = getQueueFile();
    directory.create({ intermediates: true, idempotent: true });
    file.write(JSON.stringify(items));
    return true;
  } catch (error) {
    console.error('Failed to persist device media upload queue', error);
    return false;
  }
};

export const DeviceMediaUploadProvider = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<DeviceMediaUploadItem[]>([]);
  const [collision, setCollision] = useState<DeviceMediaUploadCollision | null>(null);
  const [restored, setRestored] = useState(false);
  const itemsRef = useRef(items);
  const collisionRef = useRef(collision);
  const processing = useRef<Promise<void> | null>(null);
  const drainRef = useRef<() => Promise<void>>(async () => {});
  const controllers = useRef(new Map<string, AbortController>());
  const collisionResolvers = useRef(new Map<string, (action: UploadConflict | 'cancel') => void>());
  const batchWaiters = useRef(new Map<string, Set<(items: DeviceMediaUploadItem[]) => void>>());
  const automaticEligibility = useRef<((item: DeviceMediaUploadItem) => Promise<boolean>) | null>(null);
  const notifiedBatches = useRef(new Set<string>());

  const updateItems = (update: (current: DeviceMediaUploadItem[]) => DeviceMediaUploadItem[]) => {
    const next = update(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
  };

  const updateItem = (id: string, patch: Partial<DeviceMediaUploadItem>) =>
    updateItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  const setCurrentCollision = (next: DeviceMediaUploadCollision | null) => {
    collisionRef.current = next;
    setCollision(next);
  };

  const awaitCollision = (item: DeviceMediaUploadItem, next: Omit<DeviceMediaUploadCollision, 'id' | 'name'>) =>
    new Promise<UploadConflict | 'cancel'>((resolve) => {
      collisionResolvers.current.set(item.id, resolve);
      updateItem(item.id, { status: 'collision' });
      setCurrentCollision({ id: item.id, name: item.name, ...next });
    });

  const resolveCollision = (id: string, action: UploadConflict | 'cancel') => {
    if (collisionRef.current?.id === id) setCurrentCollision(null);
    const resolve = collisionResolvers.current.get(id);
    collisionResolvers.current.delete(id);
    resolve?.(action);
  };

  const buildStartRequest = async (
    item: DeviceMediaUploadItem,
    hashed: Awaited<ReturnType<typeof hashDeviceMediaItem>>,
    installationId: string
  ): Promise<DeviceMediaUploadStartRequest> => {
    const components = hashed.componentResults.map((result) => {
      const source = item.deviceItem.components.find((component) => component.identity === result.componentId);
      if (!source?.filename || !result.result.sha256 || !result.result.size) {
        throw new Error(t('deviceMedia.upload.errors.local'));
      }
      return {
        role: getDeviceMediaManifestRole(source),
        sha256: result.result.sha256,
        filename: source.filename,
        size: result.result.size,
        modifiedAt: source.modificationTime ? new Date(source.modificationTime) : undefined,
      };
    });
    return {
      clientUploadId: item.clientUploadId,
      installationId,
      sourceId: getDeviceMediaSourceId(item.deviceItem),
      assetId: item.deviceItem.platformAssetId,
      components,
      capturedAt: item.deviceItem.creationTime !== null ? new Date(item.deviceItem.creationTime) : undefined,
      albumId: item.automatic?.requestPlacement === false ? undefined : item.albumId,
      allowDeletionOverride: item.allowDeletionOverride,
    };
  };

  const writeChunkFile = async (
    item: DeviceMediaUploadItem,
    component: DeviceMediaItem['components'][number],
    offset: number,
    length: number
  ) => {
    if (!component.uri) throw new Error(t('deviceMedia.upload.errors.local'));
    const source = new File(component.uri);
    const handle = source.open(FileMode.ReadOnly);
    const tempDirectory = new Directory(Paths.cache, QUEUE_DIRECTORY, 'device-upload-chunks');
    const tempFile = new File(tempDirectory, `${item.id}-${component.identity.replace(/[^a-z0-9_-]/gi, '_')}.chunk`);
    try {
      tempDirectory.create({ intermediates: true, idempotent: true });
      handle.offset = offset;
      const chunk = handle.readBytes(length);
      if (chunk.byteLength === 0) throw new Error(t('deviceMedia.upload.errors.local'));
      tempFile.write(chunk);
      return tempFile;
    } finally {
      handle.close();
    }
  };

  const uploadItem = async (id: string) => {
    let item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || !canRunDeviceMediaUpload(item.status)) return;
    if (item.automatic && (!automaticEligibility.current || !(await automaticEligibility.current(item)))) {
      updateItem(id, { status: 'suspended', error: t('deviceMedia.sync.waiting') });
      return;
    }
    const server = servers.find((candidate) => candidate.id === item?.serverId);
    if (!server || server.client.status !== ClientStatus.LOGGED_IN || server.client.account?.id !== item.accountId) {
      updateItem(id, {
        status: 'suspended',
        error: t('deviceMedia.upload.errors.suspended'),
      });
      return;
    }

    const controller = new AbortController();
    controllers.current.set(id, controller);
    try {
      updateItem(id, { status: 'hashing', progress: 0, error: undefined });
      const hashed = await hashDeviceMediaItem(item.deviceItem);
      if (!hashed.complete) throw new Error(t('deviceMedia.upload.errors.local'));
      updateItem(id, {
        deviceItem: hashed.item,
        size: hashed.item.components.reduce((sum, component) => sum + (component.size ?? 0), 0),
      });
      item = itemsRef.current.find((candidate) => candidate.id === id);
      if (!item) return;
      const installationId = await getDeviceMediaInstallationId();
      const request = await buildStartRequest(item, hashed, installationId);
      updateItem(id, { status: 'checking' });

      let started = await server.client.gallery.startDeviceMediaUpload(request);
      if (
        started.outcome === 'blocked' &&
        started.errorKey === 'api.deviceMedia.backUpAgainRequired' &&
        !item.allowDeletionOverride
      ) {
        if (item.automatic) {
          updateItem(id, {
            status: 'skipped',
            progress: 100,
            result: 'excluded',
            error: t('deviceMedia.sync.excluded'),
          });
          return;
        }
        const action = await awaitCollision(item, {
          kind: 'deleted',
          suggestedName: '',
          canReplace: false,
        });
        if (action === 'cancel') {
          updateItem(id, { status: 'canceled', error: undefined });
          return;
        }
        updateItem(id, { allowDeletionOverride: true, status: 'checking' });
        item = itemsRef.current.find((candidate) => candidate.id === id);
        started = await server.client.gallery.startDeviceMediaUpload({
          ...request,
          allowDeletionOverride: true,
        });
      }
      if (started.outcome === 'blocked') {
        throw new Error(t(started.errorKey ?? 'deviceMedia.upload.errors.single'));
      }
      if (started.outcome === 'committed' || started.outcome === 'skipped') {
        updateItem(id, {
          sessionId: undefined,
          status: started.outcome === 'committed' ? 'uploaded' : 'skipped',
          progress: 100,
          placement: started.placement,
          mediaId: started.mediaId,
          result: started.outcome === 'committed' ? 'deduplicated' : 'excluded',
          ...(started.outcome === 'skipped' && item?.automatic?.collisionPolicy === 'skip'
            ? { collisionAction: 'skip' as const }
            : {}),
        });
        return;
      }
      if (!started.session) throw new Error(t('deviceMedia.upload.errors.single'));

      updateItem(id, { sessionId: started.session.id, status: 'uploading' });
      const acknowledged = new Map(
        started.session.components.map((component) => [component.position, component.bytesReceived])
      );
      const total = request.components.reduce((sum, component) => sum + component.size, 0);
      let transferred = [...acknowledged.values()].reduce((sum, value) => sum + value, 0);
      for (const serverComponent of started.session.components) {
        const localComponent = item!.deviceItem.components[serverComponent.position];
        const expected = request.components[serverComponent.position];
        if (!localComponent?.uri || !expected) throw new Error(t('deviceMedia.upload.errors.local'));
        let offset = acknowledged.get(serverComponent.position) ?? 0;
        while (offset < expected.size) {
          if (item!.automatic && (!automaticEligibility.current || !(await automaticEligibility.current(item!)))) {
            updateItem(id, { status: 'suspended', error: t('deviceMedia.sync.waiting') });
            return;
          }
          if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
          const length = Math.min(DEVICE_MEDIA_UPLOAD_CHUNK_MAX, expected.size - offset);
          const tempFile = await writeChunkFile(item!, localComponent, offset, length);
          try {
            const chunkResult = await server.client.gallery.uploadDeviceMediaChunk(
              started.session.id,
              serverComponent.id,
              offset,
              tempFile,
              {
                signal: controller.signal,
                onProgress: ({ loaded, total: uploadTotal }) => {
                  if (!uploadTotal) return;
                  const partial = Math.min(length, Math.max(0, (loaded / uploadTotal) * length));
                  updateItem(id, { progress: Math.round(((transferred + partial) / total) * 100) });
                },
              }
            );
            transferred += Math.max(0, chunkResult.bytesReceived - offset);
            offset = chunkResult.bytesReceived;
            updateItem(id, { progress: Math.round((transferred / total) * 100) });
          } finally {
            if (tempFile.exists) tempFile.delete();
          }
        }
      }

      let result = await server.client.gallery.finalizeDeviceMediaUpload(started.session.id, {});
      while (result.outcome === 'collision' && result.collision) {
        const action =
          item!.automatic?.collisionPolicy ??
          (await awaitCollision(item!, {
            kind: 'filename',
            suggestedName: result.collision.suggestedName,
            version: result.collision.version,
            canReplace: result.collision.canReplace,
          }));
        if (action === 'cancel') {
          await server.client.gallery
            .cancelDeviceMediaUpload(started.session.id)
            .catch((error) => console.warn('Failed to cancel device media upload session', error));
          updateItem(id, { status: 'canceled', error: undefined });
          return;
        }
        result = await server.client.gallery.finalizeDeviceMediaUpload(started.session.id, {
          conflict: action,
          collisionVersion: result.collision.version,
        });
        if (action === 'rename' || action === 'skip') updateItem(id, { collisionAction: action });
      }
      updateItem(id, {
        status: result.outcome === 'committed' ? 'uploaded' : 'skipped',
        progress: 100,
        error: undefined,
        placement: result.placement,
        mediaId: result.mediaId,
        result: result.outcome === 'committed' ? 'uploaded' : 'excluded',
      });
    } catch (error) {
      const current = itemsRef.current.find((candidate) => candidate.id === id);
      if (controller.signal.aborted || isAbortError(error)) {
        if (current?.status !== 'suspended') {
          updateItem(id, { status: 'canceled', error: undefined });
        }
      } else {
        updateItem(id, {
          status: 'failed',
          error:
            error instanceof ApiError
              ? tApiErr(t, error, 'deviceMedia.upload.errors.single')
              : error instanceof Error && error.message
                ? error.message
                : t('deviceMedia.upload.errors.single'),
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
        const next = itemsRef.current.find((item) => canRunDeviceMediaUpload(item.status));
        if (!next) return;
        await uploadItem(next.id);
        if (itemsRef.current.find((item) => item.id === next.id)?.status === 'suspended') return;
      }
    })().finally(() => {
      processing.current = null;
      if (itemsRef.current.some((item) => canRunDeviceMediaUpload(item.status))) void drainRef.current();
    });
    return processing.current;
  };
  drainRef.current = drainQueue;

  const startUploads = (
    selected: DeviceMediaItem[],
    target: DeviceMediaUploadTarget,
    automatic?: DeviceMediaAutomaticUploadOptions
  ) => {
    const server = servers.find((candidate) => candidate.id === target.serverId);
    const accountId = server?.client.account?.id;
    if (!server || !accountId) {
      if (!automatic) toast.error(t('deviceMedia.upload.errors.target'));
      return null;
    }
    const batchId = createId();
    if (automatic) {
      const existingBatchIds = selected.map((deviceItem) => {
        const sourceIdentity = getDeviceMediaItemSourceIdentity(deviceItem);
        return itemsRef.current.find(
          (item) =>
            item.serverId === target.serverId &&
            item.accountId === accountId &&
            item.albumId === target.albumId &&
            item.sourceIdentity === sourceIdentity &&
            item.automatic?.runId === automatic.runId &&
            item.automatic.mappingId === automatic.mappingId &&
            item.automatic.profileRevision === automatic.profileRevision &&
            !isDeviceMediaUploadTerminal(item.status)
        )?.batchId;
      });
      const [existingBatchId] = existingBatchIds;
      if (
        existingBatchId &&
        existingBatchIds.length === selected.length &&
        existingBatchIds.every((value) => value === existingBatchId)
      ) {
        return existingBatchId;
      }
    }
    const next = selected.flatMap<DeviceMediaUploadItem>((deviceItem) => {
      const sourceIdentity = getDeviceMediaItemSourceIdentity(deviceItem);
      const duplicate = itemsRef.current.some(
        (item) =>
          item.serverId === target.serverId &&
          item.accountId === accountId &&
          item.albumId === target.albumId &&
          Boolean(item.automatic) === Boolean(automatic) &&
          (!automatic ||
            (item.automatic?.runId === automatic.runId &&
              item.automatic.mappingId === automatic.mappingId &&
              item.automatic.profileRevision === automatic.profileRevision)) &&
          item.sourceIdentity === sourceIdentity &&
          !isDeviceMediaUploadTerminal(item.status) &&
          item.status !== 'failed'
      );
      if (duplicate) return [];
      return [
        {
          id: createId(),
          batchId,
          clientUploadId: createId(),
          sourceIdentity,
          accountId,
          serverId: target.serverId,
          albumId: target.albumId,
          deviceItem,
          name: deviceItem.filename,
          size: deviceItem.components.reduce((sum, component) => sum + (component.size ?? 0), 0),
          progress: 0,
          status: 'queued',
          automatic: automatic
            ? {
                runId: automatic.runId,
                mappingId: automatic.mappingId,
                profileRevision: automatic.profileRevision,
                collisionPolicy: automatic.collisionPolicy,
                requestPlacement: !automatic.placementSourceIds?.includes(sourceIdentity),
              }
            : undefined,
        },
      ];
    });
    if (!next.length) return null;
    updateItems((current) => [
      ...(current.some((item) => !isDeviceMediaUploadTerminal(item.status)) ? current : []),
      ...next,
    ]);
    if (!automatic) toast.info(t('deviceMedia.upload.toasts.started', { count: next.length }));
    void drainQueue();
    return batchId;
  };

  const waitForBatch = (batchId: string) => {
    const isSettled = (batch: DeviceMediaUploadItem[]) =>
      batch.length > 0 &&
      batch.every(
        (item) => isDeviceMediaUploadTerminal(item.status) || item.status === 'failed' || item.status === 'suspended'
      );
    const existing = itemsRef.current.filter((item) => item.batchId === batchId);
    if (isSettled(existing)) return Promise.resolve(existing);
    return new Promise<DeviceMediaUploadItem[]>((resolve) => {
      const waiters = batchWaiters.current.get(batchId) ?? new Set();
      waiters.add(resolve);
      batchWaiters.current.set(batchId, waiters);
    });
  };

  const cancelItem = (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || isDeviceMediaUploadTerminal(item.status)) return;
    controllers.current.get(id)?.abort();
    resolveCollision(id, 'cancel');
    const server = servers.find((candidate) => candidate.id === item.serverId);
    if (item.sessionId && server) {
      void server.client.gallery
        .cancelDeviceMediaUpload(item.sessionId)
        .catch((error) => console.warn('Failed to cancel device media upload session', error));
    }
    updateItems((current) =>
      current.map((candidate) => (candidate.id === id ? cancelDeviceMediaUploadItem(candidate) : candidate))
    );
  };

  const cancelRemaining = () => {
    itemsRef.current
      .filter((item) => !item.automatic && !isDeviceMediaUploadTerminal(item.status))
      .forEach((item) => cancelItem(item.id));
  };

  const cancelRun = (runId: string) => {
    itemsRef.current
      .filter((item) => item.automatic?.runId === runId && !isDeviceMediaUploadTerminal(item.status))
      .forEach((item) => cancelItem(item.id));
  };

  const cancelAutomatic = () => {
    itemsRef.current
      .filter((item) => item.automatic && !isDeviceMediaUploadTerminal(item.status))
      .forEach((item) => cancelItem(item.id));
  };

  const cancelMapping = (mappingId: string) => {
    itemsRef.current
      .filter((item) => item.automatic?.mappingId === mappingId && !isDeviceMediaUploadTerminal(item.status))
      .forEach((item) => cancelItem(item.id));
  };

  const resumeRun = (runId: string) => {
    const canResume = itemsRef.current.some((item) => item.automatic?.runId === runId && item.status === 'suspended');
    if (!canResume) return;
    updateItems((current) =>
      current.map((item) =>
        item.automatic?.runId === runId && item.status === 'suspended'
          ? { ...item, status: 'queued' as const, error: undefined }
          : item
      )
    );
    void drainQueue();
  };

  const setAutomaticEligibility = (callback: ((item: DeviceMediaUploadItem) => Promise<boolean>) | null) => {
    automaticEligibility.current = callback;
  };

  const retryItem = (id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || item.status !== 'failed') return;
    notifiedBatches.current.delete(item.batchId);
    updateItem(id, { status: 'queued', progress: 0, error: undefined });
    void drainQueue();
  };

  useEffect(() => {
    const restoredItems = restoreDeviceMediaUploadQueue(readQueue());
    itemsRef.current = restoredItems;
    setItems(restoredItems);
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    if (!writeQueue(items)) {
      toast.error(t('deviceMedia.upload.errors.persist'));
    }
  }, [items, restored, t]);

  useEffect(() => {
    if (restored) void drainQueue();
  }, [restored]);

  useEffect(() => {
    if (!restored) return;
    let shouldDrain = false;
    updateItems((current) =>
      current.map((item) => {
        const server = servers.find((candidate) => candidate.id === item.serverId);
        const bound = server?.client.status === ClientStatus.LOGGED_IN && server.client.account?.id === item.accountId;
        if (!isDeviceMediaUploadTerminal(item.status) && item.status !== 'failed' && !bound) {
          controllers.current.get(item.id)?.abort();
          return { ...item, status: 'suspended' as const, error: t('deviceMedia.upload.errors.suspended') };
        }
        if (item.status === 'suspended' && bound) {
          notifiedBatches.current.delete(item.batchId);
          shouldDrain = true;
          return { ...item, status: 'queued' as const, error: undefined };
        }
        return item;
      })
    );
    if (shouldDrain || itemsRef.current.some((item) => item.status === 'queued')) void drainQueue();
  }, [restored, servers, t]);

  useEffect(() => {
    const batches = new Map<string, DeviceMediaUploadItem[]>();
    items.forEach((item) => {
      const batch = batches.get(item.batchId) ?? [];
      batch.push(item);
      batches.set(item.batchId, batch);
    });
    batches.forEach((batch, batchId) => {
      const settled =
        batch.length > 0 &&
        batch.every(
          (item) => isDeviceMediaUploadTerminal(item.status) || item.status === 'failed' || item.status === 'suspended'
        );
      if (
        !settled ||
        notifiedBatches.current.has(batchId)
      ) {
        return;
      }
      notifiedBatches.current.add(batchId);
      const cacheWrite = cacheVerifiedDeviceMediaItems(
        batch.flatMap((item) =>
          item.status === 'uploaded' && item.mediaId
            ? [
                {
                  accountId: item.accountId,
                  item: item.deviceItem,
                  mediaId: item.mediaId,
                  serverId: item.serverId,
                },
              ]
            : []
        )
      );
      const resolveWaiters = () => {
        void queryClient.invalidateQueries({ queryKey: ['gallery'] });
        void queryClient.invalidateQueries({ queryKey: ['albums'] });
        batchWaiters.current.get(batchId)?.forEach((resolve) => resolve(batch));
        batchWaiters.current.delete(batchId);
      };
      void cacheWrite.then(resolveWaiters, resolveWaiters);
      if (batch.every((item) => item.automatic)) return;
      const uploaded = batch.filter((item) => item.status === 'uploaded').length;
      const skipped = batch.filter((item) => item.status === 'skipped').length;
      const failed = batch.filter((item) => item.status === 'failed').length;
      const canceled = batch.filter((item) => item.status === 'canceled').length;
      if (failed || skipped || canceled) {
        toast.warning(t('deviceMedia.upload.toasts.summary', { uploaded, skipped, failed, canceled }));
      } else {
        toast.success(t('deviceMedia.upload.toasts.summary', { uploaded, skipped, failed, canceled }));
      }
    });
  }, [items, queryClient, t]);

  useEffect(
    () => () => {
      controllers.current.forEach((controller) => controller.abort());
      collisionResolvers.current.forEach((resolve) => resolve('cancel'));
      batchWaiters.current.clear();
    },
    []
  );

  const hasActiveUploads = items.some(
    (item) => !item.automatic && !isDeviceMediaUploadTerminal(item.status) && item.status !== 'failed'
  );

  return (
    <DeviceMediaUploadContext.Provider
      value={{
        items,
        collision,
        hasActiveUploads,
        startUploads,
        waitForBatch,
        cancelItem,
        cancelRemaining,
        cancelRun,
        cancelMapping,
        cancelAutomatic,
        resumeRun,
        setAutomaticEligibility,
        retryItem,
        resolveCollision,
      }}
    >
      {children}
    </DeviceMediaUploadContext.Provider>
  );
};

export const useDeviceMediaUpload = () => {
  const context = useContext(DeviceMediaUploadContext);
  if (!context) {
    throw new Error('useDeviceMediaUpload must be used within a DeviceMediaUploadProvider');
  }
  return context;
};
