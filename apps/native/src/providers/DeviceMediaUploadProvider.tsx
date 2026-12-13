import { useQueryClient } from '@tanstack/react-query';
import {
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  type DeviceMediaPlacementStatus,
  type UploadConflict,
} from '@repo/shared/common';
import { toast } from '@repo/shared/native/toast';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, ClientStatus } from '@/api/_client';
import { useServerContext } from '@/providers/ServerProvider';
import {
  getDeviceMediaItemSourceIdentity,
  hashDeviceMediaItem,
  type DeviceMediaItem,
} from '@/lib/device-media-library';
import { buildDeviceMediaUploadRequest, writeDeviceMediaChunk } from '@/lib/device-media-upload';
import {
  readDeviceMediaUploadQueue,
  supportsDeviceMediaStore,
  writeDeviceMediaUploadQueue,
} from '@/lib/device-media-store';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { createId } from '@/utils/common';
import { tApiErr } from '@/i18n/translate';
import { cacheVerifiedDeviceMediaItems, getDeviceMediaStatusVersion } from '@/utils/device-media-status-cache';
import {
  canRunDeviceMediaUpload,
  cancelDeviceMediaUploadItem,
  isDeviceMediaUploadTerminal,
  restoreDeviceMediaUploadQueue,
  type DeviceMediaUploadStatus,
} from '@/utils/device-media-upload-state';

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
  placedVersions?: ReadonlyMap<string, string>;
};

