import type { MediaJobAction } from '@repo/shared/common';
import { Button, LoadingState, ProgressBar, Text, theme, useModal } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { ActionRow, CompactStack, Panel, SecondaryText } from './layout';
import { ConfirmModal } from './modals/Confirm.modal';
import { SummaryRows } from './SummaryCard';

export function useMediaJob(server: ServerConnectionWithClient, visible: boolean) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const api = server.client.settings;
  const queryKey = ['server-media-job', server.id];
  const { data, isError } = useQuery({
    queryKey,
    queryFn: api.mediaJob,
    enabled: (query) => visible || query.state.data?.job?.status === 'running',
    refetchInterval: (query) => (query.state.data?.job?.status === 'running' ? 1000 : false),
  });
  const job = data?.job;
  const watching = useRef<string | null>(null);
  useEffect(() => {
    if (job?.status === 'running') {
      watching.current = job.id;
      return;
    }
    if (!watching.current || !data) return;
    const id = watching.current;
    watching.current = null;
    void queryClient.invalidateQueries({ queryKey: ['server-media-storage', server.id] });
    void queryClient.invalidateQueries({ queryKey: ['gallery'] });
    void queryClient.invalidateQueries({ queryKey: ['viewer-media', server.id] });
    if (job?.id !== id || job.status === 'failed') {
      toast.error(t('mediaSettings.failed'));
    } else if (job.failed) {
      toast.error(t('mediaSettings.issues', { failed: job.failed, total: job.total }));
    } else {
      toast.success(t(`mediaSettings.complete.${job.action}`));
    }
  }, [data, job, queryClient, server.id, t]);

  const start = useMutation({
    mutationFn: (action: MediaJobAction) => api.startMediaJob({ action }),
    onSuccess: (state) => {
      watching.current = state.job?.id ?? null;
      queryClient.setQueryData(queryKey, state);
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'mediaSettings.failed'));
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  return { job, isError, start, busy: start.isPending || job?.status === 'running' };
}

type Props = {
  server: ServerConnectionWithClient;
  maintenance: ReturnType<typeof useMediaJob>;
  disabled: boolean;
  previewsEnabled: boolean;
};

export function GalleryMaintenance({ server, maintenance, disabled, previewsEnabled }: Props) {
  const { t, i18n } = useTranslation();
  const { openModal } = useModal();
  const { job, start, busy, isError } = maintenance;
  const storage = useQuery({
    queryKey: ['server-media-storage', server.id],
    queryFn: server.client.settings.storage,
  });
  const clear = () =>
    openModal(
      <ConfirmModal
        title={t('mediaSettings.action.clearPreviews')}
        message={t('mediaSettings.clearHelp')}
        confirmLabel={t('mediaSettings.action.clearPreviews')}
        destructive
        onConfirm={() => start.mutate('clearPreviews')}
      />
    );
  const stats = storage.data;
  return (
    <Panel>
      <Text.H3>{t('mediaSettings.storage')}</Text.H3>
      {stats ? (
        <SummaryRows
          metrics={(['originals', 'thumbnails', 'previews'] as const).map((kind) => [
            t(`mediaSettings.${kind}`),
            `${stats[kind].count.toLocaleString(i18n.language)} · ${fileSize(stats[kind].bytes)}`,
          ])}
        />
      ) : storage.isError ? (
        <SecondaryText>{t('connections.statsFailed')}</SecondaryText>
      ) : (
        <LoadingState label={t('loading')} />
      )}
      <SecondaryText>{t('mediaSettings.storageHelp')}</SecondaryText>
      {isError && <Text.S color={theme.colors.error.default}>{t('limits.loadFailed')}</Text.S>}
      <ActionRow>
        <Button variant="secondary" disabled={busy || disabled || isError} onPress={() => start.mutate('thumbnails')}>
          {t('mediaSettings.action.thumbnails')}
        </Button>
        <Button
          variant="secondary"
          disabled={busy || disabled || isError || !previewsEnabled}
          onPress={() => start.mutate('previews')}
        >
          {t('mediaSettings.action.previews')}
        </Button>
        {!previewsEnabled && (
          <Button
            variant="destructive"
            disabled={busy || disabled || isError || stats?.previews.count === 0}
            onPress={clear}
          >
            {t('mediaSettings.action.clearPreviews')}
          </Button>
        )}
      </ActionRow>
      {job && (
        <CompactStack>
          <Text.M weight={600}>
            {job.status === 'completed' && !job.failed
              ? t(`mediaSettings.complete.${job.action}`)
              : t(`mediaSettings.action.${job.action}`)}
          </Text.M>
          <ProgressBar
            label={t(`mediaSettings.action.${job.action}`)}
            value={job.total ? Math.floor((job.processed * 100) / job.total) : job.status === 'completed' ? 100 : 0}
          />
          <SecondaryText>{t('scan.processed', { processed: job.processed, total: job.total })}</SecondaryText>
          {job.status === 'failed' || job.failed > 0 ? (
            <Text.S color={theme.colors.error.default}>
              {job.status === 'failed'
                ? t('mediaSettings.failed')
                : t('mediaSettings.issues', { failed: job.failed, total: job.total })}
            </Text.S>
          ) : null}
        </CompactStack>
      )}
    </Panel>
  );
}
