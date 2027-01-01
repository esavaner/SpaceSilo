import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BackupRunner } from '#build/services/backup-runner.service';
import { backupResponse } from '#build/common/backup-config';
import { recoveryPair } from '../fixtures/backup-pair';
import { expectJson, httpRequest } from '../fixtures/core';

it('keeps the complete point and its warning through partial successes with zero retention', async () => {
  const pair = await recoveryPair();
  const full = await pair.run();
  await pair.approve({ copyNotes: false });
  await pair.run();
  const now = Date.now() + 3 * 86400000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    await pair.prisma.backup.update({
      where: { id: pair.outgoing.id },
      data: { lastSuccessAt: new Date(now), nextRunAt: new Date(now + 86400000) },
    });
    expect(backupResponse(await pair.read())).toMatchObject({ overdue: false, recoveryWarning: 'stale' });
    await pair.app.get(BackupRunner).poll();
    expect(
      (await pair.prisma.notification.findFirstOrThrow({ where: { key: { startsWith: 'backupWarning:stale:' } } }))
        .event
    ).toMatchObject({ reason: 'stale' });
  } finally {
    clock.mockRestore();
  }
  const partial = await pair.run();
  expect(partial.lastCompleteAt).toEqual(full.lastCapturedAt);
  {
    using future = vi.spyOn(Date, 'now').mockReturnValue(now);
    expect(backupResponse(partial).recoveryWarning).toBe('stale');
  }
  expect((await pair.browse()).snapshots).toMatchObject([
    { coverage: 'partial' },
    { coverage: 'complete', id: full.lastPublication },
  ]);
  const date = join(pair.directory, partial.lastPublication!);
  await expect(stat(join(date, 'recovery.ndjson'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(date, 'manifest.ndjson'), 'utf8')).not.toContain('notes');
  const dates = () =>
    expectJson(
      200,
      httpRequest(pair.destination.base + '/api/recovery/dates/' + pair.incoming.id, { token: pair.destination.token })
    );
  expect(await dates()).toMatchObject([{ reason: 'partial' }, { snapshot: full.lastPublication, users: 2 }]);
  const record = join(date, 'stats.json');
  const original = await readFile(record);
  await writeFile(record, JSON.stringify({ format: 0 }));
  expect((await dates())[0]).toMatchObject({ reason: 'legacy' });
  await writeFile(record, original);
  const recovery = join(pair.directory, full.lastPublication!, 'recovery.ndjson');
  const content = await readFile(recovery);
  await writeFile(recovery, content.subarray(0, -1));
  expect((await dates())[1]).toMatchObject({ reason: 'damaged' });
  await writeFile(recovery, content);
  await pair.removeSnapshot(full.lastPublication!);
  expect((await pair.destination.send('', undefined, 'GET'))[0]).toMatchObject({
    lastCompleteAt: null,
    lastCompletePublishedAt: null,
    recoveryWarning: 'missing',
  });
  await pair.browse();
  expect(await pair.list()).toMatchObject({ lastCompleteAt: null, recoveryWarning: 'missing' });
}, 120_000);
