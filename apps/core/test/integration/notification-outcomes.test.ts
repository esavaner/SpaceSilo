import type { NotificationResponse } from '@repo/shared/server';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { type CoreFixture, startCore, expectJson, expectStatus, httpRequest, setupAccounts } from '../fixtures/core';
import { DeviceMediaService } from '#build/services/device-media.service';
import { BackupRunner } from '#build/services/backup-runner.service';
import { NotificationsService } from '#build/services/notifications.service';

let fixture: CoreFixture;
let url: string;
let owner: string;
let ownerId: string;
let admin: string;
let adminId: string;

const post = (path: string, token: string, body?: object) =>
  expectStatus(201, httpRequest(url + path, { method: 'POST', token, body }));

async function events(token: string) {
  const rows: NotificationResponse[] = (await expectJson(200, httpRequest(url + '/notifications', { token }))).items;
  return rows.map(({ event }) => event);
}

beforeAll(async () => {
  fixture = await startCore();
  url = fixture.apiUrl;
  ({ owner, ownerId, userId: adminId, token: admin } = await setupAccounts(url, 'admin'));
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

  using reconcile = vi.spyOn(app.get(DeviceMediaService), 'reconcileAfterIndexReset');
  const status = () => expectJson(200, httpRequest(url + '/gallery/scan/status', { token: owner }));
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
  const [scan] = await events(owner);
  if (scan.kind !== 'scan') throw new Error('Expected scan outcome');
  // Missing filters are ignored by Prisma. Never broadcast a scan without a recipient.
  await app.get(NotificationsService).recordAdminOutcome('no-recipient', { ...scan, userId: undefined! });
  expect(await events(admin)).toEqual([]);
});

it('reports manual and scheduled backup outcomes only to active owners and admins', async ({ onTestFinished }) => {
  const { app, prisma } = fixture;
  // The scan case shares both inboxes and needs the admin's original role.
  onTestFinished(async () => {
    await prisma.notification.deleteMany({ where: { key: { startsWith: 'backup:' } } });
    await prisma.user.update({ where: { id: adminId }, data: { role: 'admin' } });
  });
  const backups = app.get(BackupRunner);
  const runner = backups as unknown as { transfer: (typeof backups)['transfer'] };
  using transfer = vi.spyOn(runner, 'transfer');
  const empty = { count: 0, sizeBytes: 0 };
  transfer.mockResolvedValue({
    snapshot: '2026-01-02T03-04-05.000Z-00000000-0000-0000-0000-000000000001',
    stats: { files: empty, photos: empty, notes: empty, totalCount: 0, totalSizeBytes: 0 },
    cleanupPending: false,
    capturedAt: null,
    completeAt: null,
    completePublishedAt: null,
  });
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
  const recipients = [ownerId, adminId, 'other'];
  // Each notification is written independently in the background.
  const waitForRecipients = (expected: string[]) =>
    vi.waitFor(async () => {
      const rows = await prisma.notification.findMany({
        where: { key: { startsWith: 'backup:' } },
        select: { userId: true },
      });
      expect(rows.map(({ userId }) => userId).sort()).toEqual(expected.toSorted());
    });

  await post(`/backups/${id}/trigger`, admin);
  await waitForRecipients(recipients);
  transfer.mockRejectedValueOnce(new Error('private-error'));
  await prisma.backup.update({ where: { id }, data: { nextRunAt: new Date(0) } });
  await backups.poll();
  await waitForRecipients([...recipients, ...recipients]);

  const base = { kind: 'backup', destination: 'Archive', durationMs: expect.any(Number) };
  const outcomes = [
    { ...base, error: 'api.backup.syncFailed' },
    { ...base, count: 0 },
  ];
  expect(await events(admin)).toEqual(outcomes);
  expect((await events(owner)).filter((event) => event.kind === 'backup')).toEqual(outcomes);
  using record = vi.spyOn(app.get(NotificationsService), 'record');
  record.mockRejectedValue(new Error('Cannot save activity'));
  const next = await post(`/backups/${id}/trigger`, admin);
  expect(await next.json()).toMatchObject({ running: true });
  await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(recipients.length));
  expect(await prisma.backup.findUnique({ where: { id } })).toMatchObject({
    running: false,
    lastError: null,
    runCount: 2,
  });

  await prisma.user.update({ where: { id: adminId }, data: { role: 'user' } });
  expect(await events(admin)).toEqual([]);
});
