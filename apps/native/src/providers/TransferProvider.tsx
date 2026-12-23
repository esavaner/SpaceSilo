import type { TransferAction } from '@repo/shared/common';
import { createContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useRequiredContext } from '../hooks/useRequiredContext';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { useServerContext } from './ServerProvider';
import type { FileUploadCollision } from './FileUploadProvider';
import { useUploadCollision } from '../hooks/useUploadCollision';
import { LocalMessageError, tApiErr } from '../i18n/translate';
import { publishDeviceMediaStatuses } from '../lib/device-media-refresh';
import { invalidateDeviceMediaMatches } from '../lib/device-media-store';
import { groupUploadBatches, isUploadFinished } from '../utils/upload-summary';
import type { FileListItem } from '../utils/file-pages';
import type { MoveTarget } from '../utils/file-transfers';
import { fileTransferTask } from '../utils/server-file-transfer';
import type { TransferProgress } from '../utils/transfer-relay';
import { galleryTransferTask, type GalleryTransferItem } from '../utils/gallery-transfer';
import { createId } from '../utils/common';
import type { GroupLocation } from '../utils/group-transfers';

type Location = { serverId: string; accountId: string; label: string };
export type TransferJob = TransferProgress & {
  id: string;
  batchId: string;
  name: string;
  size?: number;
  source: Location;
  destination: Location;
  action: TransferAction;
} & (
    | { kind: 'files'; uri: string; path: string; run: ReturnType<typeof fileTransferTask> }
    | { kind: 'gallery'; mediaId: string; run: ReturnType<typeof galleryTransferTask> }
  );
type Batch = {
  action: TransferAction;
  labels: Map<string, string>;
} & (
  | { kind?: 'files'; items: FileListItem[]; target: MoveTarget }
  | { kind: 'gallery'; items: GalleryTransferItem[]; target: GroupLocation }
);

function active(job: TransferJob) {
  return !isUploadFinished(job.status);
}

export type TransferCollision = Omit<FileUploadCollision, 'kind'> & {
  kind: 'transfer';
  jobId: string;
  source: string;
  destination: string;
};