type DeviceMediaAutomaticUploadBinding = Omit<DeviceMediaAutomaticUploadOptions, 'placedVersions'> & {
  placedVersion?: string;
  requestPlacement?: boolean;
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
  checkpoint?: { componentId: string; bytesReceived: number };
  mediaId?: string;
  receiptId?: string;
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
  verifiedUploadsEpoch: number;
  restored: boolean;
  collision: DeviceMediaUploadCollision | null;
  hasActiveUploads: boolean;
  startUploads: (
    items: DeviceMediaItem[],
    target: DeviceMediaUploadTarget,
    automatic?: DeviceMediaAutomaticUploadOptions
  ) => string | null;
  waitForBatch: (batchId: string) => Promise<DeviceMediaUploadItem[]>;
  hasBatch: (batchId: string) => boolean;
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

export const DeviceMediaUploadProvider = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<DeviceMediaUploadItem[]>([]);
  const [verifiedUploadsEpoch, setVerifiedUploadsEpoch] = useState(0);
  const [collision, setCollision] = useState<DeviceMediaUploadCollision | null>(null);
  const [restored, setRestored] = useState(false);
  const itemsRef = useRef(items);
  const collisionRef = useRef(collision);
  const processing = useRef<Promise<void> | null>(null);
  const drainRef = useRef<() => Promise<void>>(async () => {});
  const controllers = useRef(new Map<string, AbortController>());
  const collisionResolvers = useRef(new Map<string, (action: UploadConflict | 'cancel') => void>());
  const batchWaiters = useRef(
    new Map<
      string,
      Set<{
        resolve: (items: DeviceMediaUploadItem[]) => void;
        reject: (error: unknown) => void;
      }>
    >()
  );
  const automaticEligibility = useRef<((item: DeviceMediaUploadItem) => Promise<boolean>) | null>(null);
  const settledBatches = useRef(new Map<string, Promise<DeviceMediaUploadItem[]>>());
  const durableItems = useRef(new Map<string, DeviceMediaUploadItem>());
  const persistedItems = useRef(new Map<string, DeviceMediaUploadItem>());
  const queueWrite = useRef(Promise.resolve(true));

  const updateItems = (update: (current: DeviceMediaUploadItem[]) => DeviceMediaUploadItem[], durable = true) => {
    const current = itemsRef.current;
    const next = update(current);
    if (durable && supportsDeviceMediaStore()) {
      const previous = new Map(current.map((item) => [item.id, item]));
      const pending = new Map(
        next.map((item) => {
          const oldItem = previous.get(item.id);
          const oldDurable = durableItems.current.get(item.id);
          return [item.id, oldItem === item && oldDurable ? oldDurable : item] as const;
        })
      );
      durableItems.current = pending;
      queueWrite.current = queueWrite.current
        .then(async () => {
          const persisted = persistedItems.current;
          const changed = [...pending.values()].filter((item) => persisted.get(item.id) !== item);
          const removed = [...persisted.keys()].filter((id) => !pending.has(id));
          await writeDeviceMediaUploadQueue(changed, removed);
          persistedItems.current = pending;
          return true;
        })
        .catch((error) => {
          console.error('Failed to persist device media upload queue', error);
          toast.error(t('errors.deviceMediaUploadPersist'));
          return false;
        });
    }
    itemsRef.current = next;
    setItems(next);
  };

  const updateItem = (id: string, patch: Partial<DeviceMediaUploadItem>, durable = true) =>
    updateItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)), durable);

  const setCurrentCollision = (next: DeviceMediaUploadCollision | null) => {
    collisionRef.current = next;
    setCollision(next);
  };

  const awaitCollision = (item: DeviceMediaUploadItem, next: Omit<DeviceMediaUploadCollision, 'id' | 'name'>) =>
    new Promise<UploadConflict | 'cancel'>((resolve) => {
      collisionResolvers.current.set(item.id, resolve);
      updateItem(item.id, { status: 'collision' }, false);
      setCurrentCollision({ id: item.id, name: item.name, ...next });
    });

  const resolveCollision = (id: string, action: UploadConflict | 'cancel') => {
    if (collisionRef.current?.id === id) setCurrentCollision(null);
    const resolve = collisionResolvers.current.get(id);
    collisionResolvers.current.delete(id);
    resolve?.(action);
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
        error: t('errors.deviceMediaUploadSuspended'),
      });
      return;
    }

    const controller = new AbortController();
    controllers.current.set(id, controller);
    try {
      if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
      if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
      updateItem(id, { status: 'hashing', progress: 0, error: undefined }, false);
      const hashed = await hashDeviceMediaItem(item.deviceItem);
      if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
      if (!hashed.complete) throw new Error(t('errors.deviceMediaUploadLocal'));
      updateItem(
        id,
        {
          deviceItem: hashed.item,
          size: hashed.item.components.reduce((sum, component) => sum + (component.size ?? 0), 0),
          automatic: item.automatic && {
            ...item.automatic,
            requestPlacement: item.automatic.placedVersion !== getDeviceMediaStatusVersion(hashed.item),
          },
        },
        false
      );
      item = itemsRef.current.find((candidate) => candidate.id === id);
      if (!item) return;
      const installationId = await getDeviceMediaInstallationId();
      const request = buildDeviceMediaUploadRequest(item.deviceItem, hashed, {
        clientUploadId: item.clientUploadId,
        installationId,
        albumId: item.automatic?.requestPlacement === false ? undefined : item.albumId,
        allowDeletionOverride: item.allowDeletionOverride,
      });
      if (!request) throw new Error(t('errors.deviceMediaUploadLocal'));
      updateItem(id, { status: 'checking' }, false);

      let started = await server.client.gallery.startDeviceMediaUpload(request);
      if (
        started.outcome === 'blocked' &&
        started.errorKey === 'api.deviceMediaBackupAgainRequired' &&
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
        updateItem(id, { allowDeletionOverride: true, status: 'queued' });
        if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
        if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
        updateItem(id, { status: 'checking' }, false);
        item = itemsRef.current.find((candidate) => candidate.id === id);
        started = await server.client.gallery.startDeviceMediaUpload({
          ...request,
          allowDeletionOverride: true,
        });
      }
      if (started.outcome === 'blocked') {
        throw new Error(t(started.errorKey ?? 'errors.deviceMediaUploadSingle'));
      }
      if (started.outcome === 'committed' || started.outcome === 'skipped') {
        updateItem(id, {
          sessionId: undefined,
          checkpoint: undefined,
          status: started.outcome === 'committed' ? 'uploaded' : 'skipped',
          progress: 100,
          placement: started.placement,
          mediaId: started.mediaId,
          receiptId: started.receiptId,
          result: started.outcome === 'committed' ? 'deduplicated' : 'excluded',
          ...(started.outcome === 'skipped' && item?.automatic?.collisionPolicy === 'skip'
            ? { collisionAction: 'skip' as const }
            : {}),
        });
        return;
      }
      if (!started.session) throw new Error(t('errors.deviceMediaUploadSingle'));

      updateItem(id, {
        sessionId: started.session.id,
        checkpoint: item?.sessionId === started.session.id ? item.checkpoint : undefined,
        status: 'uploading',
      });
      if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
      const total = request.components.reduce((sum, component) => sum + component.size, 0);
      let transferred = started.session.components.reduce((sum, component) => sum + component.bytesReceived, 0);
      for (const serverComponent of started.session.components) {
        const localComponent = item!.deviceItem.components[serverComponent.position];
        const expected = request.components[serverComponent.position];
        if (!localComponent?.uri || !expected) throw new Error(t('errors.deviceMediaUploadLocal'));
        let offset = serverComponent.bytesReceived;
        while (offset < expected.size) {
          if (item!.automatic && (!automaticEligibility.current || !(await automaticEligibility.current(item!)))) {
            updateItem(id, { status: 'suspended', error: t('deviceMedia.sync.waiting') });
            return;
          }
          if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
          const length = Math.min(DEVICE_MEDIA_UPLOAD_CHUNK_MAX, expected.size - offset);
          const tempFile = writeDeviceMediaChunk(
            localComponent,
            offset,
            length,
            'device-upload-chunks',
            id,
            t('errors.deviceMediaUploadLocal')
          );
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
                  updateItem(id, { progress: Math.round(((transferred + partial) / total) * 100) }, false);
                },
              }
            );
            if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
            transferred += Math.max(0, chunkResult.bytesReceived - offset);
            offset = chunkResult.bytesReceived;
            updateItem(id, {
              checkpoint: { componentId: serverComponent.id, bytesReceived: offset },
              progress: Math.round((transferred / total) * 100),
            });
            if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
          } finally {
            if (tempFile.exists) tempFile.delete();
          }
        }
      }

      if (controller.signal.aborted) throw new DOMException('Canceled', 'AbortError');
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
        receiptId: result.receiptId,
        sessionId: undefined,
        checkpoint: undefined,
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
              ? tApiErr(t, error, 'errors.deviceMediaUploadSingle')
              : error instanceof Error && error.message
                ? error.message
                : t('errors.deviceMediaUploadSingle'),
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
    if (!restored) {
      if (!automatic) toast.error(t('errors.deviceMediaUploadPersist'));
      return null;
    }
    const server = servers.find((candidate) => candidate.id === target.serverId);
    const accountId = server?.client.account?.id;
    if (!server || !accountId) {
      if (!automatic) toast.error(t('errors.deviceMediaUploadTarget'));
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
                placedVersion: automatic.placedVersions?.get(deviceItem.id),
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
    const settled = settledBatches.current.get(batchId);
    if (settled) return settled;
    return new Promise<DeviceMediaUploadItem[]>((resolve, reject) => {
      const waiters = batchWaiters.current.get(batchId) ?? new Set();
      waiters.add({ resolve, reject });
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
    const suspended = itemsRef.current.filter((item) => item.automatic?.runId === runId && item.status === 'suspended');
    if (!suspended.length) return;
    suspended.forEach((item) => settledBatches.current.delete(item.batchId));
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
    settledBatches.current.delete(item.batchId);
    updateItem(id, { status: 'queued', progress: 0, error: undefined });
    void drainQueue();
  };

  useEffect(() => {
    let canceled = false;
    void readDeviceMediaUploadQueue<Omit<DeviceMediaUploadItem, 'progress'>>()
      .then((rows) => {
        if (canceled) return;
        const restoredItems = restoreDeviceMediaUploadQueue(
          rows.map((item) => ({
            ...item,
            progress: item.status === 'uploaded' || item.status === 'skipped' ? 100 : 0,
          }))
        );
        durableItems.current = persistedItems.current = new Map(restoredItems.map((item) => [item.id, item]));
        itemsRef.current = restoredItems;
        setItems(restoredItems);
        setRestored(true);
      })
      .catch((error) => {
        if (canceled) return;
        console.error('Failed to restore device media upload queue', error);
        toast.error(t('errors.deviceMediaUploadPersist'));
      });
    return () => {
      canceled = true;
    };
  }, []);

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
          return { ...item, status: 'suspended' as const, error: t('errors.deviceMediaUploadSuspended') };
        }
        if (item.status === 'suspended' && bound) {
          settledBatches.current.delete(item.batchId);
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
      if (!settled || settledBatches.current.has(batchId)) {
        return;
      }
      const verifiedItems = batch.flatMap((item) =>
        item.status === 'uploaded' && item.mediaId
          ? [
              {
                accountId: item.accountId,
                item: item.deviceItem,
                mediaId: item.mediaId,
                receiptId: item.receiptId,
                placedAlbumIds: item.albumId && item.placement === 'placed' ? [item.albumId] : [],
                placementMappingIds: item.automatic && item.placement === 'placed' ? [item.automatic.mappingId] : [],
                serverId: item.serverId,
              },
            ]
          : []
      );
      const cacheWrite = cacheVerifiedDeviceMediaItems(verifiedItems).then(() => {
        if (verifiedItems.length) setVerifiedUploadsEpoch((epoch) => epoch + 1);
      });
      const completion = Promise.all([queueWrite.current, cacheWrite])
        .then(([persisted]) => {
          if (!persisted) throw new Error(t('errors.deviceMediaUploadPersist'));
          return batch;
        })
        .finally(() => {
          void queryClient.invalidateQueries({ queryKey: ['gallery'] });
          void queryClient.invalidateQueries({ queryKey: ['albums'] });
        });
      settledBatches.current.set(batchId, completion);
      const waiters = batchWaiters.current.get(batchId);
      batchWaiters.current.delete(batchId);
      void completion.then(
        (items) => waiters?.forEach(({ resolve }) => resolve(items)),
        (error) => {
          console.error('Failed to persist verified device media uploads', error);
          toast.error(t('errors.deviceMediaUploadPersist'));
          waiters?.forEach(({ reject }) => reject(error));
        }
      );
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
        verifiedUploadsEpoch,
        restored,
        collision,
        hasActiveUploads,
        startUploads,
        waitForBatch,
        hasBatch: (batchId) => itemsRef.current.some((item) => item.batchId === batchId),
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
