import { DAY_MS } from '@repo/shared/common';
import { receiveSnapshot } from '#build/common/backup-snapshot-receiver';
import { BackupRunner } from '#build/services/backup-runner.service';
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { setupAccounts, startCore } from '../fixtures/core';
import { incomingBackup } from '../fixtures/backup-pair';

it('expires only idle staging, retrying in batches without scanning dated or retained copies', async () => {
  const { app, apiUrl, prisma, tempDir } = await startCore();
  const { userId } = await setupAccounts(apiUrl, 'admin');
  const runner = app.get(BackupRunner);
  const retained = await incomingBackup(prisma, userId, 'retained', true);
  const backup = await incomingBackup(prisma, userId, 'current', false);
  backup.copyFiles = true;
  const storage = join(tempDir, 'storage');
  const dir = join(storage, '_backups', backup.id);
  const parts = join(dir, '.parts');
  const pending = join(dir, '.pending');
  const removing = join(dir, '.expiring');
  const keep = join(storage, '_backups', retained.id, '.parts');
  await fs.mkdir(keep, { recursive: true });
  const peer = (op: string, data: object) => receiveSnapshot(prisma, backup, op, data, Buffer.alloc(0));
  const id = await peer('snapshot.begin', { sourceCreatedAt: new Date().toISOString() });
  const dated = join(dir, '2026-03-02T03-04-05.000Z-' + randomUUID());
  const original = join(dated, 'original');
  await fs.mkdir(dated);
  await fs.writeFile(original, 'untouched');
  await fs.link(original, join(pending, 'shared'));
  await fs.symlink(dated, join(pending, 'outside'), 'junction');
  await Promise.all(Array.from({ length: 520 }, (_, i) => fs.link(original, join(parts, String(i)))));
  // The fixture created the links and directories outside the receiver.
  await prisma.backup.update({
    where: { id: backup.id },
    data: { temporaryBytes: 526 * 4096, updatedAt: backup.updatedAt },
  });

  let time = Date.now();
  using clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
  async function advance(ms = DAY_MS / 24) {
    time += ms;
    await runner.poll();
  }
  await advance(8 * DAY_MS);
  expect(existsSync(parts)).toBe(true);
  await peer('snapshot.plan', {
    id,
    entries: [{ path: 'files', directory: true, size: 0, mtimeMs: 1, version: 'a'.repeat(64) }],
  });
  await peer('snapshot.status', { id });
  await advance(6 * DAY_MS);
  expect(existsSync(pending)).toBe(true);
  using expiry = setTimeout(() => {}, 60_000);
  runner.restores.set(backup.id, expiry);
  await advance(2 * DAY_MS);
  runner.restores.delete(backup.id);
  await runner.exclusive(backup.id, () => advance());
  expect(existsSync(parts)).toBe(true);
  const offline = join(tempDir, 'offline');
  await fs.rename(storage, offline);
  await advance();
  expect(existsSync(storage)).toBe(false);
  await fs.rename(offline, storage);
  using listing = vi.spyOn(fs, 'readdir');
  using read = vi.spyOn(fs, 'readFile');
  let request: Promise<string> | undefined;
  using interrupted = vi.spyOn(fs, 'unlink').mockImplementationOnce(async () => {
    request = runner.exclusive(backup.id, async () => 'ready');
    throw new Error('disk busy');
  });
  await advance();
  await expect(request).resolves.toBe('ready');
  expect(existsSync(removing)).toBe(true);
  await runner.poll();
  expect(interrupted).toHaveBeenCalledTimes(1);
  await advance();
  expect(existsSync(removing)).toBe(true);
  expect((await fs.stat(original)).nlink).toBe(10);
  await advance();
  expect(listing).not.toHaveBeenCalled();
  expect(read.mock.calls.some(([file]) => String(file).includes('manifest.ndjson'))).toBe(false);
  expect(await fs.readdir(dir)).toEqual([basename(dated)]);
  expect(await prisma.backup.findUniqueOrThrow({ where: { id: backup.id } })).toMatchObject({
    temporaryBytes: 0,
    pendingWrite: null,
  });
  expect((await fs.stat(original)).nlink).toBe(1);
  expect(await fs.readFile(original, 'utf8')).toBe('untouched');
  expect(existsSync(keep)).toBe(true);
}, 120_000);
