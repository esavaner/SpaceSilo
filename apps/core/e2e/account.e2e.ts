import { unzipSync } from 'fflate';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { createAccount, newPage, openServerTab, selectionAction, signIn, signInExisting } from '../test/fixtures/web';

// Gallery rebuilds affect all shelves on this server.
it('distinguishes a Gallery rebuild from a repeat scan and explains skipped files in Details', async (ctx) => {
  const { storage } = await createAccount('scanner');
  await writeFile(join(storage, 'trip.bin'), 'original');
  await mkdir(join(dirname(storage), '_reserved'));
  const page = await signInExisting(ctx, 'owner');
  await openServerTab(page, 'Settings');
  const mode = page.getByRole('combobox', { name: /^Scan type/ });
  const scan = page.getByRole('button', { name: 'Scan', exact: true });
  await mode.click();
  await page.getByRole('option', { name: 'Rebuild Gallery from all files' }).click();
  await scan.click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Files added back to Gallery').waitFor();
  await mode.click();
  await page.getByRole('option', { name: 'Find new files', exact: true }).click();
  await scan.click();
  await page.getByText('No new files found.').waitFor();
  expect(await page.getByText('Unchanged or skipped files').count()).toBe(0);
  await page.getByRole('button', { name: /Scan complete.*Details/ }).click();
  const details = page.getByRole('dialog', { name: 'Scan complete' });
  await details.getByText('Unchanged or skipped files').waitFor();
  await details.getByText(/_reserved/).waitFor();
});

it.concurrent('lets a guest unlock and download the selected file through a password-protected link', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'sender');
  await writeFile(join(folder, 'trip.txt'), 'Train at noon');
  await writeFile(join(folder, 'private.txt'), 'private');
  await page.goto('/files');
  await page.getByRole('button', { name: /^trip\.txt,/ }).click({ modifiers: ['Control'] });
  await selectionAction(page, 'Create link');
  await page.getByLabel('Password (optional)', { exact: true }).fill('Trip-password1');
  await page.getByRole('button', { name: 'Create link' }).click();

  const guest = await newPage(ctx);
  await guest.goto(await page.getByLabel('Guest link').inputValue());
  await guest.getByLabel('Password', { exact: true }).fill('Trip-password1');
  expect(await guest.getByText('trip.txt').count()).toBe(0);
  await guest.getByRole('button', { name: 'Continue' }).click();
  await guest.getByText('Train at noon').waitFor();
  expect(await guest.getByText('private.txt').count()).toBe(0);
  const [file] = await Promise.all([
    guest.waitForEvent('download'),
    guest.getByRole('link', { name: 'Download', exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('trip.txt');
  expect(await readFile(await file.path(), 'utf8')).toBe('Train at noon');
});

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

it.concurrent('pages signed-in devices and returns to the previous page after revoking its last entry', async (ctx) => {
  const { page, prisma, userId } = await signIn(ctx, 'many-devices');
  const now = Date.now();
  await prisma.session.createMany({
    data: Array.from({ length: 5 }, (_, i) => ({
      userId,
      tokenHash: 'unused',
      deviceLabel: `Phone ${i + 1}`,
      lastUsedAt: new Date(now - (i + 1) * 60_000),
      expiresAt: new Date(now + 3_600_000),
    })),
  });
  await openServerTab(page, 'Account');
  const current = page.getByText('This device', { exact: true });
  const oldest = page.getByText('Phone 5', { exact: true });
  await current.waitFor();
  expect(await oldest.count()).toBe(0);
  await page.getByRole('button', { name: 'Next page' }).click();
  await oldest.waitFor();
  expect(await current.count()).toBe(0);
  await page.getByRole('button', { name: 'Sign out', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await current.waitFor();
  expect(await page.getByRole('button', { name: 'Next page' }).count()).toBe(0);
});

it.concurrent('reuses the member list when switching from invitations to ownership transfer', async (ctx) => {
  const { page, prisma, userId, serverOwnerId } = await signIn(ctx, 'transfer');
  const { id } = await prisma.shelf.create({
    data: { name: 'Trip', ownerId: userId, members: { create: { userId: serverOwnerId, access: 'edit' } } },
  });
  let lookups = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/shelves/' + id) lookups++;
  });
  await page.goto('/sharing');
  const choose = async (name: string) => {
    await page.getByRole('button', { name: 'Actions for Trip' }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  await choose('Edit shelf');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(lookups).toBe(0);
  await choose('Invite members');
  await page.getByRole('button', { name: 'Send invitations' }).waitFor();
  expect(lookups).toBe(1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await choose('Transfer ownership');
  await page.getByRole('combobox', { name: /^New owner/ }).click();
  await page.getByRole('option', { name: /owner@example.test/ }).click();
  expect(lookups).toBe(1);
  await page.getByRole('button', { name: 'Transfer ownership' }).click();
  await page.getByText('Shelf ownership transferred').waitFor();
  expect((await prisma.shelf.findUniqueOrThrow({ where: { id } })).ownerId).toBe(serverOwnerId);
});

it.concurrent('accepts a read-only invitation and downloads a folder ZIP or its individual file', async (ctx) => {
  const { page, prisma, userId, serverOwnerId, folder } = await signIn(ctx, 'reader');
  const { id } = await prisma.shelf.create({
    data: {
      name: 'Shared',
      ownerId: serverOwnerId,
      invites: { create: { inviteeId: userId, inviterId: serverOwnerId, access: 'read' } },
    },
  });
  const dir = join(dirname(folder), id, 'Reports');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'summary.txt'), 'report');
  await page.goto('/sharing');
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await page.getByRole('link', { name: /Shared.*Read only/ }).waitFor();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  // Exercise the browser download path without a native file picker.
  await page.evaluate(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
  const download = async (name: string, label: string, filename = name) => {
    await page.getByRole('button', { name: 'Actions for ' + name, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Info' }).waitFor();
    expect(await page.getByRole('menuitem').count()).toBe(2);
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: label }).click(),
    ]);
    expect(file.suggestedFilename()).toBe(filename);
    return readFile(await file.path());
  };
  const zip = unzipSync(await download('Reports', 'Download ZIP', 'Reports.zip'));
  await page.getByRole('button', { name: /^Reports,/ }).click();
  await page.getByRole('button', { name: /^summary\.txt,/ }).waitFor();
  const file = await download('summary.txt', 'Download');
  expect(file.toString()).toBe('report');
  expect(zip['Reports/summary.txt']).toEqual(new Uint8Array(file));
});
