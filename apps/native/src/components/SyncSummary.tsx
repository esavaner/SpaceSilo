import { useTranslation } from 'react-i18next';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { SecondaryText } from './layout';
import { SummaryCard } from './SummaryCard';

export function SyncSummary({ showBaseline = false }: { showBaseline?: boolean }) {
  const { t } = useTranslation();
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
      'missingPlacements',
      'incompleteScopes',
      'collisionsSkipped',
      'excluded',
      'pending',
      'deduplicated',
    ] as const
  ).filter((key) => result[key] > 0);
  // Renamed items are already included in the upload count.
  const details = result.collisionsKept > 0 || (showBaseline && baseline);

  return (
    <SummaryCard
      title={t(canceled ? 'sync.canceled' : issues ? 'sync.issues' : 'sync.completed')}
      tone={canceled || issues ? 'warning' : 'success'}
      metrics={outcomes.map((key) => [t(`sync.result.${key}`), result[key]])}
      details={
        details ? (
          <>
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
        ) : null
      }
    >
      {!issues && !canceled && outcomes.length === 0 && <SecondaryText>{t('sync.noNewItems')}</SecondaryText>}
    </SummaryCard>
  );
}
