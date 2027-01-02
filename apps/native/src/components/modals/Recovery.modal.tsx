import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  backupCategories,
  backupOption,
  normalizeServerUrl,
  recoveryBytes,
  recoveryPublished,
  type RecoveryPoint,
  type RecoveryReview,
  type RecoveryStatus,
} from '@repo/shared/common';
import { Button, ErrorMessage, LoadingState, Modal, ModalButtons, Select, Text, useModal } from '@repo/shared/native';
import { CompactStack, SecondaryText } from '@/components/layout';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import type { ServerConnectionWithClient as Server } from '@/providers/ServerProvider';
import type { BackupPair } from '@/utils/backup-pairs';
import { fileSize } from '@/utils/common';
import { snapshotDateTimeFormatter } from '@/utils/dates';
import { fileResources, galleryResources, invalidateServerQueries } from '@/utils/list-state';

type Props = { servers: Server[]; pairs: BackupPair[] };

export function RecoveryModal({ servers, pairs }: Props) {
  const { t } = useTranslation();
  const owners = servers.filter((server) => server.client.account?.role === 'owner');
  const [id, setId] = useState(owners[0].id);
  const target = owners.find((server) => server.id === id)!;
  return (
    <Modal title={t('backups.recovery.title')} closeLabel={t('close')} size="wide">
      <SecondaryText>{t('backups.recovery.help')}</SecondaryText>
      <Select
        closeLabel={t('close')}
        label={t('backups.recovery.replacement')}
        value={id}
        options={owners.map((server) => ({ value: server.id, label: server.label + ' (' + server.baseUrl + ')' }))}
        onValueChange={setId}
      />
      <RecoveryTransfer key={id} target={target} pairs={pairs} servers={servers} />
    </Modal>
  );
}

