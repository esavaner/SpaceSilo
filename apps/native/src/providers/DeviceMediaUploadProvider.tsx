import { useQueryClient } from '@tanstack/react-query';
import { type DeviceMediaPlacementStatus, type UploadConflict } from '@repo/shared/common';
import { toast } from '@repo/shared/native/toast';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createDeviceMediaRefresh, publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { useTranslation } from 'react-i18next';
import { syncUploadId } from '@/lib/device-media-sync-policy';
import { DeviceMediaUnavailable } from '@/lib/device-media-request';
import { ApiError, ClientStatus } from '@/api/_client';
import { useServerContext } from '@/providers/ServerProvider';
import type { DeviceMediaBaseline } from '@/lib/device-media-baseline';
import type { SyncProgressTracker } from '@/lib/device-media-sync-progress';
import {
  getDeviceMediaItemSourceIdentity,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from '@/lib/device-media-library';
import {
  isDeviceMediaVideo,
  transferDeviceMediaItem,
  type DeviceMediaTransferOptions,
  type DeviceMediaTransferResult,
} from '@/lib/device-media-sync-runner';
import {
  readDeviceMediaUploadQueue,
  supportsDeviceMediaStore,
  writeDeviceMediaUploadQueue,
} from '@/lib/device-media-store';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { createId } from '@/utils/common';
import { tApiErr } from '@/i18n/translate';
import {
  cacheVerifiedDeviceMediaItems,
  getDeviceMediaStatusVersion,
  reconcileUnconfirmedUploads,
} from '@/utils/device-media-status-cache';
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
  accountId: string;
  prepared: ReadonlyMap<string, DeviceMediaItemHashResult>;
  runId: string;
  mappingId: string;
  profileRevision: number;
  collisionPolicy: 'rename' | 'skip';
  placedVersions?: ReadonlyMap<string, string>;
};

type DeviceMediaAutomaticUploadBinding = Omit<
  DeviceMediaAutomaticUploadOptions,
  'placedVersions' | 'prepared' | 'accountId'
