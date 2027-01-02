import { mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DriveMount } from '#build/common/drive-mount';
import { signInAt } from '../test/fixtures/browser';
import { setupOwner, startCore } from '../test/fixtures/core';
import { replacement } from '../test/fixtures/recovery';

it('backs up with the browser closed and imports from the drive without adding a peer', async (ctx) => {
  await using drive = await mkdtempDisposable(join(tmpdir(), 'stowfinch-disk-'));
  const server = await startCore();
  await setupOwner(server.apiUrl);
  const shelf = await server.prisma.shelf.findFirstOrThrow();
  await writeFile(join(server.tempDir, 'files', shelf.id, 'offline.txt'), 'offline original');
  await writeFile(join(server.tempDir, 'storage', shelf.id, 'unindexed.jpg'), 'waiting for a scan');
  const disk = server.app.get(DriveMount);
  vi.spyOn(disk, 'open').mockResolvedValue({
    root: drive.path,
    instance: 'drive',
    mode: 'rw',
    check: async () => {},
    syncRoot: async () => {},
  });
  const sync = vi.spyOn(disk, 'syncDirectory').mockResolvedValue(undefined);
  const page = await signInAt(ctx, server.baseUrl, 'owner', { viewport: { width: 390, height: 844 } });
  await page.goto('/backups');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Open drive').click();
  await button('Register drive').click();
  await button('Preview backup').click();
  await page.getByText(/^Estimated new data/).waitFor();
  await page.getByText(/^1 unindexed file/).waitFor();
  await button('Back up entire library').click();
  await page.getByText(/^Last saved/).waitFor();
  await page.getByText(/^Eject through the host/).waitFor();
  const first = (await server.prisma.backupDrive.findFirstOrThrow()).lastSnapshot;
  await button('Preview backup').click();
  await page.getByText(/^Previous snapshot/).waitFor();
  await page.getByText('Reused from last backup').waitFor();
  const resume = Promise.withResolvers<void>();
  sync.mockReturnValueOnce(resume.promise);
  try {
    await button('Back up entire library').click();
    await page.getByText(/^Saving and verifying/).waitFor();
    await page.context().close();
  } finally {
    resume.resolve();
  }
  await expect
    .poll(async () => (await server.prisma.backupDrive.findFirstOrThrow()).lastSnapshot, { timeout: 10000 })
    .not.toBe(first);
  const review = await signInAt(ctx, server.baseUrl, 'owner');
  await review.goto('/backups');
  await review.getByRole('button', { name: 'Open drive' }).click();
  await review.getByRole('button', { name: 'Preview cleanup' }).click();
  await review.getByText(/^Permanently delete these older/).waitFor();
  await review.getByRole('button', { name: 'Confirm cleanup' }).click();
  await review.getByText(/^Eject through the host/).waitFor();
  await review.context().close();
  await server.destroy();

  await using rebuilt = await mkdtempDisposable(join(tmpdir(), 'stowfinch-rebuilt-'));
  const target = await replacement(rebuilt.path, undefined, drive.path);
  const owner = await signInAt(ctx, new URL(target.api).origin, 'owner');
  await owner.goto('/backups');
  await owner.getByRole('button', { name: 'Library recovery' }).click();
  await owner.getByRole('combobox', { name: /^Snapshot/ }).click();
  await owner.getByRole('option', { name: /^Captured/ }).click();
  await owner.getByRole('button', { name: 'Transfer from drive' }).click();
  await owner.getByText(/^Map owner/).waitFor();
  await owner.getByRole('button', { name: 'Confirm and import library' }).click();
  await owner.getByText(/Recovery complete/).waitFor();
  const personal = await target.db.shelf.findFirstOrThrow();
  expect(await readFile(join(target.files, personal.id, 'offline.txt'), 'utf8')).toBe('offline original');
}, 120000);
