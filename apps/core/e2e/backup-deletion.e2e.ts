import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { pairedBackup } from '../test/fixtures/backup-pair';
import { signInAt } from '../test/fixtures/browser';

it('deletes only the confirmed copy and lists what remains before clearing a retained backup', async (ctx) => {
  const { destination, incoming, remote, inventory, run, large, directory } = await pairedBackup();
  await run();
  await run();
  const [latest, older] = (await inventory()).snapshots;
  await destination.send(remote, undefined, 'DELETE');
  const page = await signInAt(ctx, destination.base, 'owner', { viewport: { width: 390, height: 844 } });
  await page.goto('/backups');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const snapshots = page.getByRole('button', { name: 'Snapshots', exact: true });
  const clear = page.getByRole('button', { name: 'Clear retained backup', exact: true });
  await snapshots.click();
  const remove = dialog.getByRole('button', { name: /^Delete snapshot from/ });
  await remove.nth(1).waitFor();
  const date = (snapshot: { createdAt: string }) => {
    const time = new Date(snapshot.createdAt);
    return time.toLocaleDateString('en-GB', { dateStyle: 'medium' }) + ' · ' + time.toLocaleTimeString('en-GB');
  };
  expect(await remove.first().getAttribute('aria-label')).toBe('Delete snapshot from ' + date(latest));
  await dialog
    .getByRole('button', { name: /^Pin snapshot from/ })
    .nth(1)
    .click();
  const unpin = button('Unpin snapshot from ' + date(older));
  await unpin.waitFor();
  expect(await remove.count()).toBe(1);
  expect((await inventory()).snapshots[1]).toMatchObject({ id: older.id, pinned: true });
  await dialog.getByTitle('Close').click();
  await clear.click();
  await dialog.getByText(/^Open Snapshots on the destination/).waitFor();
  await dialog.getByText(date(older), { exact: true }).waitFor();
  expect(await button('Clear retained backup').count()).toBe(0);
  await dialog.getByTitle('Close').click();
  await snapshots.click();
  await unpin.click();
  await remove.nth(1).waitFor();
  await remove.first().click();
  await dialog.getByText(date(latest), { exact: true }).waitFor();
  await dialog.getByText(/^This is the newest snapshot/).waitFor();
  await button('Cancel').click();
  await remove.first().click();
  expect(existsSync(large(latest.id))).toBe(true);
  await button('Delete snapshot').click();
  await ctx.expect.poll(() => remove.count()).toBe(1);
  expect(existsSync(large(latest.id))).toBe(false);
  expect(existsSync(large(older.id))).toBe(true);
  await dialog.getByRole('button', { name: /^\d{1,2} \w+ \d{4}/ }).click();
  await button('Back').waitFor();
  expect(await remove.count()).toBe(0);
  await button('Close').click();
  await clear.click();
  await dialog.getByText('Home to Archive').waitFor();
  await dialog.getByText('Backup ID · ' + incoming.pairId).waitFor();
  await dialog.getByText(date(older), { exact: true }).waitFor();
  await button('Cancel').click();
  await dialog.waitFor({ state: 'hidden' });
  await clear.click();
  expect(existsSync(large(older.id))).toBe(true);
  await button('Clear retained backup').click();
  await page.getByText('Retained backup cleared').waitFor();
  expect(existsSync(directory)).toBe(false);
});
