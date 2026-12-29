import { useTranslation } from 'react-i18next';
import { Text } from '@repo/shared/native';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { syncErrorText } from '@/utils/device-media-sync-text';
import { ItemDetails, Row, SecondaryText } from './layout';
import { SummaryCard, SummaryDetailsButton } from './SummaryCard';

export function SyncSummary({ showBaseline = false, inModal = false }: { showBaseline?: boolean; inModal?: boolean }) {
  const { t, i18n } = useTranslation();
  const { profile, runtime, baseline } = useDeviceMediaSync();
  const canceled = runtime.status === 'canceled';
  const result = canceled ? runtime.summary : profile.lastResult;
  if (!result) return null;

  const issues = runtime.status === 'failed' || result.failed > 0 || result.attention > 0;
  const outcomes = (
    [
      'uploaded',
      'failed',
      'canceled',
      'uncertain',
      'unavailable',
      'unsupported',
      'missingPlacements',
      'incompleteScopes',
      'collisionsSkipped',
      'excluded',
      'pending',
      'deduplicated',
    ] as const
  ).filter((key) => result[key] > 0);
  // Renamed items are already included in the upload count.
  const error = issues && runtime.error;
  const hasDetails = result.collisionsKept > 0 || error || (showBaseline && baseline);

  const title = t(canceled ? 'sync.canceled' : issues ? 'sync.issues' : 'sync.completed');
  const metrics = outcomes.map((key): [string, number] => [t(`sync.result.${key}`), result[key]]);
  const empty = !issues && !canceled && !outcomes.length && <SecondaryText>{t('sync.noNewItems')}</SecondaryText>;
  const details = hasDetails ? (
    <>
      {error && <SecondaryText>{syncErrorText(t, error)}</SecondaryText>}
      {result.collisionsKept > 0 && (
        <SecondaryText>
          {t('sync.result.collisionsKept')} · {result.collisionsKept}
        </SecondaryText>
      )}
      {showBaseline && baseline && (
        <SecondaryText>
          {t('sync.baseline', {
            ...baseline,
            firstDigestMs: baseline.firstDigestMs ?? '—',
            firstProgressMs: baseline.firstProgressMs ?? '—',
          })}
          {baseline.windows.map((window) => '\n' + t('sync.baselineWindow', window))}
        </SecondaryText>
      )}
    </>
  ) : null;

  if (!inModal) {
    if (!metrics.length && !empty) return null;
    return (
      <Row>
        {empty && <ItemDetails>{empty}</ItemDetails>}
        {metrics.slice(0, 2).map(([label, count]) => (
          <ItemDetails key={label} accessible style={{ alignSelf: 'flex-start' }}>
            <Text.L weight={600}>{count.toLocaleString(i18n.language)}</Text.L>
            <SecondaryText>{label}</SecondaryText>
          </ItemDetails>
        ))}
        {(metrics.length > 2 || hasDetails) && (
          <SummaryDetailsButton title={title} metrics={metrics} details={details}>
            {empty}
          </SummaryDetailsButton>
        )}
      </Row>
    );
  }

  return (
    <SummaryCard
      inModal
      title={title}
      tone={canceled || issues ? 'warning' : 'success'}
      metrics={metrics}
      details={details}
    >
      {empty}
    </SummaryCard>
  );
}
