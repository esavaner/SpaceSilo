import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DriveCleanup, DrivePreview } from '@repo/shared/common';
import {
  Button,
  ErrorMessage,
  Icon,
  IconButton,
  LoadingState,
  Modal,
  ModalButtons,
  Select,
  Text,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { CompactStack, ItemDetails, Panel, Row, SecondaryText, Section, SectionHeader } from '@/components/layout';
import { SummaryRows } from '@/components/SummaryCard';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import type { ServerConnectionWithClient as Server } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { snapshotDateTimeFormatter } from '@/utils/dates';

export function DriveModal({ servers }: { servers: Server[] }) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const owners = servers.filter((server) => server.client.account?.role === 'owner');
  const [id, select] = useState(owners[0].id);
  const [pending, setPending] = useState<'check' | 'register' | 'preview' | 'run' | 'cleanupPreview' | 'cleanup'>();
  const busy = !!pending;
  const server = owners.find((server) => server.id === id)!;
  const { closeModal } = useModal();
  const api = server.client.drive;
  const [review, setReview] = useState<DrivePreview | DriveCleanup>();
  const [error, setError] = useState<string>();
  const status = useQuery({
    queryKey: ['drive', server.id],
    queryFn: () => api.status(),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => (state.data?.state === 'running' ? 2000 : false),
  });
  const drive = status.isError ? undefined : status.data;
  const formatter = snapshotDateTimeFormatter(i18n.language);
  const date = (iso: string) => formatter.format(new Date(iso));
  const run = async (name: NonNullable<typeof pending>, action?: () => Promise<DrivePreview | DriveCleanup | void>) => {
    if (busy) return;
    setPending(name);
    setError(undefined);
    try {
      const result = await action?.();
      setReview(result || undefined);
      if (!result) await status.refetch();
    } catch (reason) {
      setError(tApiErr(t, reason, 'backups.drive.failed'));
      setReview(undefined);
      await status.refetch();
    } finally {
      setPending(undefined);
    }
  };
  const ready = drive?.state === 'ready';
  const backup = ready && review && 'newBytes' in review ? review : undefined;
  const cleanup = ready && review && 'dates' in review ? review : undefined;
  const deleting = cleanup && (cleanup.dates.length > 0 || cleanup.unfinished);
  const saved = ready && drive.lastSaved && !drive.error && !error && !review;
  const unavailable = drive?.state === 'offline';
  const Device = unavailable ? Icon.Unplug : saved ? Icon.CircleCheck : Icon.HardDrive;
  const title = backup ? (backup.previous ? 'preview' : 'first') : cleanup ? 'cleanupTitle' : 'title';
  const state = unavailable
    ? drive.error
      ? 'unavailable'
      : 'offline'
    : drive?.state === 'new'
      ? 'new'
      : saved
        ? 'complete'
        : 'ready';
  const lowSpace = backup && backup.availableBytes < backup.newBytes;
  const metrics: [string, string][] = [];
  if (backup) {
    if (backup.previous) metrics.push([t('backups.drive.previous'), date(backup.previous)]);
    metrics.push([t('backups.drive.library'), fileSize(backup.libraryBytes)]);
    if (backup.previous) metrics.push([t('backups.drive.reused'), fileSize(backup.reusedBytes)]);
  } else {
    if (drive?.lastSaved) metrics.push([t('backups.drive.saved'), date(drive.lastSaved)]);
    if (drive?.availableBytes !== undefined) metrics.push([t('backups.drive.free'), fileSize(drive.availableBytes)]);
  }

  return (
    <Modal title={t('backups.drive.' + title)} closeLabel={t('close')} disableClickOutside={busy}>
      {owners.length > 1 && !review && (
        <Select
          label={t('server')}
          closeLabel={t('close')}
          disabled={busy}
          value={id}
          options={owners.map((server) => ({ value: server.id, label: server.label + ' (' + server.baseUrl + ')' }))}
          onValueChange={(value) => {
            select(value);
            setError(undefined);
          }}
        />
      )}
      {status.isPending && <LoadingState label={t('loading')} />}
      {status.error && <ErrorMessage>{tApiErr(t, status.error, 'backups.drive.failed')}</ErrorMessage>}
      {drive?.state === 'running' ? (
        <Panel>
          <LoadingState label={t('backups.drive.running')} />
          <SecondaryText>{t('backups.drive.progress')}</SecondaryText>
        </Panel>
      ) : (
        drive && (
          <Panel>
            <Row>
              <Device size={24} color={saved ? colors.text.success : colors.primary.inverted} aria-hidden />
              <ItemDetails>
                <Text.M weight={600}>
                  {review && ready
                    ? cleanup
                      ? t('backups.drive.cleanup')
                      : t('backups.entireLibrary')
                    : t('backups.drive.' + state)}
                </Text.M>
                <SecondaryText>
                  {server.label}
                  {drive.driveId &&
                    !unavailable &&
                    ' · ' + t('backups.drive.identity', { id: drive.driveId.slice(0, 8) })}
                </SecondaryText>
              </ItemDetails>
              {!review && !unavailable && (
                <IconButton
                  icon={Icon.RefreshCw}
                  iconSize={18}
                  accessibilityLabel={t('backups.drive.check')}
                  disabled={busy}
                  loading={pending === 'check'}
                  onPress={() => run('check')}
                />
              )}
            </Row>
            {metrics.length > 0 && <SummaryRows metrics={metrics} />}
          </Panel>
        )
      )}
      {unavailable && !drive.error && <SecondaryText>{t('backups.drive.connect')}</SecondaryText>}
      {drive?.state === 'new' && <Text.M>{t('backups.drive.registerHelp')}</Text.M>}
      {ready && !review && (
        <Section>
          {saved ? (
            !busy && <Text.M>{t('backups.drive.eject')}</Text.M>
          ) : (
            <CompactStack>
              <Text.M weight={600}>{t('backups.entireLibrary')}</Text.M>
              <SecondaryText>{t('backups.drive.coverage')}</SecondaryText>
            </CompactStack>
          )}
          {(drive.lastSaved || drive.error) && (
            <Button
              variant="tertiary"
              size="small"
              disabled={busy}
              loading={pending === 'cleanupPreview'}
              onPress={() => run('cleanupPreview', api.cleanupPreview)}
            >
              <Icon.History size={16} aria-hidden />
              {t('backups.drive.cleanup')}
            </Button>
          )}
        </Section>
      )}
      {backup && (
        <>
          <Panel>
            <SectionHeader>
              <ItemDetails>
                <Text.M weight={600}>{t('backups.drive.size')}</Text.M>
              </ItemDetails>
              <Text.H2 color={colors.primary.inverted}>{fileSize(backup.newBytes)}</Text.H2>
            </SectionHeader>
            <SummaryRows
              metrics={[
                [t('backups.drive.free'), fileSize(backup.availableBytes)],
                [t('backups.drive.remaining'), fileSize(Math.max(0, backup.availableBytes - backup.newBytes))],
              ]}
            />
            {lowSpace && <Text.S color={colors.text.error}>{t('backups.drive.lowSpace')}</Text.S>}
          </Panel>
          {backup.skippedGalleryFiles > 0 && (
            <Row>
              <Icon.TriangleExclamationPoint size={20} color={colors.text.warning} aria-hidden />
              <ItemDetails>
                <Text.S weight={600} color={colors.text.warning}>
                  {t('backups.drive.skipped', { count: backup.skippedGalleryFiles })}
                </Text.S>
                <SecondaryText>{t('backups.drive.scan')}</SecondaryText>
              </ItemDetails>
            </Row>
          )}
          <SecondaryText>{t(backup.previous ? 'backups.drive.reuse' : 'backups.drive.coverage')}</SecondaryText>
          <SecondaryText>{t('backups.drive.privacy')}</SecondaryText>
        </>
      )}
      {cleanup && (
        <CompactStack>
          {!!cleanup.dates.length && <Text.M weight={600}>{t('backups.drive.dates')}</Text.M>}
          {cleanup.dates.map((iso) => (
            <Row key={iso}>
              <Icon.CalendarDays size={16} color={colors.text.secondary} aria-hidden />
              <Text.M>{date(iso)}</Text.M>
            </Row>
          ))}
          {cleanup.unfinished && <Text.S color={colors.text.warning}>{t('backups.drive.unfinished')}</Text.S>}
          {!deleting && <SecondaryText>{t('backups.drive.nothing')}</SecondaryText>}
        </CompactStack>
      )}
      {drive?.error && !review && !error && (
        <ErrorMessage>
          {drive.error === 'api.backup.lowSpace' ? t('backups.drive.lowSpace') : translateDescriptor(t, drive.error)}
        </ErrorMessage>
      )}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <ModalButtons>
        <Button variant="secondary" disabled={busy} onPress={review ? () => setReview(undefined) : closeModal}>
          {t(review ? 'cancel' : 'close')}
        </Button>
        {(unavailable || status.isError) && (
          <Button loading={pending === 'check'} onPress={() => run('check')}>
            {t('backups.drive.check')}
          </Button>
        )}
        {drive?.state === 'new' && !review && (
          <Button
            disabled={busy}
            loading={pending === 'register'}
            onPress={() => run('register', () => api.register({ revision: drive.revision! }))}
          >
            {t('backups.drive.register')}
          </Button>
        )}
        {ready && !review && (
          <Button disabled={busy} loading={pending === 'preview'} onPress={() => run('preview', api.preview)}>
            {t('backups.drive.estimate')}
          </Button>
        )}
        {backup && (
          <Button
            disabled={lowSpace}
            loading={busy}
            onPress={() => run('run', () => api.run({ revision: backup.revision }))}
          >
            {t('backups.drive.run')}
          </Button>
        )}
        {deleting && (
          <Button
            variant="destructive"
            loading={busy}
            onPress={() => run('cleanup', () => api.cleanup({ revision: cleanup.revision }))}
          >
            {t('backups.drive.delete')}
          </Button>
        )}
      </ModalButtons>
    </Modal>
  );
}