function useTransferQueue() {
  const { t } = useTranslation();
  const { servers, allServers } = useServerContext();
  const query = useQueryClient();
  const { collision, requestCollision, resolveCollision } = useUploadCollision<TransferCollision>();
  const notified = useRef(new Set<string>());
  const refreshes = useRef(new Map<string, { kind: TransferJob['kind']; servers: Set<string> }>());
  const [jobs, setJobs] = useState<TransferJob[]>([]);
  const running = useRef<{ id: string; controller: AbortController; canceled: boolean } | null>(null);
  const patch = (id: string, value: Partial<TransferProgress & { batchId: string }>) =>
    setJobs((list) => list.map((job) => (job.id === id ? { ...job, ...value } : job)));
  const resolve = (location: Location) =>
    servers.find((server) => server.id === location.serverId && server.client.account?.id === location.accountId)
      ?.client;
  const belongs = (job: TransferJob) =>
    [job.source, job.destination].every(({ serverId, accountId }) => {
      const server = allServers.find((candidate) => candidate.id === serverId);
      return server && (!server.client.account || server.client.account.id === accountId);
    });

  useEffect(() => () => running.current?.controller.abort(), []);
  useEffect(() => {
    if (jobs.some((job) => !belongs(job))) setJobs(jobs.filter(belongs));
    if (running.current) {
      const current = jobs.find((job) => job.id === running.current?.id);
      if (!current || !resolve(current.source) || !resolve(current.destination)) running.current.controller.abort();
      return;
    }
    for (const [batchId, batch] of refreshes.current) {
      if (jobs.some((job) => job.batchId === batchId && active(job) && belongs(job))) continue;
      refreshes.current.delete(batchId);
      const resources =
        batch.kind === 'gallery'
          ? ['gallery', 'albums', 'album-search', 'server-gallery-stats', 'media-info', 'trash']
          : ['files', 'file-search', 'server-file-storage', 'trash'];
      for (const serverId of batch.servers) {
        for (const resource of resources) void query.invalidateQueries({ queryKey: [resource, serverId] });
      }
    }
    const job = jobs.find((job) => job.status === 'queued' && belongs(job));
    if (!job) return;
    const { id, source, destination } = job;
    const from = resolve(source);
    const to = resolve(destination);
    if (!from || !to) {
      patch(id, { status: 'failed', error: new LocalMessageError('transfers.reconnect') });
      return;
    }
    const controller = new AbortController();
    const attempt = { id, controller, canceled: false };
    running.current = attempt;
    patch(id, { status: 'checking', error: undefined });
    const update = (value: Partial<TransferProgress>) => patch(id, value);
    const task =
      job.kind === 'gallery'
        ? job.run(from.galleryTransfer, to.galleryTransfer, controller.signal, update)
        : job.run(from.fileTransfer, to.fileTransfer, controller.signal, update, async (request) => {
            const { signal } = controller;
            const check = await to.files.checkUpload(request, signal);
            if (!check.collision || signal.aborted) return;
            patch(id, { status: 'collision' });
            const promptId = createId();
            const abort = () => resolveCollision(promptId, 'cancel');
            signal.addEventListener('abort', abort);
            try {
              const choice = await requestCollision({
                ...check,
                id: promptId,
                jobId: id,
                name: request.name,
                kind: 'transfer',
                canReplace: false,
                source: source.label + ' /' + job.uri,
                destination: destination.label + ' /' + job.path,
              });
              if (choice === 'replace') throw new LocalMessageError('api.filesUploadCollision');
              if (choice === 'cancel' && !signal.aborted) {
                setJobs((list) =>
                  list.map((other) =>
                    other.batchId === job.batchId && other.status === 'queued'
                      ? { ...other, status: 'canceled' }
                      : other
                  )
                );
              }
              return choice;
            } finally {
              signal.removeEventListener('abort', abort);
            }
          });
    void task
      .catch((error) => {
        if (attempt.canceled) patch(id, { status: 'canceled' });
        else
          patch(id, {
            status: 'failed',
            error: controller.signal.aborted ? new LocalMessageError('transfers.reconnect') : error,
          });
      })
      .finally(() => {
        running.current = null;
        // Even a dropped response can hide a change. Keep both servers until the batch settles.
        const batch = refreshes.current.get(job.batchId) ?? { kind: job.kind, servers: new Set<string>() };
        batch.servers.add(source.serverId).add(destination.serverId);
        refreshes.current.set(job.batchId, batch);
        if (job.kind === 'gallery' && job.action === 'move') {
          void invalidateDeviceMediaMatches(source.serverId, source.accountId, [job.mediaId])
            .then((ids) => publishDeviceMediaStatuses(source, ids))
            .catch(() => toast.error('phoneCheckFailed', t('phone.checkFailed')));
        }
        // Advance even if this job was removed during an account change.
        setJobs((list) => [...list]);
      });
  });

  const enqueue = (request: Batch) => {
    const { items, target, action, labels } = request;
    const locate = ({ serverId, groupId }: GroupLocation) => ({
      serverId,
      accountId: servers.find((server) => server.id === serverId)!.client.account!.id,
      label: labels.get(serverId + ':' + groupId) ?? groupId,
    });
    const destination = locate(target);
    const batchId = createId();
    const base = (item: GroupLocation & { name: string }) => ({
      id: createId(),
      batchId,
      name: item.name,
      source: locate(item),
      destination,
      action,
      status: 'queued' as const,
      progress: 0,
    });
    const batch =
      request.kind === 'gallery'
        ? request.items.map<TransferJob>((item) => ({
            ...base(item),
            kind: 'gallery',
            mediaId: item.mediaId,
            run: galleryTransferTask(item, request.target, action),
          }))
        : request.items.map<TransferJob>((item) => ({
            ...base(item),
            kind: 'files',
            uri: item.uri,
            path: request.target.path,
            size: item.isDirectory ? undefined : item.size,
            run: fileTransferTask(item, request.target, action),
          }));
    setJobs((list) => [...list, ...batch]);
    toast.info(
      'transferStarted',
      t(request.kind === 'gallery' ? 'gallery.transfer.started' : 'transfers.started', { count: items.length }),
      { id: batchId }
    );
  };
  const cancel = (id?: string) => {
    const current = running.current;
    if (current && (!id || id === current.id)) {
      current.canceled = true;
      current.controller.abort();
    }
    setJobs((list) =>
      list.map((job) => ((!id || job.id === id) && job.status === 'queued' ? { ...job, status: 'canceled' } : job))
    );
  };
  const retry = (id: string) => {
    if (jobs.some((job) => job.id === id && ['failed', 'canceled'].includes(job.status)))
      patch(id, { status: 'queued', batchId: createId(), error: undefined });
  };
  const dismiss = () => setJobs((list) => list.filter(active));
  const visible = jobs.filter(
    (job) =>
      belongs(job) &&
      [job.source, job.destination].every(
        (location) =>
          allServers.find((server) => server.id === location.serverId)?.client.account?.id === location.accountId
      )
  );
  const prompt = collision && visible.some((job) => job.id === collision.jobId) ? collision : null;
  useEffect(() => {
    const displayed = new Set(visible);
    for (const [batchId, batch] of groupUploadBatches(jobs)) {
      if (notified.current.has(batchId) || batch.some((job) => active(job) || !displayed.has(job))) continue;
      notified.current.add(batchId);
      const { action, destination } = batch[0];
      const completed = batch.filter((job) => job.status === 'moved' || job.status === 'copied').length;
      const failed = batch.filter((job) => job.status === 'failed');
      const skipped = batch.filter((job) => job.status === 'skipped').length;
      const canceled = batch.filter((job) => job.status === 'canceled').length;
      const cleanup = batch.some((job) => action === 'move' && job.filePath && job.status !== 'moved');
      const message = [
        completed &&
          t(action === 'move' ? 'files.moveSummary' : 'files.copySummary', {
            count: completed,
            path: batch[0].kind === 'gallery' ? destination.label : destination.label + ' /' + batch[0].path,
          }),
        skipped && t('files.skipped', { count: skipped }),
        canceled && t('transfers.stopped', { count: canceled }),
        failed.length && t('files.transferFailed', { count: failed.length }),
        cleanup ? t('transfers.cleanupPending') : failed.length && tApiErr(t, failed[0].error, 'transfers.interrupted'),
      ]
        .filter(Boolean)
        .join(' · ');
      const accounts = new Set([`${destination.serverId}:${destination.accountId}`]);
      for (const { source } of batch) accounts.add(`${source.serverId}:${source.accountId}`);
      const options = { id: batchId, accounts: [...accounts] };
      if (failed.length || cleanup) toast.error('transferFailed', message, options);
      else if (canceled || skipped) toast.info(completed ? 'transferFinished' : 'transferSkipped', message, options);
      else toast.success('transferFinished', message, options);
    }
  }, [jobs, visible, t]);
  return { jobs: visible, enqueue, cancel, retry, dismiss, collision: prompt, resolveCollision };
}

const TransferContext = createContext<ReturnType<typeof useTransferQueue> | null>(null);
export const useTransfers = () => useRequiredContext(TransferContext, 'TransferProvider');

export function TransferProvider({ children }: PropsWithChildren) {
  const value = useTransferQueue();
  return <TransferContext value={value}>{children}</TransferContext>;
}
