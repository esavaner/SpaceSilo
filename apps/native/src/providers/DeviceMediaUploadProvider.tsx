import { useQueryClient } from '@tanstack/react-query';
import { isRecord, readApiMessage } from '@repo/shared/common';
import { toast } from '@/lib/toast';
import { createContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { useRequiredContext } from '../hooks/useRequiredContext';
import { createDeviceMediaRefresh, publishDeviceMediaStatuses } from '@/lib/device-media-refresh';
import { useTranslation } from 'react-i18next';
import { syncUploadId } from '@/lib/device-media-sync-policy';
import { DeviceMediaUnavailable } from '@/lib/device-media-request';
import { ApiError, ClientStatus } from '@/api/_client';
import { useServerContext } from '@/providers/ServerProvider';
import type { SyncRun } from '@/lib/device-media-sync-attempt';
import { DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID } from '@/utils/device-media-sync-state';
import {
  getDeviceMediaItemSourceIdentity,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from '@/lib/device-media-library';
import {
  isDeviceMediaVideo,
  transferDeviceMediaItem,
  type DeviceMediaTransferOptions,
  type DeviceMediaSyncUploadResult,
  type DeviceMediaSyncRunnerOptions,
} from '@/lib/device-media-sync-runner';
import {
  readDeviceMediaUploadQueue,
  supportsDeviceMediaStore,
  writeDeviceMediaUploadQueue,
} from '@/lib/device-media-store';
import { getDeviceMediaInstallationId } from '@/utils/device-media-identity';
import { useUploadCollision } from '@/hooks/useUploadCollision';
import { groupUploadBatches, isUploadFinished } from '@/utils/upload-summary';
import { notifyUpload } from '../lib/upload-notification';
import { createId } from '@/utils/common';
import { LocalMessageError } from '@/i18n/translate';
import { cacheCommittedUpload, reconcileUnconfirmedUploads } from '@/utils/device-media-status-cache';
import {
  isDeviceMediaUploadTerminal,
  restoreDeviceMediaUploadQueue,
  type DeviceMediaUploadStatus,
} from '@/utils/device-media-upload-state';

type DeviceMediaUploadTarget = {
  serverId: string;
  albumId?: string;
};

type DeviceMediaAutomaticScope = {
  runId: string;
  mappingId: string;
  profileRevision: number;
  collisionPolicy: 'rename' | 'skip';
};

type DeviceMediaAutomaticUploadOptions = DeviceMediaAutomaticScope & {
  accountId: string;
  prepared: ReadonlyMap<string, DeviceMediaItemHashResult>;
  placedVersions: ReadonlyMap<string, string>;
};

export type DeviceMediaUploadCollision = {
  id: string;
  name: string;
  kind: 'filename' | 'deleted';
  suggestedName: string;
  canReplace: boolean;
};

export type DeviceMediaUploadItem = DeviceMediaUploadTarget &
  Omit<DeviceMediaSyncUploadResult, 'item' | 'status'> & {
    id: string;
    batchId: string;
    clientUploadId: string;
    sourceIdentity: string;
    accountId: string;
    deviceItem: DeviceMediaItem;
    sessionId?: string;
    checkpoint?: { componentId: string; bytesReceived: number };
    name: string;
    size: number;
    progress: number;
    status: DeviceMediaUploadStatus;
    allowDeletionOverride?: boolean;
    automatic?: DeviceMediaAutomaticScope & { placedVersion?: string };
  };

type Batch = DeviceMediaUploadItem[];
type ActiveUpload = { item: DeviceMediaUploadItem; controller: AbortController };

const syncResult = (entry: DeviceMediaUploadItem): DeviceMediaSyncUploadResult => ({
  item: entry.deviceItem,
  status: entry.status,
  error: entry.error,
  placement: entry.placement,
  collisionAction: entry.collisionAction,
  result: entry.result,
  mediaId: entry.mediaId,
  receiptId: entry.receiptId,
});

const itemSize = (item: DeviceMediaItem) => item.components.reduce((sum, component) => sum + (component.size ?? 0), 0);

function belongsToRun(item: DeviceMediaUploadItem, run: SyncRun) {
  const { automatic } = item;
  const { profile } = run;
  return (
    automatic?.runId === run.runId &&
    item.serverId === profile.serverId &&
    item.accountId === profile.accountId &&
    automatic.profileRevision === profile.revision &&
    (automatic.mappingId === DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID ||
      profile.mappings.some((mapping) => mapping.id === automatic.mappingId))
  );
}

function useDeviceUploadQueue() {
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
  const { collision, requestCollision, resolveCollision } = useUploadCollision<DeviceMediaUploadCollision>();
  const [restored, setRestored] = useState(false);
  const itemsRef = useRef(items);
  const activeUploads = useRef(new Map<string, ActiveUpload>());
  const drainRef = useRef<() => void>(() => {});
  const prepared = useRef(new Map<string, DeviceMediaItemHashResult>());
  const batchWaiters = useRef(new Map<string, ((completion: Promise<Batch>) => void)[]>());
  const activeRun = useRef<SyncRun | null>(null);
  const settledBatches = useRef(new Map<string, Promise<Batch>>());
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
          toast.error('uploadQueueSaveFailed', t('phone.upload.saveFailed'));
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
    if (!patch.status || !isUploadFinished(patch.status)) return;
    const entry = itemsRef.current.find((item) => item.id === id);
    if (entry?.automatic && activeRun.current?.runId === entry.automatic.runId) {
      // The runner awaits these serialized writes again at batch settlement.
      void activeRun.current.progress.record([syncResult(entry)]).catch(() => undefined);
    }
  };

  const awaitCollision = (item: DeviceMediaUploadItem, next: Omit<DeviceMediaUploadCollision, 'id' | 'name'>) => {
    updateItem(item.id, { status: 'collision' }, false);
    return requestCollision({ id: item.id, name: item.name, ...next });
  };

  const uploadItem = async ({ item, controller }: ActiveUpload) => {
    const { id } = item;
    const hashed = prepared.current.get(id);
    prepared.current.delete(id);
    const run = item.automatic && activeRun.current;
    const server = serversRef.current.find((candidate) => candidate.id === item.serverId);
    if (
      (item.automatic &&
        (!run || run.controller.signal.aborted || server?.client !== run.client || !belongsToRun(item, run))) ||
      !server ||
      server.client.status !== ClientStatus.LOGGED_IN ||
      server.client.account?.id !== item.accountId
    ) {
      updateItem(id, { status: 'suspended', error: 'phone.upload.suspended' });
      return;
    }

    const pause = () => controller.abort();
    run?.controller.signal.addEventListener('abort', pause);
    try {
      if (!(await queueWrite.current)) throw new LocalMessageError('phone.upload.saveFailed');
      const installationId = await getDeviceMediaInstallationId();
      if (controller.signal.aborted) throw new DeviceMediaUnavailable();
      const transferOptions: DeviceMediaTransferOptions = {
        automatic: !!item.automatic,
        allowDeletionOverride: item.allowDeletionOverride,
        runId: item.automatic?.runId,
        baseline: run?.baseline,
        client: server.client,
        item: item.deviceItem,
        hashed,
        clientUploadId: item.clientUploadId,
        installationId,
        albumId: item.albumId,
        placedVersion: item.automatic?.placedVersion,
        collisionPolicy: item.automatic?.collisionPolicy,
        signal: controller.signal,
        shouldContinueHash: run?.shouldContinueHash,
        shouldContinue: async () => {
          if (controller.signal.aborted) throw new DeviceMediaUnavailable();
          if (run && !(await run.canContinue())) return 'suspend';
          return 'continue';
        },
        onState: (state) => updateItem(id, { status: state, error: undefined }, false),
        onHashed: ({ item: deviceItem }) => updateItem(id, { deviceItem, size: itemSize(deviceItem) }, false),
        onSession: async (sessionId) => {
          updateItem(id, {
            sessionId,
            checkpoint: item.sessionId === sessionId ? item.checkpoint : undefined,
            status: 'uploading',
          });
          if (!(await queueWrite.current)) throw new LocalMessageError('phone.upload.saveFailed');
        },
        onProgress: (progress) => updateItem(id, { progress }, false),
        onCheckpoint: async (checkpoint) => {
          run?.acknowledged();
          updateItem(id, { checkpoint });
          if (!(await queueWrite.current)) throw new LocalMessageError('phone.upload.saveFailed');
        },
        resolveCollision: (collision) => awaitCollision(item, collision),
      };
      let transfer = await transferDeviceMediaItem(transferOptions);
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
        transfer = await transferDeviceMediaItem({
          ...transferOptions,
          item: transfer.hashed.item,
          hashed: transfer.hashed,
          allowDeletionOverride: true,
        });
      }
      if (transfer.outcome !== 'suspended' && transfer.outcome !== 'canceled') run?.acknowledged();
      if (transfer.outcome === 'blocked') {
        if (item.automatic) {
          updateItem(id, {
            status: 'skipped',
            progress: 100,
            result: 'excluded',
            error: 'sync.excluded',
          });
          return;
        }
        updateItem(id, {
          status: 'failed',
          error: readApiMessage(transfer.errorKey)?.message ?? 'phone.upload.failed',
        });
        return;
      }
      if (transfer.outcome === 'suspended') {
        updateItem(id, { status: 'suspended', error: 'sync.waiting' });
        return;
      }
      if (transfer.outcome === 'canceled') {
        updateItem(id, { status: 'canceled', error: undefined });
        return;
      }
      if (transfer.outcome === 'committed') {
        refresh.schedule(item);
        await cacheCommittedUpload(item, installationId, transfer, item.albumId, item.automatic?.mappingId);
        publishDeviceMediaStatuses(item, [transfer.hashed.item.platformAssetId]);
      }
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
      const aborted = isRecord(error) && error.name === 'AbortError';
      if (
        run &&
        current?.status !== 'canceled' &&
        (run.controller.signal.aborted || error instanceof DeviceMediaUnavailable || aborted)
      ) {
        run.controller.abort();
        updateItem(id, { status: 'suspended', error: 'sync.waiting' });
      } else if (controller.signal.aborted || aborted) {
        if (current?.status !== 'suspended') {
          updateItem(id, { status: 'canceled', error: undefined });
        }
      } else {
        updateItem(id, {
          status: 'failed',
          error:
            error instanceof LocalMessageError
              ? error.key
              : error instanceof ApiError
                ? (error.responseBody?.message ?? 'phone.upload.failed')
                : 'phone.upload.failed',
        });
      }
    } finally {
      run?.controller.signal.removeEventListener('abort', pause);
    }
  };

  // A new photo batch can arrive while a video is still uploading. Fill free
  // slots on enqueue as well as settlement, using one owner per queue item.
  const drainQueue = () => {
    const active = activeUploads.current;
    while (active.size < 3) {
      const running = [...active.values()];
      if (running.some(({ item }) => !item.automatic)) return;
      const hasVideo = running.some(({ item }) => isDeviceMediaVideo(item.deviceItem));
      const next = itemsRef.current.find(
        (item) =>
          item.status === 'queued' &&
          !active.has(item.id) &&
          (item.automatic || active.size === 0) &&
          (!hasVideo || !isDeviceMediaVideo(item.deviceItem))
      );
      if (!next) return;
      const upload = { item: next, controller: new AbortController() };
      active.set(next.id, upload);
      void uploadItem(upload).finally(() => {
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
      if (!automatic) toast.error('uploadQueueSaveFailed', t('phone.upload.saveFailed'));
      return null;
    }
    const server = serversRef.current.find((candidate) => candidate.id === target.serverId);
    const accountId = server?.client.account?.id;
    if (!server || !accountId || (automatic && automatic.accountId !== accountId)) {
      if (!automatic) toast.error('uploadTargetMissing', t('phone.upload.target'));
      return null;
    }
    // A failed batch can still be awaited. A suspended entry can be resumed
    // under a new batch, but only in the same account, scope and revision.
    const batches = new Map<string, string>();
    const pending = new Map<string, DeviceMediaUploadItem>();
    for (const entry of itemsRef.current) {
      if (
        entry.serverId !== target.serverId ||
        entry.accountId !== accountId ||
        entry.albumId !== target.albumId ||
        Boolean(entry.automatic) !== Boolean(automatic) ||
        entry.automatic?.runId !== automatic?.runId ||
        entry.automatic?.mappingId !== automatic?.mappingId ||
        entry.automatic?.profileRevision !== automatic?.profileRevision ||
        isDeviceMediaUploadTerminal(entry.status)
      )
        continue;
      const key = entry.sourceIdentity;
      if (automatic && entry.status !== 'suspended' && !batches.has(key)) batches.set(key, entry.batchId);
      if (entry.status !== 'failed' && !pending.has(key)) pending.set(key, entry);
    }
    const identities = selected.map(getDeviceMediaItemSourceIdentity);
    const existing = batches.get(identities[0]);
    if (existing && identities.every((key) => batches.get(key) === existing)) return existing;

    const batchId = createId();
    const next = selected.flatMap<DeviceMediaUploadItem>((deviceItem, index) => {
      const sourceIdentity = identities[index];
      const duplicate = pending.get(sourceIdentity);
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
          size: itemSize(deviceItem),
          progress: 0,
          status: 'queued',
          automatic: automatic
            ? {
                runId: automatic.runId,
                mappingId: automatic.mappingId,
                profileRevision: automatic.profileRevision,
                collisionPolicy: automatic.collisionPolicy,
                placedVersion: automatic.placedVersions.get(deviceItem.id),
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
    if (!automatic) toast.info('uploadStarted', t('phone.upload.started', { count: next.length }));
    void drainQueue();
    return batchId;
  };

  const waitForBatch = (batchId: string) => {
    const settled = settledBatches.current.get(batchId);
    if (settled) return settled;
    return new Promise<Batch>((resolve) => {
      const waiters = batchWaiters.current.get(batchId) ?? [];
      waiters.push(resolve);
      batchWaiters.current.set(batchId, waiters);
    });
  };

  const cancelItem = (id: string) => {
    prepared.current.delete(id);
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (!item || isDeviceMediaUploadTerminal(item.status)) return;
    activeUploads.current.get(id)?.controller.abort();
    resolveCollision(id, 'cancel');
    const server = servers.find((candidate) => candidate.id === item.serverId);
    if (item.sessionId && server?.client.account?.id === item.accountId) {
      void server.client.gallery
        .cancelDeviceMediaUpload(item.sessionId)
        .catch((error) => console.warn('Failed to cancel device media upload session', error));
    }
    updateItem(id, { status: 'canceled', error: undefined });
  };

  const cancelMatching = (matches: (item: DeviceMediaUploadItem) => boolean) => {
    for (const item of itemsRef.current) {
      if (!isDeviceMediaUploadTerminal(item.status) && matches(item)) cancelItem(item.id);
    }
  };

  const cancelRemaining = () => cancelMatching((item) => !item.automatic);
  const cancelAutomatic = () => cancelMatching((item) => !!item.automatic);
  const cancelMapping = (mappingId: string) => cancelMatching((item) => item.automatic?.mappingId === mappingId);
  const releaseRun = () => {
    if (activeRun.current) refresh.flush(activeRun.current.profile);
    activeRun.current = null;
  };
  const cancelRun = (runId: string) => {
    const run = activeRun.current;
    if (run?.runId === runId) activeRun.current = null;
    cancelMatching((item) => item.automatic?.runId === runId);
    if (run?.runId === runId) refresh.flush(run.profile);
  };

  const resumeRun = async (run: SyncRun, rediscover: boolean) => {
    const { runId, progress } = run;
    activeRun.current = run;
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
      await progress.record(resumed.map(syncResult));
      if (resumed.some((entry) => entry.status === 'suspended')) waiting = true;
    }
    return !waiting;
  };

  const prepareUploads = async (
    run: SyncRun,
    rediscover: boolean
  ): Promise<DeviceMediaSyncRunnerOptions['uploadBatch'] | null> => {
    if (!(await resumeRun(run, rediscover))) return null;
    const { runId, profile } = run;
    return async (items, scope, prepared, _workers, placedVersions) => {
      const batchId = startUploads(
        items,
        { serverId: profile.serverId, albumId: scope.mapping?.targetAlbumId },
        {
          runId,
          mappingId: scope.id,
          accountId: profile.accountId,
          profileRevision: profile.revision,
          collisionPolicy: profile.collisionPolicy,
          prepared,
          placedVersions,
        }
      );
      if (!batchId) throw new DeviceMediaUnavailable();
      return (await waitForBatch(batchId)).map(syncResult);
    };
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
            status: item.automatic && !isUploadFinished(item.status) ? ('suspended' as const) : item.status,
            progress: item.status === 'uploaded' || item.status === 'skipped' ? 100 : 0,
          }))
        );
        durableItems.current = persistedItems.current = new Map(restoredItems.map((item) => [item.id, item]));
        itemsRef.current = restoredItems;
        // Reconcile finished rows without replaying old notifications on each launch.
        settleBatches(restoredItems, true);
        setItems(restoredItems);
        setRestored(true);
      })
      .catch((error) => {
        if (canceled) return;
        console.error('Failed to restore device media upload queue', error);
        toast.error('uploadQueueSaveFailed', t('phone.upload.saveFailed'));
      });
    return () => {
      canceled = true;
    };
  }, []);

  useEffect(() => {
    if (!restored) return;
    updateItems((current) =>
      current.map((item) => {
        const server = servers.find((candidate) => candidate.id === item.serverId);
        const bound = server?.client.status === ClientStatus.LOGGED_IN && server.client.account?.id === item.accountId;
        if (!isUploadFinished(item.status) && !bound) {
          prepared.current.delete(item.id);
          const controller = activeUploads.current.get(item.id)?.controller;
          controller?.abort();
          if (controller && item.automatic) return item;
          return { ...item, status: 'suspended' as const, error: 'phone.upload.suspended' };
        }
        if (item.status === 'suspended' && bound && !item.automatic) {
          settledBatches.current.delete(item.batchId);
          return { ...item, status: 'queued' as const, error: undefined };
        }
        return item;
      })
    );
    drainQueue();
  }, [restored, servers]);

  function settleBatches(items: DeviceMediaUploadItem[], restoring = false) {
    const batches = groupUploadBatches(items);
    for (const id of settledBatches.current.keys()) {
      if (!batches.has(id)) settledBatches.current.delete(id);
    }
    batches.forEach((batch, batchId) => {
      if (
        settledBatches.current.has(batchId) ||
        batch.some((item) => !isUploadFinished(item.status) && item.status !== 'suspended')
      )
        return;
      const target = batch[0];
      // If the finalize reply was lost, Core may already have committed.
      if (!restoring && batch.some((item) => item.sessionId && item.status !== 'uploaded' && item.status !== 'skipped'))
        refresh.schedule(target);
      const completion = queueWrite.current
        .then(async (persisted) => {
          if (!persisted) throw new LocalMessageError('phone.upload.saveFailed');
          const uncertain = batch.filter((entry) => entry.status !== 'uploaded').map((entry) => entry.deviceItem);
          if (uncertain.length) {
            const ids = await reconcileUnconfirmedUploads(batch[0], uncertain);
            publishDeviceMediaStatuses(batch[0], ids);
          }
          return batch;
        })
        .finally(() => {
          // Automatic batches are just parts of a single run. Flush once on release.
          if (!restoring && (!target.automatic || target.automatic.runId !== activeRun.current?.runId))
            refresh.flush(target);
        });
      settledBatches.current.set(batchId, completion);
      batchWaiters.current.get(batchId)?.forEach((resolve) => resolve(completion));
      batchWaiters.current.delete(batchId);
      void completion.catch((error) => {
        console.error('Failed to persist verified device media uploads', error);
        toast.error('uploadQueueSaveFailed', t('phone.upload.saveFailed'));
      });
      if (restoring || batch.some((item) => item.automatic)) return;
      const server = serversRef.current.find((candidate) => candidate.id === batch[0].serverId);
      notifyUpload(t, queryClient, server, 'phone', batch);
    });
  }

  useEffect(
    () => () => {
      activeUploads.current.forEach(({ controller }) => controller.abort());
      batchWaiters.current.clear();
    },
    []
  );

  const manualItems = items.filter((item) => !item.automatic);
  const hasActiveUploads = manualItems.some((item) => !isUploadFinished(item.status));

  return {
    items,
    manualItems,
    galleryRefresh: refresh,
    restored,
    collision,
    hasActiveUploads,
    startUploads,
    cancelItem,
    cancelRemaining,
    cancelRun,
    cancelMapping,
    cancelAutomatic,
    prepareUploads,
    releaseRun,
    retryItem,
    resolveCollision,
  };
}

const DeviceMediaUploadContext = createContext<ReturnType<typeof useDeviceUploadQueue> | null>(null);
export const useDeviceMediaUpload = () => useRequiredContext(DeviceMediaUploadContext, 'DeviceMediaUploadProvider');

export function DeviceMediaUploadProvider({ children }: PropsWithChildren) {
  const value = useDeviceUploadQueue();
  return <DeviceMediaUploadContext value={value}>{children}</DeviceMediaUploadContext>;
}
