import type { GalleryScanResponse } from '@repo/shared/common';
import { ProgressBar, Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { CompactStack, SecondaryText } from '../layout';
import { SummaryCard, SummaryRows } from '../SummaryCard';
import { translateDescriptor } from '@/i18n/translate';

type Props = { scan: GalleryScanResponse };

function ScanDetails({ scan, breakdown }: Props & { breakdown: [string, number][] }) {
  const { t, i18n } = useTranslation();
  const organize = scan.mode === 'index-and-organize';
  const operation = scan.reset ? (organize ? 'scan.rebuild' : 'scan.reset') : organize ? 'scan.organize' : 'scan.index';
  return (
    <>
      <CompactStack>
        <Text.M weight={600}>{t(operation)}</Text.M>
        {scan.startedAt && (
          <SecondaryText>
            {t('scan.startTime')} · {new Date(scan.startedAt).toLocaleString(i18n.language)}
          </SecondaryText>
        )}
        {scan.completedAt && (
          <SecondaryText>
            {t('scan.endTime')} · {new Date(scan.completedAt).toLocaleString(i18n.language)}
          </SecondaryText>
        )}
      </CompactStack>
      {breakdown.length > 0 && <SummaryRows metrics={breakdown} />}
      {scan.failures.length > 0 && <Text.M weight={600}>{t('scan.failures')}</Text.M>}
      {scan.failures.map(({ path, messageKey }, index) => (
        <CompactStack key={`${path}-${index}`}>
          <Text.S weight={600} selectable>
            {path}
          </Text.S>
          <Text.S color={theme.colors.error.default}>{translateDescriptor(t, messageKey, 'api.scan.file')}</Text.S>
        </CompactStack>
      ))}
      {scan.unknownRoots.length > 0 && (
        <SecondaryText selectable>{t('scan.unknown', { names: scan.unknownRoots.join(', ') })}</SecondaryText>
      )}
      {scan.reservedRoots.length > 0 && (
        <SecondaryText selectable>{t('scan.reserved', { names: scan.reservedRoots.join(', ') })}</SecondaryText>
      )}
    </>
  );
}

export function GalleryScanSummary({ scan }: Props) {
  const { t } = useTranslation();
  if (scan.status === 'idle') return null;
  if (scan.status === 'running') {
    return (
      <SummaryCard plain title={t('scan.running')}>
        <SecondaryText>
          {t(`scan.stage.${scan.phase}`)} · {scan.progress}%
        </SecondaryText>
        <ProgressBar label={t('scan.running')} value={scan.progress} />
        {scan.totalFiles > 0 && scan.phase === 'hashing' && (
          <SecondaryText>
            {t('scan.processed', { processed: scan.processedFiles, total: scan.totalFiles })}
          </SecondaryText>
        )}
      </SummaryCard>
    );
  }

  const failed = scan.status === 'failed';
  // Organization failures are already included in the list of failed paths.
  const issues = scan.failures.length > 0 || scan.unknownRoots.length > 0;
  const metrics: [string, number][] = [];
  if (scan.failures.length) metrics.push([t('scan.failures'), scan.failures.length]);
  if (scan.unknownRoots.length) metrics.push([t('scan.unrecognized'), scan.unknownRoots.length]);
  if (scan.indexedFiles) metrics.push([t(scan.reset ? 'scan.reindexed' : 'scan.indexed'), scan.indexedFiles]);
  if (scan.movedItems) metrics.push([t('scan.movedItems'), scan.movedItems]);
  if (scan.movedFiles) metrics.push([t('scan.movedFiles'), scan.movedFiles]);
  if (scan.processedFiles) metrics.push([t('scan.processedFiles'), scan.processedFiles]);
  const unchanged = !failed && !issues && !scan.indexedFiles && !scan.movedFiles && !scan.movedItems;
  const breakdown: [string, number][] = [];
  if (scan.totalFiles > scan.processedFiles) breakdown.push([t('scan.totalFiles'), scan.totalFiles]);
  if (scan.imageFiles) breakdown.push([t('mediaFiles'), scan.imageFiles]);
  if (scan.sidecarFiles) breakdown.push([t('scan.sidecars'), scan.sidecarFiles]);
  if (scan.otherFiles) breakdown.push([t('scan.other'), scan.otherFiles]);
  if (scan.skippedFiles) breakdown.push([t('scan.skippedFiles'), scan.skippedFiles]);
  if (scan.skippedItems) breakdown.push([t('scan.skippedItems'), scan.skippedItems]);
  if (scan.collisionRenamedItems) breakdown.push([t('scan.renamed'), scan.collisionRenamedItems]);
  if (scan.failedItems) breakdown.push([t('scan.failedItems'), scan.failedItems]);
  const hasDetails =
    issues || breakdown.length > 0 || scan.reservedRoots.length > 0 || scan.startedAt || scan.completedAt;

  return (
    <SummaryCard
      plain
      title={t(failed ? 'scan.failed' : issues ? 'scan.issues' : 'scan.completed')}
      tone={failed ? 'error' : issues ? 'warning' : 'success'}
      metrics={metrics}
      details={hasDetails && <ScanDetails scan={scan} breakdown={breakdown} />}
    >
      {failed && (
        <Text.S color={theme.colors.error.default}>{translateDescriptor(t, scan.errorKey, 'api.scan.failed')}</Text.S>
      )}
      {unchanged && <SecondaryText>{t(scan.processedFiles ? 'scan.noNewFiles' : 'scan.empty')}</SecondaryText>}
    </SummaryCard>
  );
}
