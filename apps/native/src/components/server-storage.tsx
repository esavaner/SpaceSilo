import type { FileStorageStats, GalleryStatsResponse, StorageUsage } from '@repo/shared/common';
import { Button, Icon, LoadingState, Text, theme } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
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

function StorageRow({ label, bytes, count, color }: Slice) {
  const { t, i18n } = useTranslation();
  const average = count ? fileSize(Math.round(bytes / count)) : '—';
  return (
    <Row accessible>
      <Dot style={{ backgroundColor: color }} />
      <ItemDetails>
        <Text.M weight={600}>{label}</Text.M>
        <SecondaryText>{`${count.toLocaleString(i18n.language)} ${t(count === 1 ? 'count.file' : 'count.files')}`}</SecondaryText>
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

type Slice = StorageUsage & { label: string; color: string };
type StoragePath = {
  name: 'STORAGE_PATH' | 'FILES_PATH' | 'APPDATA_PATH';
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

function fileTotals(files: FileStorageStats[] | null | undefined, stats?: GalleryStatsResponse) {
  if (!files) return;
  // The two requests can straddle a group membership change.
  const remaining = stats && new Set(stats.groups.map((group) => group.groupId));
  const active = { bytes: 0, count: 0 };
  const trash = { bytes: 0, count: 0 };
  let measuredAt: number | undefined;
  for (const usage of files) {
    if (remaining && !remaining.delete(usage.groupId)) continue;
    measuredAt = Math.min(measuredAt ?? usage.measuredAt, usage.measuredAt);
    active.bytes += usage.files.bytes;
    active.count += usage.files.count;
    trash.bytes += usage.trash.bytes;
    trash.count += usage.trash.count;
  }
  if (!remaining?.size) return { active, trash, measuredAt };
}

export function ServerStorage({ server, focused, files }: Props) {
  const { t, i18n } = useTranslation();
  const { data: stats, isError } = useQuery({
    queryKey: ['server-gallery-stats', server.id, server.client.account?.id, server.client.account?.role],
    queryFn: () => server.client.gallery.getStats(),
    enabled: focused,
    refetchOnWindowFocus: false,
  });
  if (!stats && !isError) return <LoadingState label={t('loading')} />;

  const palette = theme.baseColors;
  const paths: StoragePath[] = [];
  if (stats) {
    paths.push({
      name: 'STORAGE_PATH',
      items: [
        {
          label: t('mediaSettings.originals'),
          bytes: stats.storageSize,
          count: stats.totalFiles,
          color: palette.blush[600],
        },
        { label: t('mediaSettings.galleryTrash'), ...stats.trash, color: palette.blush[400] },
      ],
    });
  }
  const totals = fileTotals(files.groups, stats);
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

  const slices = paths.flatMap((path) => path.items);

  return (
    <>
      <SettingsPanel>
        <SettingsHeading icon={Icon.Folder} title={t('connections.storage')} />
        {slices.length > 0 && <StoragePie slices={slices} />}
        {isError && <SecondaryText>{t('connections.galleryStatsFailed')}</SecondaryText>}
        {files.failed && <SecondaryText>{t('connections.fileStatsFailed')}</SecondaryText>}
        {files.measuring && <SecondaryText>{t('connections.measuring')}</SecondaryText>}
        {!files.measuring && files.loading && <LoadingState label={t('loading')} />}
        {!files.measuring && !files.loading && !totals && (
          <Fragment key="calculate">
            <SecondaryText>{t('connections.filesExcluded')}</SecondaryText>
            <FormActions>
              <Button variant="secondary" onPress={files.calculate}>
                {t('connections.calculateFiles')}
              </Button>
            </FormActions>
          </Fragment>
        )}
      </SettingsPanel>
      {paths.length > 0 && (
        <SettingsPanel>
          <SettingsHeading icon={Icon.DatabaseBackup} title={t('mediaSettings.storage')} />
          {paths.map((path) => (
            <PathDetails key={path.name} {...path} />
          ))}
          {stats && <SecondaryText>{t('mediaSettings.storageHelp')}</SecondaryText>}
          {totals?.measuredAt !== undefined && (
            <SecondaryText>
              {t('connections.fileStatsHelp', { date: new Date(totals.measuredAt).toLocaleString(i18n.language) })}
            </SecondaryText>
          )}
        </SettingsPanel>
      )}
    </>
  );
}