> & {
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
  refreshGallery: ReturnType<typeof createDeviceMediaRefresh>['schedule'];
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
  resumeRun: (
    runId: string,
    progress: SyncProgressTracker,
    controller: AbortController,
    rediscover: boolean,
    baseline?: DeviceMediaBaseline
  ) => Promise<boolean>;
  releaseRun: () => void;
  setAutomaticEligibility: (callback: ((item: DeviceMediaUploadItem) => Promise<boolean>) | null) => void;
  retryItem: (id: string, waitForRun?: boolean) => void;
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
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const refresh = useMemo(
    () =>
      createDeviceMediaRefresh(
        queryClient,
        (id) => serversRef.current.find((server) => server.id === id)?.client.account?.id
      ),
    [queryClient]
  );
  useEffect(() => refresh.clear, [refresh]);
  const [collision, setCollision] = useState<DeviceMediaUploadCollision | null>(null);
  const [restored, setRestored] = useState(false);
  const itemsRef = useRef(items);
  const collisionRef = useRef(collision);
  const activeUploads = useRef(new Map<string, DeviceMediaUploadItem>());
  const drainRef = useRef<() => void>(() => {});
  const controllers = useRef(new Map<string, AbortController>());
  const prepared = useRef(new Map<string, DeviceMediaItemHashResult>());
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
  const activeRun = useRef<{
    runId: string;
    progress: SyncProgressTracker;
    controller: AbortController;
    baseline?: DeviceMediaBaseline;
  } | null>(null);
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
    // The minimized app may not render a frame. Settle from the queue itself
    // once the durable write is scheduled, including aborts and cancellations.
    if (durable) settleBatches(next);
  };

  const updateItem = (id: string, patch: Partial<DeviceMediaUploadItem>, durable = true) => {
    updateItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)), durable);
    if (!patch.status || (!isDeviceMediaUploadTerminal(patch.status) && patch.status !== 'failed')) return;
    const entry = itemsRef.current.find((item) => item.id === id);
    if (entry?.automatic && activeRun.current?.runId === entry.automatic.runId) {
      // The runner awaits these serialized writes again at batch settlement.
      void activeRun.current.progress.record([{ ...entry, item: entry.deviceItem }]).catch(() => undefined);
    }
  };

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

  const persistVerifiedUpload = async (
    item: DeviceMediaUploadItem,
    transfer: DeviceMediaTransferResult,
    installationId: string
  ) => {
    if (transfer.outcome !== 'committed' || !transfer.mediaId) return;
    await cacheVerifiedDeviceMediaItems([
      {
        installationId,
        accountId: item.accountId,
        serverId: item.serverId,
        item: transfer.hashed.item,
        mediaId: transfer.mediaId,
        receiptId: transfer.receiptId,
        placedAlbumIds: item.albumId && transfer.placement === 'placed' ? [item.albumId] : [],
        placementMappingIds: item.automatic && transfer.placement === 'placed' ? [item.automatic.mappingId] : [],
      },
    ]);
    publishDeviceMediaStatuses(item, [transfer.hashed.item.platformAssetId]);
    refresh.schedule(item);
  };

  const uploadItem = async (id: string) => {
    let item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || !canRunDeviceMediaUpload(item.status)) return;
    const queuedItem = item;
    const hashed = prepared.current.get(id);
    prepared.current.delete(id);
    const run = item.automatic && activeRun.current?.runId === item.automatic.runId ? activeRun.current : null;
    const server = serversRef.current.find((candidate) => candidate.id === queuedItem.serverId);
    if (
      (item.automatic && (!run || run.controller.signal.aborted)) ||
      !server ||
      server.client.status !== ClientStatus.LOGGED_IN ||
      server.client.account?.id !== queuedItem.accountId
    ) {
      updateItem(id, { status: 'suspended', error: t('errors.deviceMediaUploadSuspended') });
      return;
    }

    const controller = new AbortController();
    controllers.current.set(id, controller);
    const pause = () => controller.abort();
    run?.controller.signal.addEventListener('abort', pause);
    try {
      if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
      const installationId = await getDeviceMediaInstallationId();
      if (controller.signal.aborted) throw new DeviceMediaUnavailable();
      const transferOptions: Omit<DeviceMediaTransferOptions, 'allowDeletionOverride'> = {
        automatic: !!item.automatic,
        baseline:
          item.automatic && activeRun.current?.runId === item.automatic.runId ? activeRun.current.baseline : undefined,
        client: server.client,
        item: item.deviceItem,
        hashed,
        clientUploadId: item.clientUploadId,
        installationId,
        albumId: item.automatic?.requestPlacement === false ? undefined : item.albumId,
        collisionPolicy: item.automatic?.collisionPolicy,
        signal: controller.signal,
        shouldContinue: async () => {
          const current = itemsRef.current.find((candidate) => candidate.id === id);
          if (controller.signal.aborted) throw new DeviceMediaUnavailable();
          if (current?.automatic && (!automaticEligibility.current || !(await automaticEligibility.current(current)))) {
            return 'suspend';
          }
          return 'continue';
        },
        onState: (state) => updateItem(id, { status: state, error: undefined }, false),
        onHashed: (hashed) => {
          item = itemsRef.current.find((candidate) => candidate.id === id) ?? item;
          updateItem(
            id,
            {
              deviceItem: hashed.item,
              size: hashed.item.components.reduce((sum, component) => sum + (component.size ?? 0), 0),
              automatic: item?.automatic && {
                ...item.automatic,
                requestPlacement: item.automatic.placedVersion !== getDeviceMediaStatusVersion(hashed.item),
              },
            },
            false
          );
        },
        onSession: async (sessionId) => {
          if (!sessionId) {
            updateItem(id, { sessionId: undefined, checkpoint: undefined });
            return;
          }
          item = itemsRef.current.find((candidate) => candidate.id === id) ?? item;
          updateItem(id, {
            sessionId,
            checkpoint: item?.sessionId === sessionId ? item.checkpoint : undefined,
            status: 'uploading',
          });
          if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
        },
        onProgress: (progress) => updateItem(id, { progress }, false),
        onCheckpoint: async (checkpoint) => {
          updateItem(id, { checkpoint });
          if (!(await queueWrite.current)) throw new Error(t('errors.deviceMediaUploadPersist'));
        },
        resolveCollision: (collision) => awaitCollision(queuedItem, { ...collision }),
      };
      let transfer = await transferDeviceMediaItem({
        ...transferOptions,
        allowDeletionOverride: item.allowDeletionOverride,
      });
      if (
        transfer.outcome === 'blocked' &&
        transfer.errorKey === 'api.deviceMediaBackupAgainRequired' &&
        !item.automatic &&
        !item.allowDeletionOverride
      ) {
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
        item = itemsRef.current.find((candidate) => candidate.id === id) ?? item;
        transfer = await transferDeviceMediaItem({
          ...transferOptions,
          item: transfer.hashed.item,
          hashed: transfer.hashed,
          allowDeletionOverride: true,
        });
      }
      if (transfer.outcome === 'blocked') {
        if (item.automatic) {
          updateItem(id, {
            status: 'skipped',
            progress: 100,
            result: 'excluded',
            error: 'errors.deviceMediaSyncExcluded',
          });
          return;
        }
        throw new Error(t(transfer.errorKey ?? 'errors.deviceMediaUploadSingle'));
      }
      if (transfer.outcome === 'suspended') {
        updateItem(id, { status: 'suspended', error: t('deviceMedia.sync.waiting') });
        return;
      }
      if (transfer.outcome === 'canceled') {
        updateItem(id, { status: 'canceled', error: undefined });
        return;
      }
      item = itemsRef.current.find((candidate) => candidate.id === id) ?? item;
      if (transfer.outcome === 'committed' && !transfer.mediaId) throw new Error('errors.deviceMediaSyncFailed');
      await persistVerifiedUpload(item, transfer, installationId);
      updateItem(id, {
        status: transfer.outcome === 'committed' ? 'uploaded' : 'skipped',
        progress: 100,
        error: undefined,
        placement: transfer.placement,
        mediaId: transfer.mediaId,
        receiptId: transfer.receiptId,
        sessionId: undefined,
        checkpoint: undefined,
        collisionAction: transfer.collisionAction,
        result: transfer.outcome === 'committed' ? (transfer.deduplicated ? 'deduplicated' : 'uploaded') : 'excluded',
      });
    } catch (error) {
      const current = itemsRef.current.find((candidate) => candidate.id === id);
      if (
        run &&
        current?.status !== 'canceled' &&
        (run.controller.signal.aborted || error instanceof DeviceMediaUnavailable || isAbortError(error))
      ) {
        run.controller.abort();
        updateItem(id, { status: 'suspended', error: t('deviceMedia.sync.waiting') });
      } else if (controller.signal.aborted || isAbortError(error)) {
        if (current?.status !== 'suspended') {
          updateItem(id, { status: 'canceled', error: undefined });
        }
      } else {
        updateItem(id, {
          status: 'failed',
          error:
            error instanceof DeviceMediaUnavailable
              ? t('errors.deviceMediaUploadSingle')
              : error instanceof ApiError
                ? tApiErr(t, error, 'errors.deviceMediaUploadSingle')
                : error instanceof Error && error.message
                  ? error.message
                  : t('errors.deviceMediaUploadSingle'),
        });
      }
    } finally {
      run?.controller.signal.removeEventListener('abort', pause);
      controllers.current.delete(id);
    }
  };

  // A new photo batch can arrive while a video is still uploading. Fill free
  // slots on enqueue as well as settlement, using one owner per queue item.
  const drainQueue = () => {
    const active = activeUploads.current;
    while (active.size < 3) {
      const running = [...active.values()];
      if (running.some((item) => !item.automatic)) return;
      const hasVideo = running.some((item) => isDeviceMediaVideo(item.deviceItem));
      const next = itemsRef.current.find(
        (item) =>
          canRunDeviceMediaUpload(item.status) &&
          !active.has(item.id) &&
          (item.automatic || active.size === 0) &&
          (!hasVideo || !isDeviceMediaVideo(item.deviceItem))
      );
      if (!next) return;
      active.set(next.id, next);
      void uploadItem(next.id).finally(() => {
        active.delete(next.id);
        drainRef.current();
      });
    }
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
    const server = serversRef.current.find((candidate) => candidate.id === target.serverId);
    const accountId = server?.client.account?.id;
    if (!server || !accountId || (automatic && automatic.accountId !== accountId)) {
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
            item.status !== 'suspended' &&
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
      const duplicate = itemsRef.current.find(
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
      if (duplicate) {
        if (!automatic || duplicate.status !== 'suspended') return [];
        // Rediscovery confirmed this exact scope and component version still
        // needs transfer. Keep the saved upload ID and let start resolve offsets.
        return [{ ...duplicate, deviceItem, batchId, status: 'queued', error: undefined }];
      }
      return [
        {
          id: createId(),
          batchId,
          clientUploadId: automatic
            ? syncUploadId(automatic.runId, automatic.profileRevision, automatic.mappingId, deviceItem)
            : createId(),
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
    for (const entry of next) {
      const hash = automatic?.prepared.get(entry.deviceItem.id);
      if (hash?.complete) prepared.current.set(entry.id, hash);
    }
    updateItems((current) => {
      const manualActive = current.some((item) => !item.automatic && !isDeviceMediaUploadTerminal(item.status));
      const queued = new Set(next.map((item) => item.id));
      const keep = current.filter(
        (item) =>
          !queued.has(item.id) &&
          (!settledBatches.current.has(item.batchId) ||
            !isDeviceMediaUploadTerminal(item.status) ||
            (!item.automatic && manualActive))
      );
      return [...keep, ...next];
    });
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
    prepared.current.delete(id);
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || isDeviceMediaUploadTerminal(item.status)) return;
    controllers.current.get(id)?.abort();
    resolveCollision(id, 'cancel');
    const server = servers.find((candidate) => candidate.id === item.serverId);
    if (item.sessionId && server?.client.account?.id === item.accountId) {
      void server.client.gallery
        .cancelDeviceMediaUpload(item.sessionId)
        .catch((error) => console.warn('Failed to cancel device media upload session', error));
    }
    updateItem(id, cancelDeviceMediaUploadItem(item));
  };

  const cancelRemaining = () => {
    itemsRef.current
      .filter((item) => !item.automatic && !isDeviceMediaUploadTerminal(item.status))
      .forEach((item) => cancelItem(item.id));
  };

  const cancelRun = (runId: string) => {
    if (activeRun.current?.runId === runId) activeRun.current = null;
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

  const resumeRun = async (
    runId: string,
    progress: SyncProgressTracker,
    controller: AbortController,
    rediscover: boolean,
    baseline?: DeviceMediaBaseline
  ) => {
    activeRun.current = { runId, progress, controller, baseline };
    // A scheduled owner may have completed rows while this queue was offline.
    // Let the shared scan check access, versions and receipts before requeueing.
    if (rediscover) return true;
    const suspended = itemsRef.current.filter((item) => item.automatic?.runId === runId && item.status === 'suspended');
    if (!suspended.length) return true;
    progress.activity('uploading');
    await progress.record(suspended.map((item) => ({ item: item.deviceItem, status: 'queued' })));
    suspended.forEach((item) => settledBatches.current.delete(item.batchId));
    updateItems((current) =>
      current.map((item) =>
        item.automatic?.runId === runId && item.status === 'suspended'
          ? { ...item, status: 'queued' as const, error: undefined }
          : item
      )
    );
    void drainQueue();
    const resumedIds = new Set(suspended.map((item) => item.id));
    let waiting = false;
    for (const batchId of new Set(suspended.map((item) => item.batchId))) {
      const batch = await waitForBatch(batchId);
      const resumed = batch.filter((entry) => resumedIds.has(entry.id));
      await progress.record(resumed.map((entry) => ({ ...entry, item: entry.deviceItem })));
      if (resumed.some((entry) => entry.status === 'suspended')) waiting = true;
    }
    return !waiting;
  };

  const setAutomaticEligibility = (callback: ((item: DeviceMediaUploadItem) => Promise<boolean>) | null) => {
    automaticEligibility.current = callback;
  };

  const retryItem = (id: string, waitForRun = false) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || item.status !== 'failed') return;
    settledBatches.current.delete(item.batchId);
    updateItem(id, { status: waitForRun ? 'suspended' : 'queued', progress: 0, error: undefined });
    if (!waitForRun) void drainQueue();
  };

  useEffect(() => {
    let canceled = false;
    void readDeviceMediaUploadQueue<Omit<DeviceMediaUploadItem, 'progress'>>()
      .then((rows) => {
        if (canceled) return;
        const restoredItems = restoreDeviceMediaUploadQueue(
          rows.map((item) => ({
            ...item,
            status:
              item.automatic && !isDeviceMediaUploadTerminal(item.status) && item.status !== 'failed'
                ? ('suspended' as const)
                : item.status,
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
          prepared.current.delete(item.id);
          const controller = controllers.current.get(item.id);
          controller?.abort();
          if (controller && item.automatic) return item;
          return { ...item, status: 'suspended' as const, error: t('errors.deviceMediaUploadSuspended') };
        }
        if (item.status === 'suspended' && bound && !item.automatic) {
          settledBatches.current.delete(item.batchId);
          shouldDrain = true;
          return { ...item, status: 'queued' as const, error: undefined };
        }
        return item;
      })
    );
    if (shouldDrain || itemsRef.current.some((item) => item.status === 'queued')) void drainQueue();
  }, [restored, servers, t]);

  function settleBatches(items: DeviceMediaUploadItem[]) {
    const batches = new Map<string, DeviceMediaUploadItem[]>();
    items.forEach((item) => {
      const batch = batches.get(item.batchId) ?? [];
      batch.push(item);
      batches.set(item.batchId, batch);
    });
    for (const id of settledBatches.current.keys()) {
      if (!batches.has(id)) settledBatches.current.delete(id);
    }
    batches.forEach((batch, batchId) => {
      const settled =
        batch.length > 0 &&
        batch.every(
          (item) => isDeviceMediaUploadTerminal(item.status) || item.status === 'failed' || item.status === 'suspended'
        );
      if (!settled || settledBatches.current.has(batchId)) {
        return;
      }
      const completion = queueWrite.current
        .then(async (persisted) => {
          if (!persisted) throw new Error(t('errors.deviceMediaUploadPersist'));
          const uncertain = batch.filter((entry) => entry.status !== 'uploaded').map((entry) => entry.deviceItem);
          if (uncertain.length) {
            const ids = await reconcileUnconfirmedUploads(batch[0], uncertain);
            publishDeviceMediaStatuses(batch[0], ids);
          }
          return batch;
        })
        .finally(() => {
          refresh.schedule(batch[0]);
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
  }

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
        refreshGallery: refresh.schedule,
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
        releaseRun: () => {
          activeRun.current = null;
        },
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
