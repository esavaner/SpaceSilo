import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openServerTab, signIn, signInExisting } from '../test/fixtures/web';

it.concurrent('shows notes immediately and measures files across shelves only on request', async (ctx) => {
  const { page, folder, createShelf, prisma, userId } = await signIn(ctx, 'overview');
  const note = { ownerId: userId, shelfId: 'overview', content: 'a'.repeat(1024) };
  await prisma.note.createMany({ data: [note, { ...note, deletedAt: new Date() }] });
  const archive = await createShelf('Archive');
  const file = join(folder, 'draft.txt');
  await writeFile(file, Buffer.alloc(1024));
  await writeFile(join(archive, 'first.txt'), Buffer.alloc(2048));
  await writeFile(join(archive, 'second.txt'), Buffer.alloc(3072));

  await openServerTab(page, 'Overview');
  await page.getByText('Scan storage to include Files and deleted files.').waitFor();
  await page.getByText('Originals', { exact: true }).first().waitFor();
  await page.getByText('Note trash', { exact: true }).first().waitFor();
  await page.getByText('2.0 KB', { exact: true }).waitFor();
  const files = page.getByText('FILES_PATH', { exact: true });
  expect(await files.count()).toBe(0);

  await page.getByRole('button', { name: 'Scan storage', exact: true }).click();
  await files.waitFor();
  await page.getByText('8.0 KB', { exact: true }).waitFor();
  await page.getByText('75%', { exact: true }).waitFor();
  await page.getByText('Avg. 2.0 KB', { exact: true }).waitFor();
  await writeFile(file, Buffer.alloc(5120));
  await page.getByRole('button', { name: 'Rescan storage' }).click();
  await page.getByText('12.0 KB', { exact: true }).waitFor();
});

it.concurrent('signs out only the other device after confirmation', async (ctx) => {
  const { page, prisma, userId } = await signIn(ctx, 'devices');
  const sessions = () => prisma.session.findMany({ where: { userId }, select: { id: true } });
  const current = await sessions();
  await signInExisting(ctx, 'devices');
  await openServerTab(page, 'Account');
  await page.getByText('This device', { exact: true }).waitFor();
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  // The account also has its own sign-out button below the device list.
  expect(await signOut.count()).toBe(2);
  await signOut.first().click();
  const confirm = page.getByRole('dialog', { name: 'Sign out this device?' });
  await confirm.waitFor();
  expect(await sessions()).toHaveLength(2);
  await confirm.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('Device signed out').waitFor();
  expect(await sessions()).toEqual(current);
});
