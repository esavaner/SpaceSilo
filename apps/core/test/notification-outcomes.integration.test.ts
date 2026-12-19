import type { NotificationResponse } from '@repo/shared/server';
import { mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { coreFixture, expectStatus, httpRequest, importBuilt, setupOwner } from './core-fixture';

const startCore = coreFixture();
let fixture: Awaited<ReturnType<typeof startCore>>;
let url: string;
let owner: string;
let admin: string;
let adminId: string;

const post = (path: string, token: string, body?: object, status = 201) =>
  expectStatus(status, httpRequest(url + path, { method: 'POST', token, body }));

async function events(token: string) {
  const response = await expectStatus(200, httpRequest(url + '/notifications', { token }));
  const rows: NotificationResponse[] = await response.json();
  return rows.map(({ event }) => event);
}

beforeAll(async () => {
  fixture = await startCore({ http: true });
  url = (await fixture.app.getUrl()) + '/api';
  owner = await setupOwner(url);
  const credentials = { email: 'admin@example.test', password: 'test-password' };
  adminId = (await (await post('/users', owner, { ...credentials, role: 'admin' })).json()).id;
  admin = (await (await post('/auth/login', '', credentials, 200)).json()).accessToken;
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
  reconcile.mockRejectedValueOnce(new Error('private-error'));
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
  expect(await events(admin)).toEqual([]);
});

it('reports manual and scheduled backup outcomes only to active backup admins', async () => {
  const { app, prisma } = fixture;
  const { BackupsService } =
    await importBuilt<typeof import('../src/services/backups.service')>('services/backups.service');
  const backups = app.get(BackupsService);
  const runner = backups as unknown as { runRsync: (typeof backups)['runRsync'] };
  using rsync = vi.spyOn(runner, 'runRsync');
  rsync.mockResolvedValue(undefined);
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
      destinationPath: '/private-path/_backups/private-source',
      createdById: adminId,
      copyNotes: true,
    },
  });
  await post(`/backups/${id}/trigger`, admin);
  rsync.mockRejectedValueOnce(new Error('private-rsync-error'));
  await prisma.backup.update({ where: { id }, data: { nextRunAt: new Date(0) } });
  await backups['runDueBackups']();

  const snapshots = rsync.mock.calls.map(([source]) => source);
  expect(new Set(snapshots).size).toBe(2);
  for (const snapshot of snapshots) {
    expect(dirname(snapshot)).toBe(join(fixture.tempDir, 'appdata'));
    await expect(stat(snapshot)).rejects.toMatchObject({ code: 'ENOENT' });
  }

  const base = { kind: 'backup', destination: 'Archive', durationMs: expect.any(Number) };
  expect(await events(admin)).toEqual([
    { ...base, error: 'api.backupsRsyncFailed' },
    { ...base, count: 0 },
  ]);
  const recipients = await prisma.notification.findMany({
    where: { key: { startsWith: 'backup:' } },
    select: { userId: true },
  });
  expect(recipients.map(({ userId }) => userId).sort()).toEqual([adminId, adminId, 'other', 'other'].sort());
  const { NotificationsService } = await importBuilt<typeof import('../src/services/notifications.service')>(
    'services/notifications.service'
  );
  using record = vi.spyOn(app.get(NotificationsService), 'record');
  record.mockRejectedValue(new Error('Cannot save activity'));
  const next = await post(`/backups/${id}/trigger`, admin);
  expect(await next.json()).toMatchObject({ running: false, lastError: null, runCount: 2 });
  expect(record).toHaveBeenCalledTimes(2);

  await prisma.user.update({ where: { id: adminId }, data: { role: 'user' } });
  expect(await events(admin)).toEqual([]);
});
