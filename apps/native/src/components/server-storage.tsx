import type { ShelfStorage, StorageUsage } from '@repo/shared/common';
import { Button, Icon, ErrorMessage, LoadingState, Text, theme } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path } from 'react-native-svg';
import styled from 'styled-components/native';
import type { useFileStorage } from '@/hooks/useFileStorage';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { CompactStack, FormActions, InsetPanel, ItemDetails, Row, SecondaryText, WrappingGrid } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';

const StorageSummary = styled(InsetPanel)`
  gap: ${theme.spacing[300]};
`;

const Sizes = styled(ItemDetails)`
  align-items: flex-end;
`;

const ScanCaption = styled(Text.Caption)`
  color: ${theme.colors.text.secondary};
`;

function StorageRow({ label, bytes, count, color, countKey = 'count.file' }: Slice) {
  const { t, i18n } = useTranslation();
  const average = count ? fileSize(Math.round(bytes / count)) : '—';
  return (
    <Row accessible>
      <Dot style={{ backgroundColor: color }} />
      <ItemDetails>
        <Text.M weight={600}>{label}</Text.M>
        <SecondaryText>{`${count.toLocaleString(i18n.language)} ${t(countKey, { count })}`}</SecondaryText>
      </ItemDetails>
      <Sizes>
        <Text.M weight={700}>{fileSize(bytes)}</Text.M>
        <SecondaryText>{`${t('connections.average')} ${average}`}</SecondaryText>
      </Sizes>
    </Row>
  );
}

const Chart = styled(WrappingGrid)`
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[600]};
`;

const Legend = styled(CompactStack)`
  flex-grow: 1;
  flex-basis: 152px;
`;

const Dot = styled.View`
  width: 10px;
  height: 10px;
  border-radius: ${theme.radius.full};
`;

type Slice = StorageUsage & { label: string; color: string; countKey?: 'count.file' | 'count.note' };
type StoragePath = {
  name: string;
  items: Slice[];
};

function StoragePie({ slices }: { slices: Slice[] }) {
  const { i18n } = useTranslation();
  const total = slices.reduce((sum, slice) => sum + slice.bytes, 0);
  const format = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 1 });
  const point = (fraction: number) => {
    const angle = fraction * 2 * Math.PI;
    return `${50 + 50 * Math.sin(angle)} ${50 - 50 * Math.cos(angle)}`;
  };
  let offset = 0;
  return (
    <Chart>
      <Svg width={144} height={144} viewBox="0 0 100 100" aria-hidden>
        {!total && <Circle cx={50} cy={50} r={50} fill={theme.baseColors.slate[300]} />}
        {slices.map(({ label, bytes, color }) => {
          if (!bytes) return null;
          if (bytes === total) return <Circle key={label} cx={50} cy={50} r={50} fill={color} />;
          const start = offset / total;
          offset += bytes;
          return (
            <Path
              key={label}
              fill={color}
              d={`M50 50 L${point(start)} A50 50 0 ${bytes > total / 2 ? 1 : 0} 1 ${point(offset / total)} Z`}
            />
          );
        })}
      </Svg>
      <Legend>
        <Text.H2>{fileSize(total)}</Text.H2>
        {slices.map(({ label, bytes, color }) => (
          <Row key={label} accessible>
            <Dot style={{ backgroundColor: color }} />
            <ItemDetails>
              <Text.S>{label}</Text.S>
            </ItemDetails>
            <Text.S weight={600}>
              {bytes && bytes / total < 0.001 ? `<${format.format(0.001)}` : format.format(total ? bytes / total : 0)}
            </Text.S>
          </Row>
        ))}
      </Legend>
    </Chart>
  );
}

function PathDetails({ name, items }: StoragePath) {
  return (
    <StorageSummary>
      <Text.S weight={700} color={theme.colors.primary.inverted} selectable>
        {name}
      </Text.S>
      {items.map((item) => (
        <StorageRow key={item.label} {...item} />
      ))}
    </StorageSummary>
  );
}

type Props = {
  server: ServerConnectionWithClient;
  focused: boolean;
  files: ReturnType<typeof useFileStorage>;
};

function storageTotals(shelves: (ShelfStorage & { measuredAt?: number })[], scope?: ShelfStorage[]) {
  // The two requests can straddle a shelf membership change.
  const remaining = scope && new Set(scope.map((shelf) => shelf.shelfId));
  const active = { bytes: 0, count: 0 };
  const trash = { bytes: 0, count: 0 };
  let measuredAt: number | undefined;
  for (const usage of shelves) {
    if (remaining && !remaining.delete(usage.shelfId)) continue;
    if (usage.measuredAt !== undefined) measuredAt = Math.min(measuredAt ?? usage.measuredAt, usage.measuredAt);
    active.bytes += usage.files.bytes;
    active.count += usage.files.count;
    trash.bytes += usage.trash.bytes;
    trash.count += usage.trash.count;
  }
  if (!remaining?.size) return { active, trash, measuredAt };
}

