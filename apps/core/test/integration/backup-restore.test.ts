import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BackupRunner } from '#build/services/backup-runner.service';
import { pairedBackup } from '../fixtures/backup-pair';

it('resumes after a receiver restart and restores files and notes even if another snapshot is damaged', async () => {
  const pair = await pairedBackup();
  const { source, destination, prisma, state, content, folder, note, target, remote, directory } = pair;

  state.dropWrite = true;
  await source.send(target + '/trigger', {});
  const interrupted = await pair.wait();
  expect(interrupted).toMatchObject({ lastError: 'api.backup.peer', runCount: 0, retryCount: 1 });
  expect(interrupted.nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
  expect((await pair.browse()).snapshots).toHaveLength(0);
  expect(state.bytes).toBeGreaterThan(0);
  const removing = join(directory, '.removing');
  await mkdir(removing);
  await writeFile(join(removing, 'leftover'), 'interrupted pruning');
  await destination.restart();
  await expect(stat(removing)).rejects.toMatchObject({ code: 'ENOENT' });
  // The test added an unrecorded tree. Never turn its removal into free quota.
  expect((await destination.send('', undefined, 'GET'))[0].space.uncertain).toBe(true);
  expect((await destination.send(remote + '/recount', {})).temporaryBytes).toBeGreaterThan(0);
  expect(await destination.cached()).toEqual({ status: 'unmeasured', usage: null });
  expect(await destination.usage()).toMatchObject({ bytes: 0, count: 0 });
  const runner = pair.app.get(BackupRunner);
  await runner.poll();
  expect((await pair.read()).retryCount).toBe(1);
  {
    using retry = vi.spyOn(Date, 'now').mockReturnValue(interrupted.nextRunAt!.getTime());
    await runner.poll();
  }
  expect(await pair.wait()).toMatchObject({ runCount: 1, retryCount: 0, lastStats: { totalCount: 5 } });
  expect(state.bytes).toBeLessThan(content.length + 4096);
  expect(await readdir(join(pair.tempDir, 'appdata', 'backup-exports'))).toEqual([]);
  const first = (await pair.browse()).snapshots[0].id;
  if (!first) throw new Error('Missing first snapshot ID');
  const sharedBytes = content.length + 'original photo'.length + 'sidecar'.length;
  const noteBytes = (await stat(join(directory, first, 'notes', 'data', note.id + '.json'))).size;
  const firstBytes = sharedBytes + 'original'.length + noteBytes + (await pair.metadataBytes(first));
  expect(await destination.cached()).toMatchObject({ status: 'stale', usage: { bytes: 0 } });
  expect(await destination.usage()).toMatchObject({ bytes: firstBytes, count: 8 });
  expect(await source.usage()).toMatchObject({ bytes: 0, count: 0 });
  expect((await readFile(pair.large(first))).equals(content)).toBe(true);
  expect(await readFile(join(directory, first, 'photos', 'personal-admin', 'example.jpg.xmp'), 'utf8')).toBe('sidecar');
  expect((await pair.browse({ snapshot: first, path: 'files/personal-admin/folder' })).entries).toHaveLength(2);

  const replay = await fetch(destination.base + '/api/backups/peer', {
    method: 'POST',
    headers: state.ready as Record<string, string>,
    body: '{}',
  });
  expect(replay.status).toBe(403);

  await unlink(join(folder, 'small.txt'));
  await prisma.note.delete({ where: { id: note.id } });
  state.bytes = 0;
  expect((await pair.run()).runCount).toBe(2);
  const [second, previous] = (await pair.browse()).snapshots;
  if (!second.id) throw new Error('Missing second snapshot ID');
  expect(previous.id).toBe(first);
  expect(state.bytes).toBeLessThan(512);
  expect((await stat(pair.large(second.id))).ino).toBe((await stat(pair.large(first))).ino);
  const secondMetadata = await pair.metadataBytes(second.id);
  expect(await destination.cached()).toMatchObject({ status: 'stale', usage: { bytes: firstBytes } });
  expect(await destination.usage()).toMatchObject({ bytes: firstBytes + secondMetadata, count: 11 });
  expect(await pair.restore(first, 'files/personal-admin/folder')).toEqual({ restored: 1, skipped: 1 });
  expect(await readFile(join(folder, 'small.txt'), 'utf8')).toBe('original');
  expect(await pair.restore(first, 'notes')).toEqual({ restored: 1, skipped: 0 });
  await prisma.note.update({ where: { id: note.id }, data: { content: 'updated' } });
  expect(await pair.restore(first, 'notes')).toEqual({ restored: 0, skipped: 1 });
  expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('updated');
  expect(await pair.restore(first, 'notes', 'replace')).toEqual({ restored: 1, skipped: 0 });
  expect((await prisma.note.findUniqueOrThrow({ where: { id: note.id } })).content).toBe('original note');
  await unlink(join(folder, 'large.bin'));
  expect(await pair.restore(first, 'files/personal-admin/folder/large.bin')).toEqual({ restored: 1, skipped: 0 });
  expect((await readFile(join(folder, 'large.bin'))).equals(content)).toBe(true);

  const metadata = join(directory, first, 'stats.json');
  await writeFile(metadata, '{');
  const damaged = await pair.browse();
  expect(damaged.snapshots).toMatchObject([second, { id: first, damage: 'metadata', createdAt: null }]);
  expect(await destination.send(remote + '/browse', {})).toMatchObject(damaged);
  await source.send(target + '/restore', { snapshot: first, path: '', notes: 'merge' }, 'POST', 409);
  await unlink(join(folder, 'large.bin'));
  expect(await pair.restore(second.id, 'files/personal-admin/folder/large.bin')).toEqual({ restored: 1, skipped: 0 });
  expect((await readFile(join(folder, 'large.bin'))).equals(content)).toBe(true);
}, 120_000);