function RecoveryTransfer({ target, pairs, servers }: Props & { target: Server }) {
  const { t, i18n } = useTranslation();
  const { closeModal } = useModal();
  const api = target.client.recovery;
  const queries = useQueryClient();
  const [choice, choose] = useState<string>();
  const [selected, select] = useState<string>();
  const [confirmCancel, setCanceling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const status = useQuery({
    queryKey: ['recovery', target.id],
    queryFn: () => api.status(),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      const job = state.data?.job;
      return job &&
        (job.derivatives?.pending || (!job.error && !['approval', 'staged', 'complete'].includes(job.phase)))
        ? 2500
        : false;
    },
  });
  const job = status.data?.job;
  const published = !!job && recoveryPublished(job.phase);
  useEffect(() => {
    if (published)
      void invalidateServerQueries(queries, target.id, [
        ...galleryResources,
        ...fileResources,
        'shelves',
        'users',
        'notes',
      ]);
  }, [published, queries, target.id]);
  const canCancel = job && job.phase !== 'canceling' && !published;
  const canceling = canCancel && confirmCancel;
  const archives = pairs.flatMap(({ destination, incoming }) => {
    if (!destination || !incoming || normalizeServerUrl(destination.baseUrl) === normalizeServerUrl(target.baseUrl))
      return [];
    return [
      {
        server: destination,
        backup: incoming,
        value: destination.id + ':' + incoming.id,
        label: [
          destination.label,
          incoming.sourceServerLabel,
          incoming.unlinked && t('backups.retained'),
          incoming.pairId,
        ]
          .filter(Boolean)
          .join(' · '),
      },
    ];
  });
  const archive = archives.find((item) => item.value === choice) ?? archives[0];
  const drive = job ? !job.serverUrl : choice === 'drive' || !archive;
  const server = drive
    ? target
    : job
      ? servers.find((item) => normalizeServerUrl(item.baseUrl) === job.serverUrl)
      : archive?.server;
  const backupId = job?.backupId ?? archive?.backup.id;
  const dates = useQuery({
    queryKey: ['recovery-dates', server?.id, drive ? 'drive' : backupId],
    queryFn: () => (drive ? api.driveDates() : server!.client.recovery.dates(backupId!)),
    enabled: !!status.data && !!server && (drive || !!backupId) && !job?.point,
    retry: false,
    gcTime: 0,
  });
  const available = (dates.data ?? []).filter((date): date is RecoveryPoint => !('reason' in date));
  const point = job?.point ?? available.find((item) => item.revision === (job?.revision ?? selected));
  const expired = job?.error === 'api.backup.approvalExpired';
  const approval = !job || job.phase === 'approval' || expired;
  const formatter = snapshotDateTimeFormatter(i18n.language);
  const label = (item: RecoveryPoint) =>
    t('backups.recovery.dates', {
      capture: formatter.format(new Date(item.capturedAt)),
      publication: formatter.format(new Date(item.publishedAt)),
    });
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await action();
      setCanceling(false);
    } catch (error) {
      setFailure(tApiErr(t, error, 'backups.recovery.failed'));
    } finally {
      await status.refetch();
      setBusy(false);
    }
  };
  async function approve() {
    if (!server || !point) return;
    const { snapshot, revision, backupId } = point;
    if (drive) return api.startDrive({ snapshot, revision, backupId });
    const draft = job ?? (await api.prepare({ serverUrl: server.baseUrl, snapshot, backupId, revision })).job!;
    const { id, publicKey, replacement } = draft;
    const key = await server.client.recovery.approve({ id, publicKey, replacement, snapshot, revision, backupId });
    if (expired) await api.retry(id);
    else await api.start(id, key);
  }
  if (!status.data)
    return status.isPending ? (
      <LoadingState label={t('loading')} />
    ) : (
      <>
        <ErrorMessage>{tApiErr(t, status.error, 'backups.recovery.failed')}</ErrorMessage>
        <Button onPress={() => status.refetch()}>{t('retry')}</Button>
      </>
    );
  return (
    <>
      {!job && (
        <Select
          label={t('backups.recovery.archive')}
          closeLabel={t('close')}
          value={drive ? 'drive' : archive.value}
          options={[...archives, { value: 'drive', label: t('backups.drive.title') }]}
          disabled={busy}
          onValueChange={(value) => {
            choose(value);
            select(undefined);
            setFailure(undefined);
          }}
        />
      )}
      {!job && drive && <SecondaryText>{t('backups.drive.recover')}</SecondaryText>}
      {job && (
        <Text.M weight={600}>
          {job.serverUrl || t('backups.drive.title')} · {t('backups.recovery.' + job.phase)}
        </Text.M>
      )}
      {approval && !server && <SecondaryText>{t('backups.recovery.missing')}</SecondaryText>}
      {server && !job?.point && (
        <>
          {dates.isPending && <LoadingState label={t('loading')} />}
          {dates.error && (
            <>
              <ErrorMessage>{tApiErr(t, dates.error, 'backups.recovery.failed')}</ErrorMessage>
              <Button onPress={() => dates.refetch()}>{t('retry')}</Button>
            </>
          )}
          {dates.data && !dates.data.length && <SecondaryText>{t('backups.recovery.empty')}</SecondaryText>}
          {!job && available.length > 0 && (
            <Select
              closeLabel={t('close')}
              label={t('backups.recovery.date')}
              disabled={busy}
              options={available.map((item) => ({
                value: item.revision,
                label: label(item) + ' · ' + fileSize(item.stats.totalSizeBytes),
              }))}
              value={point?.revision}
              onValueChange={(value) => {
                select(value);
                setFailure(undefined);
              }}
            />
          )}
          {dates.data?.map(
            (item, index) =>
              'reason' in item && (
                <SecondaryText key={item.snapshot ?? index}>
                  {item.snapshot ?? t('unknown')} · {t('backups.recovery.' + item.reason)}
                </SecondaryText>
              )
          )}
          {job && dates.data && !point && <ErrorMessage>{t('api.backup.damaged')}</ErrorMessage>}
        </>
      )}
      {point && <Summary point={point} status={status.data} dates={label(point)} />}
      {job?.review && job.phase === 'staged' && !canceling && <ImportReview review={job.review} />}
      {point && approval && server && (
        <RecoveryNames key={point.revision} point={point} server={server} drive={drive} />
      )}
      {job?.error && (
        <ErrorMessage>
          {job.error === 'api.backup.peer'
            ? t('backups.recovery.peer')
            : job.error === 'api.backup.lowSpace'
              ? t('backups.recovery.spaceError')
              : translateDescriptor(t, job.error)}
          {job.failedPath && ' · ' + job.failedPath}
          {['importing', 'indexing', 'albums'].includes(job.phase) &&
            job.error === 'api.file.verificationFailed' &&
            ' ' + t('backups.recovery.damagedImport')}
        </ErrorMessage>
      )}
      {failure && <ErrorMessage>{failure}</ErrorMessage>}
      {status.error && <ErrorMessage>{tApiErr(t, status.error, 'backups.recovery.failed')}</ErrorMessage>}
      {canceling ? (
        <Text.M>{t('backups.recovery.cancelHelp')}</Text.M>
      ) : (
        approval &&
        point &&
        server && <SecondaryText>{t(drive ? 'backups.drive.confirm' : 'backups.recovery.confirm')}</SecondaryText>
      )}
      <ModalButtons>
        <Button variant="secondary" disabled={busy} onPress={canceling ? () => setCanceling(false) : closeModal}>
          {t(canceling ? 'cancel' : 'close')}
        </Button>
        {canCancel && (
          <Button
            variant="destructive"
            disabled={busy}
            onPress={() => (canceling ? run(() => api.cancel(job.id)) : setCanceling(true))}
          >
            {t('backups.recovery.cancel')}
          </Button>
        )}
        {!canceling && approval && point && server && (
          <Button loading={busy} onPress={() => run(approve)}>
            {t(drive ? 'backups.drive.transfer' : expired ? 'backups.recovery.renew' : 'backups.recovery.approve')}
          </Button>
        )}
        {!canceling && job?.error && !expired && (
          <Button loading={busy} onPress={() => run(() => api.retry(job.id))}>
            {t('retry')}
          </Button>
        )}
        {job?.phase === 'complete' && !!job.derivatives?.failed && (
          <Button loading={busy} onPress={() => run(() => api.retry(job.id))}>
            {t('backups.recovery.retryDerivatives')}
          </Button>
        )}
        {!canceling && job?.phase === 'staged' && job.review && (
          <Button loading={busy} onPress={() => run(() => api.importLibrary(job.id))}>
            {t('backups.recovery.import')}
          </Button>
        )}
      </ModalButtons>
    </>
  );
}

