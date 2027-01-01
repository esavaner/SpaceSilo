import { BackupRunner } from '#build/services/backup-runner.service';
import { backupOverdue } from '#build/common/backup-config';
import { MAX_BACKUP_RESERVE_MIB } from '@repo/shared/common';
import fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { incomingBackup } from '../fixtures/backup-pair';
import { createMember, expectJson, expectStatus, httpRequest, setupAccounts, startCore } from '../fixtures/core';

it('uses the first missed source schedule and allows an hour for a successful publication', () => {
  const pair = {
    active: true,
    pending: false,
    unlinked: false,
    schedule: '0 2 * * *',
    scheduleTimeZone: 'Europe/Warsaw',
    createdAt: new Date(0),
    lastSuccessAt: new Date('2026-01-04T01:30:00Z'),
    scheduleStartedAt: null,
  };
  const deadline = Date.parse('2026-01-05T02:00:00Z');
  expect(backupOverdue(pair, deadline - 1)).toBe(false);
  expect(backupOverdue(pair, deadline)).toBe(true);
  expect(backupOverdue({ ...pair, scheduleStartedAt: new Date(deadline) }, deadline)).toBe(false);
  for (const excluded of [{ active: false }, { pending: true }, { unlinked: true }])
    expect(backupOverdue({ ...pair, ...excluded }, deadline)).toBe(false);
});

it('limits reserve changes and warnings to admins, preserves read state and clears recovered warnings', async () => {
  const { app, apiUrl, prisma } = await startCore();
  const { owner, token, userId } = await setupAccounts(apiUrl, 'admin');
  const member = (await createMember(apiUrl, owner, 'member')).accessToken;
  const pair = await incomingBackup(prisma, userId, 'receiver', false);
  const where = { id: pair.id };
  await prisma.backup.update({ where, data: { createdAt: new Date(0), lastRunAt: new Date() } });
  const patch = (reserveMiB: unknown, actor = token) =>
    httpRequest(apiUrl + '/backups/space', { token: actor, method: 'PATCH', body: { reserveMiB } });
  await expectStatus(401, patch(0, member));
  for (const invalid of [-1, 0.1, null, '1', MAX_BACKUP_RESERVE_MIB + 1]) await expectStatus(400, patch(invalid));
  await expectStatus(200, patch(MAX_BACKUP_RESERVE_MIB));
  const poll = () => app.get(BackupRunner).poll();
  const alerts = async (actor = token) =>
    (await expectJson(200, httpRequest(apiUrl + '/notifications', { token: actor }))).items;
  await poll();
  const rows = await alerts();
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: { kind: 'backupWarning', reason: 'overdue', source: 'Home', destination: 'Archive' },
      }),
      expect.objectContaining({ event: { kind: 'backupWarning', reason: 'low' } }),
    ])
  );
  expect(await alerts(owner)).toHaveLength(2);
  expect(await alerts(member)).toEqual([]);
  await expectStatus(204, httpRequest(apiUrl + '/notifications', { token, method: 'PATCH', body: { read: true } }));
  await poll();
  expect(await alerts()).toEqual(rows.map((row: object) => ({ ...row, read: true })));
  const list = () => expectJson(200, httpRequest(apiUrl + '/backups', { token }));
  using statfs = vi.spyOn(fs, 'statfs');
  expect(await list()).toMatchObject([{ overdue: true, space: { status: 'low' } }]);
  expect(statfs).not.toHaveBeenCalled();
  statfs.mockRejectedValue(new Error('private-path'));
  await prisma.backup.update({ where, data: { lastSuccessAt: new Date() } });
  await poll();
  expect(await list()).toMatchObject([{ overdue: false, space: { status: 'unavailable', availableBytes: null } }]);
  expect(await alerts()).toMatchObject([{ read: false, event: { kind: 'backupWarning', reason: 'unavailable' } }]);
  statfs.mockRestore();
  await expectStatus(200, patch(0));
  await poll();
  expect(await alerts()).toEqual([]);
  expect(await alerts(owner)).toEqual([]);
}, 120_000);
