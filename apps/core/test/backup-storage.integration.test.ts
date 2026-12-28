import fs from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { importBuilt, startCore } from './core-fixture';

it('shares a background measurement, yields to removal and never caches a partial or unavailable scan as zero', async () => {
  const { app, tempDir, prisma } = await startCore();
  const { BackupStorageService } = await importBuilt('services/backup-storage.service');
  const storage = app.get(BackupStorageService);
  const root = join(tempDir, 'storage');
  const offline = join(tempDir, 'offline');
  const wait = (status: string) =>
    vi.waitFor(() => {
      const result = storage.read();
      expect(result.status).toBe(status);
      return result.usage;
    });

  await fs.rename(root, offline);
  expect(storage.read()).toEqual({ status: 'unmeasured', usage: null });
  storage.refresh();
  expect(storage.read()).toEqual({ status: 'calculating', usage: null });
  expect(await wait('unavailable')).toBeNull();
  await fs.rename(offline, root);

  const user = await prisma.user.create({ data: { email: 'admin@example.test', password: 'unused', role: 'admin' } });
  const incoming = async (id: string, unlinked: boolean) => {
    await prisma.backup.create({
      data: {
        id,
        unlinked,
        pairId: id,
        direction: 'incoming',
        schedule: '0 1 * * *',
        pending: false,
        sourceServerLabel: 'Home',
        sourceServerKey: 'home',
        sourceServerBaseUrl: 'https://home.test',
        destinationServerLabel: 'Archive',
        destinationServerKey: 'archive',
        destinationServerBaseUrl: 'https://archive.test',
        publicKey: 'fixture',
        createdById: user.id,
      },
    });
    const snapshot = join(root, '_backups', id, 'damaged-id');
    await fs.mkdir(snapshot, { recursive: true });
    await fs.writeFile(join(snapshot, 'stats.json'), '{}');
    return snapshot;
  };
  const old = await incoming('retained', true);
  const current = await incoming('current', false);
  await fs.writeFile(join(current, 'original'), '12345');
  await fs.link(join(current, 'original'), join(old, 'shared'));
  storage.refresh();
  const initial = await wait('ready');
  expect(initial).toMatchObject({ bytes: 9, count: 3 });

  const resume = Promise.withResolvers<void>();
  onTestFinished(() => resume.resolve());
  const lstat = fs.lstat;
  using inspect = vi.spyOn(fs, 'lstat').mockImplementation(async (path, options) => {
    if (String(path).endsWith('stats.json')) await resume.promise;
    return lstat(path, options);
  });
  expect(storage.read().usage).toEqual(initial);
  expect(inspect).not.toHaveBeenCalled();
  storage.refresh();
  expect(storage.read()).toEqual({ status: 'calculating', usage: initial });
  await vi.waitFor(() => expect(inspect.mock.calls.some(([path]) => String(path).endsWith('stats.json'))).toBe(true));
  storage.refresh();
  expect(storage.read()).toEqual({ status: 'calculating', usage: initial });
  const remove = storage.change(() => fs.rename(old, join(tempDir, 'removed')));
  resume.resolve();
  await remove;
  expect(storage.read()).toEqual({ status: 'stale', usage: initial });
  storage.refresh();
  expect(await wait('ready')).toMatchObject({ bytes: 7, count: 2 });

  await fs.symlink(join(tempDir, 'removed'), join(current, 'outside'), 'junction');
  storage.refresh();
  expect(await wait('stale')).toMatchObject({ bytes: 7, count: 2 });
  await fs.unlink(join(current, 'outside'));
  storage.refresh();
  expect(await wait('ready')).toMatchObject({ bytes: 7, count: 2 });
}, 120_000);