function ImportReview({ review }: { review: RecoveryReview }) {
  const { t } = useTranslation();
  return (
    <CompactStack>
      <Text.M weight={600}>
        {t('backups.recovery.mapping', { original: review.originalOwner, setup: review.setupOwner })}
      </Text.M>
      <SecondaryText>
        {t('backups.recovery.access', {
          disabled: review.disabled,
          removed: review.removedAuthors,
          grants: review.grants,
        })}
      </SecondaryText>
      {review.admins.length > 0 && (
        <Text.M>{t('backups.recovery.admins', { accounts: review.admins.join(', ') })}</Text.M>
      )}
      {review.conflicts.length > 0 && (
        <Text.M>{t('backups.recovery.conflicts', { accounts: review.conflicts.join(', ') })}</Text.M>
      )}
      <SecondaryText>{t('backups.recovery.omissions')}</SecondaryText>
      <SecondaryText>{t('backups.recovery.sync')}</SecondaryText>
    </CompactStack>
  );
}

function RecoveryNames({ point, server, drive }: { point: RecoveryPoint; server: Server; drive: boolean }) {
  const { t } = useTranslation();
  const [offset, setOffset] = useState<number>();
  const { backupId, snapshot, revision } = point;
  const details = useQuery({
    queryKey: ['recovery-details', server.id, backupId, revision, offset],
    queryFn: () =>
      (drive ? server.client.recovery.driveDetails : server.client.recovery.details)({
        backupId,
        snapshot,
        revision,
        offset: offset ?? 0,
      }),
    enabled: offset !== undefined,
    retry: false,
    gcTime: 0,
  });
  if (offset === undefined)
    return (
      <Button variant="secondary" onPress={() => setOffset(0)}>
        {t('backups.recovery.review')}
      </Button>
    );
  const page = details.data;
  return (
    <CompactStack>
      {details.isPending && <LoadingState label={t('loading')} />}
      {details.error && <ErrorMessage>{tApiErr(t, details.error, 'backups.recovery.failed')}</ErrorMessage>}
      {page &&
        (['users', 'shelves'] as const).map(
          (key) =>
            page[key].length > 0 && (
              <SecondaryText key={key}>
                {t('backups.recovery.' + key)} · {page[key].join(', ')}
              </SecondaryText>
            )
        )}
      {page?.nextOffset !== undefined && (
        <Button variant="secondary" onPress={() => setOffset(page.nextOffset)}>
          {t('backups.recovery.next')}
        </Button>
      )}
      <Button variant="secondary" onPress={() => setOffset(undefined)}>
        {t('back')}
      </Button>
    </CompactStack>
  );
}

