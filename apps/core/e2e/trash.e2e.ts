import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { selectionAction, signIn } from '../test/fixtures/web';

it.concurrent('previews the trashed original and restores it beside a replacement', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'recovery');
  const work = join(folder, 'Work');
  const report = join(work, 'report.txt');
  await mkdir(join(work, 'Drafts'), { recursive: true });
  await writeFile(join(work, 'Drafts', 'intro.txt'), 'Draft');
  await writeFile(report, 'Original report');
  await page.goto('/files');
  await page.getByRole('button', { name: /^Work,/ }).click();
  await page.getByRole('button', { name: /^report\.txt,/ }).waitFor();
  await page.getByRole('checkbox', { name: 'Select all loaded items' }).click();
  await selectionAction(page, 'Move to Trash');
  await page.getByRole('dialog').getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByText('No files', { exact: true }).waitFor();
  await writeFile(report, 'Replacement', { flag: 'wx' });
  await page.goto('/trash');
  await page.getByText('report.txt', { exact: true }).waitFor();
  expect(await page.getByText('/Work', { exact: true }).count()).toBe(2);
  await page.getByText(/15\.0 B ·/).waitFor();
  let lookups = 0;
  page.on('request', (request) => {
    if (/^\/api\/files(\/viewer-token|\/info)?$/.test(new URL(request.url()).pathname)) lookups++;
  });
  await page.getByRole('button', { name: /^Preview Work\/report\.txt,/ }).click();
  await page.getByText('Original report', { exact: true }).waitFor();
  expect(lookups).toBe(1);
  await page.getByRole('button', { name: 'Close viewer' }).click();
  await page.getByRole('checkbox', { name: /^Select Work\/Drafts,/ }).check();
  await page.getByRole('checkbox', { name: /^Select Work\/report\.txt,/ }).check();
  await page.getByRole('button', { name: /^Restore Work\/report\.txt,/ }).click();
  await page.getByText(/Both copies were kept/).waitFor();
  await page.getByText('1 selected', { exact: true }).waitFor();
  await selectionAction(page, 'Restore selected');
  await page.getByText('Trash is empty').waitFor();
  expect(await readFile(join(work, 'Drafts', 'intro.txt'), 'utf8')).toBe('Draft');
  expect(await readFile(report, 'utf8')).toBe('Replacement');
  expect(await readFile(join(work, 'report (1).txt'), 'utf8')).toBe('Original report');
});

it.concurrent('skips read-only notes during a sweep and keeps the remaining selection after a restore', async (ctx) => {
  const { page, prisma, userId, serverOwnerId } = await signIn(ctx, 'selection');
  const shared = await prisma.shelf.create({
    data: { name: 'Shared', ownerId: serverOwnerId, members: { create: { userId, access: 'read' } } },
  });
  const personal = { ownerId: userId, shelfId: 'selection' };
  await prisma.note.createMany({
    data: [
      { ...personal, title: 'Ideas / plans', content: 'Book a train', deletedAt: new Date(3000) },
      { ownerId: serverOwnerId, shelfId: shared.id, title: 'Shared note', content: 'Keep', deletedAt: new Date(2000) },
      { ...personal, title: 'Shopping', content: 'Milk', deletedAt: new Date(1000) },
    ],
  });
  await page.goto('/trash');
  await page.getByText('Ideas / plans', { exact: true }).waitFor();
  const plans = page.getByRole('button', { name: /^Preview Ideas/ });
  await plans.click();
  const preview = page.getByRole('dialog', { name: 'Ideas / plans' });
  await preview.getByText('Book a train').waitFor();
  await preview.getByRole('button', { name: 'Close' }).click();
  expect(await page.getByRole('checkbox', { name: /^Select Shared note/ }).isDisabled()).toBe(true);
  expect(await page.getByRole('button', { name: /^Restore Shared note/ }).count()).toBe(0);
  await plans.dragTo(page.getByRole('button', { name: /^Preview Shopping/ }));
  await page.getByText('2 selected', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^Restore Ideas/ }).click();
  await page.getByText('1 selected', { exact: true }).waitFor();
  expect(await page.getByRole('checkbox', { name: /^Select Shopping/ }).isChecked()).toBe(true);
  await selectionAction(page, 'Delete permanently');
  const confirm = page.getByRole('dialog', { name: 'Delete permanently' });
  await confirm.getByText(/Permanently delete the selected items/).waitFor();
  await confirm.getByRole('button', { name: 'Delete permanently' }).click();
  await page.getByText('Notes (1)').waitFor();
  await page.getByText('Shared note', { exact: true }).waitFor();
  expect(await prisma.note.count({ where: personal })).toBe(1);
  await page.goto('/notes');
  await page.getByText('Ideas / plans', { exact: true }).waitFor();
});
