import type { StorageUsage } from '@repo/shared/common';
import { Icon, LoadingState, Text, theme } from '@repo/shared/native';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path } from 'react-native-svg';
import styled from 'styled-components/native';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { CompactStack, ItemDetails, Row, SecondaryText, Section, WrappingGrid } from './layout';
import { SettingsHeading } from './settings-layout';

const StorageSummary = styled(Section)`
  background-color: ${theme.colors.surface.default};
  border-radius: ${theme.radius[400]};
  padding: ${theme.spacing[400]};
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
  trash?: Slice;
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

function PathDetails({ name, items, trash }: StoragePath) {
  const total = items.reduce((sum, item) => sum + item.bytes, trash?.bytes ?? 0);
  return (
    <StorageSummary>
      <Row accessible>
        <ItemDetails>
          <Text.S weight={700} color={theme.colors.primary.inverted} selectable>
            {name}
          </Text.S>
        </ItemDetails>
        <Text.M weight={700}>{fileSize(total)}</Text.M>
      </Row>
      {items.map((item) => (
        <StorageRow key={item.label} {...item} />
      ))}
      {trash && <StorageRow {...trash} />}
    </StorageSummary>
  );
}

export function ServerStorage({ server, focused }: { server: ServerConnectionWithClient; focused: boolean }) {
  const { t } = useTranslation();
  const { data: stats, isError } = useQuery({
    queryKey: ['server-gallery-stats', server.id, server.client.account?.id, server.client.account?.role],
    queryFn: () => server.client.gallery.getStats(),
    enabled: focused,
  });
  const files = useQuery({
    queryKey: ['server-file-storage', server.id, server.client.account?.id, server.client.account?.role],
    // A cold directory measurement can outlast the normal JSON timeout.
    queryFn: ({ signal }) => server.client.files.storage(signal),
    retry: false,
    enabled: focused,
  });
  if (!stats && !files.data && isError && files.isError) {
    return <SecondaryText>{t('connections.statsFailed')}</SecondaryText>;
  }
  if (!stats && (!isError || !files.data)) return <LoadingState label={t('loading')} />;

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
          color: palette.blue[500],
        },
      ],
      trash: { label: t('mediaSettings.galleryTrash'), ...stats.trash, color: palette.blush[500] },
    });
  }
  if (files.data) {
    const groups = stats && new Set(stats.groups.map((group) => group.groupId));
    const active = { bytes: 0, count: 0 };
    const trash = { bytes: 0, count: 0 };
    for (const usage of files.data) {
      if (groups && !groups.has(usage.groupId)) continue;
      active.bytes += usage.files.bytes;
      active.count += usage.files.count;
      trash.bytes += usage.trash.bytes;
      trash.count += usage.trash.count;
    }
    paths.push({
      name: 'FILES_PATH',
      items: [{ label: t('nav.files'), ...active, color: palette.green[500] }],
      trash: { label: t('mediaSettings.fileTrash'), ...trash, color: palette.blush[500] },
    });
  }
  if (stats?.derivatives) {
    paths.push({
      name: 'APPDATA_PATH',
      items: [
        { label: t('mediaSettings.thumbnails'), ...stats.derivatives.thumbnails, color: palette.yellow[500] },
        { label: t('mediaSettings.previews'), ...stats.derivatives.previews, color: palette.purple[500] },
      ],
    });
  }

  const slices = paths.flatMap((path) => path.items);
  const trash = { label: t('trash'), color: palette.blush[500], count: 0, bytes: 0 };
  for (const path of paths) {
    if (!path.trash) continue;
    trash.bytes += path.trash.bytes;
    trash.count += path.trash.count;
  }
  slices.push(trash);

  return (
    <>
      <Section>
        <SettingsHeading icon={Icon.Folder} title={t('connections.storage')} />
        <StoragePie slices={slices} />
        {isError && <SecondaryText>{t('connections.galleryStatsFailed')}</SecondaryText>}
        {files.isError ? (
          <SecondaryText>{t('connections.fileStatsFailed')}</SecondaryText>
        ) : (
          !files.data && <SecondaryText>{t('connections.measuring')}</SecondaryText>
        )}
      </Section>
      <Section>
        <SettingsHeading icon={Icon.DatabaseBackup} title={t('mediaSettings.storage')} />
        {paths.map((path) => (
          <PathDetails key={path.name} {...path} />
        ))}
        {stats && <SecondaryText>{t('mediaSettings.storageHelp')}</SecondaryText>}
        {files.data && <SecondaryText>{t('connections.fileStatsHelp')}</SecondaryText>}
      </Section>
    </>
  );
}
