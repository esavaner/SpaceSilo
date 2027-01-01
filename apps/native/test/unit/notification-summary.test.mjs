import { t } from '../fixtures/i18n';
import { expect, it } from 'vitest';
import { groupNotifications, notificationSummary } from '@/utils/notifications';

it('preserves server ordering, separates identical IDs and labels and leaves hidden connections out', () => {
  const servers = ['a', 'b'].map((id) => ({
    id,
    label: 'Home',
    baseUrl: `https://hidden:password@${id}.example?private=true#private`,
    client: { account: { email: 'alex@example.org' } },
  }));
  const items = ['b', 'a', 'hidden', 'a'].map((serverId, index) => ({ serverId, id: index === 3 ? 'old' : 'same' }));
  expect(groupNotifications(servers, items)).toEqual([
    { id: 'a', label: 'Home', account: 'alex@example.org · https://a.example', entries: [items[1], items[3]] },
    { id: 'b', label: 'Home', account: 'alex@example.org · https://b.example', entries: [items[0]] },
  ]);
  expect(groupNotifications(servers, [])).toEqual([]);
});

it('shows the shelf, access level and who sent the invitation', () => {
  const invite = { shelf: { name: 'Ski trip' }, access: 'read', inviter: { email: 'alex@example.org' } };
  expect(notificationSummary(t, { kind: 'invite', invite })).toMatchObject({
    title: 'alex@example.org invited you to Ski trip',
    details: 'Read only',
  });
});

it('distinguishes all three upload sources and reuses the upload outcome', () => {
  const event = { kind: 'upload', source: 'phone', uploaded: 2, duplicates: 1, failed: 1, skipped: 0, canceled: 0 };
  expect(['files', 'gallery', 'phone'].map((source) => notificationSummary(t, { ...event, source }).title)).toEqual([
    'Files · Upload finished with issues',
    'Gallery · Upload finished with issues',
    'Selected phone photos · Upload finished with issues',
  ]);
  expect(notificationSummary(t, event).details).toBe('2 uploaded · 1 already uploaded · 1 failed');
  const stopped = { ...event, uploaded: 0, duplicates: 0, failed: 0, canceled: 2 };
  expect(notificationSummary(t, stopped).details).toBe('2 canceled');
});

it('distinguishes clean, incomplete and failed Gallery scans', () => {
  const event = { kind: 'scan', mode: 'index-and-organize', processed: 8, indexed: 3, moved: 1, skipped: 4 };
  expect(notificationSummary(t, event)).toMatchObject({ title: 'Gallery · Scan complete', tone: 'success' });
  const incomplete = { ...event, unrecognized: 1 };
  expect(notificationSummary(t, incomplete)).toEqual({
    title: 'Gallery · Scan finished with issues',
    details: 'Find and organize · 8 processed · 3 added to Gallery · 1 moved · 4 skipped · 1 unrecognized location',
    tone: 'warning',
  });
  expect(notificationSummary(t, { ...incomplete, error: true })).toMatchObject({
    title: 'Gallery · Scan failed',
    tone: 'error',
  });
});

it('identifies overdue routes and gives localized recovery steps for space warnings', () => {
  const event = { kind: 'backupWarning', source: 'Home', destination: 'Archive' };
  expect(notificationSummary(t, { ...event, reason: 'overdue' })).toEqual({
    title: 'Home to Archive',
    details: t('backups.overdue'),
    tone: 'warning',
  });
  for (const [reason, key] of [
    ['low', 'api.backup.lowSpace'],
    ['unavailable', 'api.backup.spaceUnavailable'],
  ]) {
    expect(notificationSummary(t, { kind: 'backupWarning', reason })).toEqual({
      title: 'Backups',
      details: t(key),
      tone: 'warning',
    });
  }
});

it('uses only translated backup errors and distinguishes missing counters from zero', () => {
  const event = { kind: 'backup', destination: 'Archive', durationMs: 3700 };
  expect(notificationSummary(t, { ...event, count: 0 }).details).toBe('Archive · 4 sec · 0 items');
  expect(notificationSummary(t, { ...event, count: 2, cleanupPending: true })).toEqual({
    title: 'Backup complete with a cleanup warning',
    details:
      'Archive · 4 sec · 2 items · Snapshot saved. Cleanup will retry automatically. Check storage and permissions on the destination.',
    tone: 'warning',
  });
  expect(notificationSummary(t, { ...event, error: 'api.backup.syncFailed' })).toEqual({
    title: 'Backup failed',
    details: "Archive · 4 sec · The backup couldn't finish. Check both servers and try again.",
    tone: 'error',
  });
  expect(notificationSummary(t, { ...event, error: 'private' }).details).toBe(
    'Archive · 4 sec · Something went wrong. Please try again.'
  );
});
