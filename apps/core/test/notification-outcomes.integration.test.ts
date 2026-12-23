import type { NotificationResponse } from '@repo/shared/server';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { type CoreFixture, coreFixture, expectStatus, httpRequest, importBuilt, setupAccounts } from './core-fixture';

const startCore = coreFixture();
let fixture: CoreFixture;
let url: string;
let owner: string;
let admin: string;
let adminId: string;

const post = (path: string, token: string, body?: object) =>
  expectStatus(201, httpRequest(url + path, { method: 'POST', token, body }));

async function events(token: string) {
  const response = await expectStatus(200, httpRequest(url + '/notifications', { token }));
  const rows: NotificationResponse[] = (await response.json()).items;
  return rows.map(({ event }) => event);
}

beforeAll(async () => {
  fixture = await startCore();
  url = fixture.apiUrl;
  ({ owner, userId: adminId, token: admin } = await setupAccounts(url, 'admin'));
}, 120_000);

it('records just the initiator’s final scan counts and never stores root names or errors', async () => {
  const { app, tempDir } = fixture;
  await mkdir(join(tempDir, 'storage', 'private-unrecognized-directory'));
  await post('/gallery/scan', owner, { mode: 'index-and-organize' });
  await vi.waitFor(
    async () => {
      expect(await events(owner)).toEqual([
        {
          kind: 'scan',
          mode: 'index-and-organize',
          processed: 0,
          indexed: 0,
          moved: 0,
          skipped: 0,
          failed: 0,
          unrecognized: 1,
          error: false,
        },
      ]);
    },
    { timeout: 5000 }
  );

  const { DeviceMediaService } = await importBuilt<typeof import('../src/services/device-media.service')>(
    'services/device-media.service'
  );
  using reconcile = vi.spyOn(app.get(DeviceMediaService), 'reconcileAfterIndexReset');
  const status = async () =>
    (await expectStatus(200, httpRequest(url + '/gallery/scan/status', { token: owner }))).json();
  let running;
  reconcile.mockImplementationOnce(async () => {
    running = await status();
    throw new Error('private-error');
  });
  await post('/gallery/scan', owner, { reset: true });
  await vi.waitFor(
    async () => {
      const scans = await events(owner);
      expect(scans).toHaveLength(2);
      expect(scans[0]).toMatchObject({ kind: 'scan', mode: 'index', error: true });
      expect(JSON.stringify(scans)).not.toContain('private-');
    },
    { timeout: 5000 }
  );
  expect(running).toMatchObject({ status: 'running', unknownRoots: [] });
  expect(await status()).toMatchObject({ status: 'failed', unknownRoots: ['private-unrecognized-directory'] });
  expect(await events(admin)).toEqual([]);
});

it('reports manual and scheduled backup outcomes only to active backup admins', async () => {
  const { app, prisma } = fixture;
  const { BackupRunner } = await importBuilt<typeof import('../src/services/backup-runner.service')>(
    'services/backup-runner.service'
  );
  const backups = app.get(BackupRunner);
  const runner = backups as unknown as { transfer: (typeof backups)['transfer'] };
  using transfer = vi.spyOn(runner, 'transfer');
  const empty = { count: 0, sizeBytes: 0 };
  transfer.mockResolvedValue({ files: empty, photos: empty, notes: empty, totalCount: 0, totalSizeBytes: 0 });
  await prisma.user.createMany({
    data: [
      { id: 'other', email: 'other@example.test', role: 'admin', password: 'unused' },
      { id: 'disabled', email: 'disabled@example.test', role: 'admin', password: 'unused', disabledAt: new Date() },
    ],
  });
  const { id } = await prisma.backup.create({
    data: {
      pairId: 'private-pair',
      schedule: '0 1 * * *',
      direction: 'outgoing',
      sourceServerLabel: 'Home',
      sourceServerBaseUrl: 'https://private-home.test',
      sourceServerKey: 'private-source',
      destinationServerLabel: 'Archive',
      destinationServerBaseUrl: 'https://private-archive.test',
      destinationServerKey: 'private-archive',
      pending: false,
      publicKey: 'fixture',
      createdById: adminId,
      copyNotes: true,
    },
  });
  // Each admin's notification is written independently in the background.
  const waitForRecipients = (expected: string[]) =>
    vi.waitFor(async () => {
      const recipients = await prisma.notification.findMany({
        where: { key: { startsWith: 'backup:' } },
        select: { userId: true },
      });
      expect(recipients.map(({ userId }) => userId).sort()).toEqual(expected.toSorted());
    });

  await post(`/backups/${id}/trigger`, admin);
  await waitForRecipients([adminId, 'other']);
  transfer.mockRejectedValueOnce(new Error('private-error'));
  await prisma.backup.update({ where: { id }, data: { nextRunAt: new Date(0) } });
  await backups.poll();
  await waitForRecipients([adminId, adminId, 'other', 'other']);

  const base = { kind: 'backup', destination: 'Archive', durationMs: expect.any(Number) };
  expect(await events(admin)).toEqual([
    { ...base, error: 'api.backup.syncFailed' },
    { ...base, count: 0 },
  ]);
  const { NotificationsService } = await importBuilt<typeof import('../src/services/notifications.service')>(
    'services/notifications.service'
  );
  using record = vi.spyOn(app.get(NotificationsService), 'record');
  record.mockRejectedValue(new Error('Cannot save activity'));
  const next = await post(`/backups/${id}/trigger`, admin);
  expect(await next.json()).toMatchObject({ running: true });
  await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2));
  expect(await prisma.backup.findUnique({ where: { id } })).toMatchObject({
    running: false,
    lastError: null,
    runCount: 2,
  });

  await prisma.user.update({ where: { id: adminId }, data: { role: 'user' } });
  expect(await events(admin)).toEqual([]);
});
