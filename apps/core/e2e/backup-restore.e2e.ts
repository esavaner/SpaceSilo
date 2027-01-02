import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pairedBackup } from '../test/fixtures/backup-pair';
import { signInAt } from '../test/fixtures/browser';

it('lets the source cancel, then restore a missing file without allowing snapshot deletion', async (ctx) => {
  const { source, destination, remote, run, folder, state } = await pairedBackup();
  const { lastPublication } = await run();
  await destination.send(remote + '/snapshots/' + lastPublication, { pinned: true }, 'PATCH');
  const missing = join(folder, 'small.txt');
  await unlink(missing);
  const page = await signInAt(ctx, source.base, 'owner');
  await page.goto('/backups');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await button('Snapshots').click();
  const snapshot = page.getByRole('dialog').getByRole('button', { name: /\d{4}/ });
  await snapshot.waitFor();
  await snapshot.getByText(/^Pinned/).waitFor();
  expect(await button(/^(Pin|Unpin) snapshot/).count()).toBe(0);
  expect(await button(/^Delete snapshot/).count()).toBe(0);
  await snapshot.click();
  await button('Restore entire snapshot').click();
  await button('Cancel').click();
  await expect(readFile(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  await button('Restore entire snapshot').click();
  const release = Promise.withResolvers<void>();
  state.holdRestore = release.promise;
  try {
    await button('Restore').click();
    await ctx.expect.poll(() => !state.holdRestore).toBe(true);
    expect(await button('Cancel').isDisabled()).toBe(true);
  } finally {
    release.resolve();
  }
  await page.getByText(/^Restore finished/).waitFor();
  expect(await readFile(missing, 'utf8')).toBe('original');
});