function Summary({ point, status, dates }: { point: RecoveryPoint; status: RecoveryStatus; dates: string }) {
  const { t } = useTranslation();
  const { job, volumes, replacement } = status;
  const category = (key: (typeof backupCategories)[number]) => t('backups.media.' + backupOption[key]);
  const total = fileSize(recoveryBytes(point, backupCategories));
  return (
    <CompactStack>
      <Text.H3>{t('backups.route', { source: point.source, destination: job?.replacement ?? replacement })}</Text.H3>
      <SecondaryText>{dates}</SecondaryText>
      <Text.M>
        {t('backups.recovery.counts', { users: point.users, shelves: point.shelves, albums: point.albums })}
      </Text.M>
      {backupCategories.map((key) => (
        <SecondaryText key={key}>
          {category(key)} · {point.stats[key].count} · {fileSize(point.stats[key].sizeBytes)}
        </SecondaryText>
      ))}
      {!job?.point && <Text.M weight={600}>{t('backups.recovery.estimate', { size: total })}</Text.M>}
      {!job?.point &&
        volumes.map(({ categories, availableBytes }) => (
          <SecondaryText key={categories.join()}>
            {t('backups.recovery.space', {
              categories: categories.map(category).join(', '),
              needed: fileSize(recoveryBytes(point, categories)),
              free: availableBytes === null ? t('unknown') : fileSize(availableBytes),
            })}
          </SecondaryText>
        ))}
      {job?.point && (
        <>
          <Text.M weight={600}>
            {job.phase === 'importing' || job.gallery
              ? t('backups.recovery.importProgress', { imported: job.imported, total: point.stats.totalCount })
              : t('backups.recovery.progress', { bytes: fileSize(job.bytes), total, verified: job.verified })}
          </Text.M>
          {job.gallery && (
            <CompactStack>
              <Text.M>{t('backups.recovery.gallery', { ...job.gallery, total: point.stats.photos.count })}</Text.M>
              <SecondaryText>{t('backups.recovery.skipped', { ...job.gallery })}</SecondaryText>
              {(job.phase === 'albums' || recoveryPublished(job.phase)) && (
                <Text.M>
                  {t('backups.recovery.albumProgress', {
                    albums: job.gallery.albums,
                    total: point.albums,
                    members: job.gallery.albumMembers,
                    links: point.albumMembers,
                  })}
                </Text.M>
              )}
              {job.derivatives && <Text.M>{t('backups.recovery.derivatives', { ...job.derivatives })}</Text.M>}
            </CompactStack>
          )}
          {job.phase !== 'canceling' && (
            <SecondaryText>
              {t(recoveryPublished(job.phase) ? 'backups.recovery.afterImport' : 'backups.recovery.private')}
            </SecondaryText>
          )}
        </>
      )}
    </CompactStack>
  );
}
