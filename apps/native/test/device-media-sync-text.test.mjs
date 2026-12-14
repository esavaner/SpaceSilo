import { createInstance } from 'i18next';
import { expect, it } from 'vitest';
import en from '../src/i18n/locales/en.json';
import { formatSyncProgress, syncErrorText } from '../src/utils/device-media-sync-text';
import { createEmptySyncRunSummary } from '../src/utils/device-media-sync-state';

it('renders English fallback, plural counts, placement and exclusion notes and all dynamic states', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'pl', fallbackLng: 'en', resources: { en: { translation: en } } });
  const t = i18n.t.bind(i18n);
  const text = (uploaded) =>
    formatSyncProgress(t, { activity: 'uploading', summary: { ...createEmptySyncRunSummary(), uploaded } });
  expect(text(1)).toBe('1 item backed up · Uploading');
  expect(
    formatSyncProgress(t, { activity: 'uploading', status: 'retrying', summary: createEmptySyncRunSummary() })
  ).toBe('0 items backed up · Retrying backup');
  for (const count of [99, 100, 101, 205]) expect(text(count)).toBe(count + ' items backed up · Uploading');
  expect(syncErrorText(t, 'errors.deviceMediaSyncExcluded')).toContain('trashed or deleted');
  expect(t('deviceMedia.upload.queue.notInTargetAlbum')).toContain('destination album');
  const keys = {
    'uploads.queue.status': 'queued hashing checking uploading collision uploaded skipped failed canceled suspended',
    'deviceMedia.sync.states': 'running retrying waiting interrupted delayed failed canceled complete',
    'deviceMedia.sync.navigation': 'running retrying waiting interrupted delayed failed canceled',
    'deviceMedia.sync.health': 'healthy attention disabled pending',
    'deviceMedia.sync.activity': 'scanning hashing checking uploading placing waiting',
    'deviceMedia.sync.results': Object.keys(createEmptySyncRunSummary())
      .filter((key) => key !== 'attention')
      .join(' '),
  };
  for (const [prefix, names] of Object.entries(keys)) {
    for (const key of names.split(' ')) expect(i18n.exists(prefix + '.' + key), key).toBe(true);
  }
});
