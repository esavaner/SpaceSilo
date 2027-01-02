import { DAY_MS, transferChunkSize } from '@repo/shared/common';
import type { BackupResponse } from '@repo/shared/common';
import { BackupRunner } from '#build/services/backup-runner.service';
import { expect, it, vi } from 'vitest';
import { pairedBackup, startReceiver } from '../fixtures/backup-pair';

it('keeps a progressing seed across multiple days, runs another daily plan and catches up once', async () => {
  const pair = await pairedBackup();
  const { source, destination, prisma, app, outgoing, state } = pair;
  const runner = app.get(BackupRunner);
  const schedule = '0 2 * * *';
  await destination.send(pair.remote, { schedule }, 'PATCH');
  await source.send(pair.target, { schedule }, 'PATCH');
  await using cleanup = new AsyncDisposableStack();
  const third = await startReceiver(cleanup);
  third.trust();
  const config = {
    ...pair.config,
    schedule,
    copyFiles: false,
    copyPhotos: false,
    destinationServerKey: 'third',
    destinationServerBaseUrl: third.url,
  };
  const daily: BackupResponse = await source.send('/outgoing', config);
  const incoming = await third.send('/incoming', {
    ...config,
    pairId: daily.pairId,
    publicKey: daily.publicKey,
  });
  await source.send('/' + daily.id, { publicKey: incoming.publicKey }, 'PATCH');
  const start = Date.now() - 3 * DAY_MS;
  await prisma.backup.update({
    where: { id: outgoing.id },
    data: { scheduleStartedAt: new Date(start), nextRunAt: new Date(start + DAY_MS) },
  });
  const slow = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  // Keep the signed clocks aligned. Let the next real chunk make progress
  // before the scheduler sees the old claim.
  await destination.command(start);
  vi.useFakeTimers({ toFake: ['Date'], now: start });
  try {
    state.afterWrite = async () => {
      vi.useRealTimers();
      await destination.command(0);
      state.afterWrite = async () => {
        resumed.resolve();
        await slow.promise;
      };
    };
    await runner.start(outgoing.id);
    await resumed.promise;
    await prisma.backup.update({ where: { id: daily.id }, data: { nextRunAt: new Date(start) } });
    await runner.poll();
    await vi.waitFor(
      async () => {
        expect(await prisma.backup.findUniqueOrThrow({ where: { id: daily.id } })).toMatchObject({
          running: false,
          runCount: 1,
          lastError: null,
        });
      },
      { timeout: 10000 }
    );
    const plans: BackupResponse[] = await source.send('', undefined, 'GET');
    expect(plans.find((plan) => plan.id === outgoing.id)).toMatchObject({
      running: true,
      processedBytes: transferChunkSize,
      missedSince: expect.any(String),
    });
    expect((await pair.inventory()).snapshots).toHaveLength(0);
  } finally {
    vi.useRealTimers();
    slow.resolve();
  }
  const seed = await pair.wait();
  expect(seed).toMatchObject({ runCount: 1, lastCapturedAt: new Date(start), lastError: null });
  expect(seed.nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now());
  await runner.poll();
  const caughtUp = await pair.wait();
  expect(caughtUp.runCount).toBe(2);
  expect(caughtUp.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  expect(caughtUp.lastCapturedAt!.getTime()).toBeGreaterThanOrEqual(seed.lastSuccessAt!.getTime());
  await runner.poll();
  expect((await pair.inventory()).snapshots).toHaveLength(2);
  expect(await pair.read()).toMatchObject({ running: false, runCount: 2 });
}, 60000);
