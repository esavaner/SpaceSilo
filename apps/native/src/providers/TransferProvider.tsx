import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { useServerContext } from './ServerProvider';
import type { FileUploadCollision } from './FileUploadProvider';
import { useUploadCollision } from '../hooks/useUploadCollision';
import { LocalMessageError, tApiErr } from '../i18n/translate';
import { groupUploadBatches, isUploadFinished } from '../utils/upload-summary';
import type { FileListItem } from '../utils/file-pages';
import type { MoveTarget } from '../utils/file-transfers';
import { fileTransferTask, type TransferProgress } from '../utils/server-file-transfer';
import { createId } from '../utils/common';
import type { TransferAction } from '../utils/group-transfers';

type Location = { serverId: string; accountId: string; label: string };
export type TransferJob = TransferProgress & {
  id: string;
  batchId: string;
  name: string;
  size?: number;
  source: Location;
  destination: Location;
  action: TransferAction;
  uri: string;
  path: string;
  run: ReturnType<typeof fileTransferTask>;
};
type Batch = {
  items: FileListItem[];
  action: TransferAction;
  target: MoveTarget;
  labels: Map<string, string>;
};

function active(job: TransferJob) {
  return !isUploadFinished(job.status);
}

export type TransferCollision = Omit<FileUploadCollision, 'kind'> & {
  kind: 'transfer';
  jobId: string;
  source: string;
  destination: string;
};

type Queue = {
  jobs: TransferJob[];
  collision: TransferCollision | null;
  resolveCollision: ReturnType<typeof useUploadCollision>['resolveCollision'];
  enqueue: (batch: Batch) => void;
  cancel: (id?: string) => void;
  retry: (id: string) => void;
  dismiss: () => void;
};

const TransferContext = createContext<Queue | undefined>(undefined);

export function useTransfers() {
  const transfers = useContext(TransferContext);
  if (!transfers) throw new Error('TransferProvider missing');
  return transfers;
}

export function TransferProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { servers, allServers } = useServerContext();
  const query = useQueryClient();
  const { collision, requestCollision, resolveCollision } = useUploadCollision<TransferCollision>();
  const notified = useRef(new Set<string>());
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
    void job
      .run(
        from.fileTransfer,
        to.fileTransfer,
        controller.signal,
        (value) => patch(id, value),
        async (request) => {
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
                  other.batchId === job.batchId && other.status === 'queued' ? { ...other, status: 'canceled' } : other
                )
              );
            }
            return choice;
          } finally {
            signal.removeEventListener('abort', abort);
          }
        }
      )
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
        // A dropped response can hide a completed rename on either server.
        for (const serverId of new Set([source.serverId, destination.serverId])) {
          for (const resource of ['files', 'file-search', 'server-file-storage', 'trash'])
            void query.invalidateQueries({ queryKey: [resource, serverId] });
        }
        // Advance even if this job was removed during an account change.
        setJobs((list) => [...list]);
      });
  });

  const enqueue = ({ items, target, action, labels }: Batch) => {
    const locate = ({ serverId, groupId }: MoveTarget | FileListItem) => ({
      serverId,
      accountId: servers.find((server) => server.id === serverId)!.client.account!.id,
      label: labels.get(serverId + ':' + groupId) ?? groupId,
    });
    const destination = locate(target);
    const batchId = createId();
    const batch = items.map<TransferJob>((item) => ({
      id: createId(),
      batchId,
      name: item.name,
      size: item.isDirectory ? undefined : item.size,
      source: locate(item),
      destination,
      action,
      uri: item.uri,
      path: target.path,
      run: fileTransferTask(item, target, action),
      status: 'queued',
      progress: 0,
    }));
    setJobs((list) => [...list, ...batch]);
    toast.info(t('transfers.started', { count: items.length }), { id: batchId });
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
      const { action, destination, path } = batch[0];
      const completed = batch.filter((job) => job.status === 'moved' || job.status === 'copied').length;
      const failed = batch.filter((job) => job.status === 'failed');
      const skipped = batch.filter((job) => job.status === 'skipped').length;
      const canceled = batch.filter((job) => job.status === 'canceled').length;
      const cleanup = batch.some((job) => action === 'move' && job.filePath && job.status !== 'moved');
      const message = [
        completed &&
          t(action === 'move' ? 'files.moveSummary' : 'files.copySummary', {
            count: completed,
            path: destination.label + ' /' + path,
          }),
        skipped && t('files.skipped', { count: skipped }),
        canceled && t('transfers.stopped', { count: canceled }),
        failed.length && t('files.transferFailed', { count: failed.length }),
        cleanup ? t('transfers.cleanupPending') : failed.length && tApiErr(t, failed[0].error, 'transfers.interrupted'),
      ]
        .filter(Boolean)
        .join(' · ');
      toast[failed.length || cleanup ? 'error' : canceled || skipped ? 'info' : 'success'](message, { id: batchId });
    }
  }, [jobs, visible, t]);
  return (
    <TransferContext.Provider
      value={{ jobs: visible, enqueue, cancel, retry, dismiss, collision: prompt, resolveCollision }}
    >
      {children}
    </TransferContext.Provider>
  );
}