export function ServerStorage({ server, focused, files }: Props) {
  const { t, i18n } = useTranslation();
  const { account } = server.client;
  const {
    data: stats,
    isError: galleryFailed,
    isPending: galleryLoading,
  } = useQuery({
    queryKey: ['server-gallery-stats', server.id, account?.id, account?.role],
    queryFn: () => server.client.gallery.getStats(),
    enabled: focused,
    refetchOnWindowFocus: false,
  });
  const {
    data: notes,
    isError: notesFailed,
    isPending: notesLoading,
  } = useQuery({
    queryKey: ['notes', server.id, 'storage', account?.id, account?.role],
    queryFn: () => server.client.notes.storage(),
    enabled: focused,
    refetchOnWindowFocus: false,
  });
  const { backups } = files;

  const palette = theme.baseColors;
  const paths: StoragePath[] = [];
  const gallery = stats && storageTotals(stats.shelves);
  const storage: Slice[] = [];
  if (gallery) {
    storage.push(
      { label: t('mediaSettings.originals'), ...gallery.active, color: palette.blush[600] },
      { label: t('mediaSettings.galleryTrash'), ...gallery.trash, color: palette.blush[400] }
    );
  }
  if (backups?.usage) storage.push({ label: t('nav.backups'), ...backups.usage, color: palette.green[600] });
  if (storage.length) paths.push({ name: 'STORAGE_PATH', items: storage });
  const totals = files.shelves && storageTotals(files.shelves, stats?.shelves);
  if (totals) {
    paths.push({
      name: 'FILES_PATH',
      items: [
        { label: t('nav.files'), ...totals.active, color: palette.blue[600] },
        { label: t('mediaSettings.fileTrash'), ...totals.trash, color: palette.blue[400] },
      ],
    });
  }
  if (stats?.derivatives) {
    paths.push({
      name: 'APPDATA_PATH',
      items: [
        { label: t('mediaSettings.thumbnails'), ...stats.derivatives.thumbnails, color: palette.yellow[500] },
        { label: t('mediaSettings.previews'), ...stats.derivatives.previews, color: palette.yellow[300] },
      ],
    });
  }

  if (notes) {
    paths.push({
      name: t('connections.database'),
      items: [
        { label: t('nav.notes'), ...notes.active, color: palette.purple[600], countKey: 'count.note' },
        { label: t('connections.noteTrash'), ...notes.trash, color: palette.purple[400], countKey: 'count.note' },
      ],
    });
  }

  const slices = paths.flatMap((path) => path.items).sort((a, b) => b.bytes - a.bytes);
  const scanDate = (time?: number) =>
    time === undefined
      ? undefined
      : new Date(time).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const filesDate = scanDate(totals?.measuredAt);
  const backupsDate = scanDate(backups?.usage?.measuredAt);
  let scanCaption;
  if (filesDate && backupsDate) {
    scanCaption =
      filesDate === backupsDate
        ? t('connections.storageStatsHelp', { date: filesDate })
        : t('connections.storageScanDates', { filesDate, backupsDate });
  } else if (filesDate) {
    scanCaption = t('connections.fileStatsHelp', { date: filesDate });
  } else if (backupsDate) {
    scanCaption = t('connections.backupStatsHelp', { date: backupsDate });
  }
  const missingBackups = backups?.status === 'unmeasured';
  const scanHelp = totals
    ? 'connections.backupsExcluded'
    : missingBackups
      ? 'connections.storageExcluded'
      : 'connections.filesExcluded';

  return (
    <>
      <SettingsPanel>
        <SettingsHeading icon={Icon.Folder} title={t('connections.storage')} />
        {slices.length > 0 && <StoragePie slices={slices} />}
        {galleryFailed && <ErrorMessage>{t('connections.galleryStatsFailed')}</ErrorMessage>}
        {notesFailed && <ErrorMessage>{t('connections.noteStatsFailed')}</ErrorMessage>}
        {backups?.status === 'unreported' && <SecondaryText>{t('connections.backupStatsMissing')}</SecondaryText>}
        {backups?.status === 'stale' && <SecondaryText>{t('connections.backupStatsStale')}</SecondaryText>}
        {backups?.status === 'unavailable' && <ErrorMessage>{t('connections.backupStatsFailed')}</ErrorMessage>}
        {files.failed && <ErrorMessage>{t('connections.fileStatsFailed')}</ErrorMessage>}
        {!files.measuring && (files.loading || galleryLoading || notesLoading) && <LoadingState label={t('loading')} />}
        {!files.measuring && !files.loading && !files.failed && (!totals || missingBackups) && (
          <SecondaryText>{t(scanHelp)}</SecondaryText>
        )}
        <FormActions>
          <Button variant="secondary" onPress={files.calculate} loading={files.measuring}>
            {t(totals || backups?.usage ? 'connections.rescanStorage' : 'connections.scanStorage')}
          </Button>
        </FormActions>
      </SettingsPanel>
      {paths.length > 0 && (
        <SettingsPanel>
          <SettingsHeading icon={Icon.DatabaseBackup} title={t('mediaSettings.storage')} />
          {paths.map((path) => (
            <PathDetails key={path.name} {...path} />
          ))}
          {stats && <SecondaryText>{t('mediaSettings.storageHelp')}</SecondaryText>}
          {scanCaption && <ScanCaption>{scanCaption}</ScanCaption>}
        </SettingsPanel>
      )}
    </>
  );
}
