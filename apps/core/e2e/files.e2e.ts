import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { add, signIn } from '../test/fixtures/web';

const textFile = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('new') });
const readText = (...path: string[]) => readFile(join(...path), 'utf8');

async function openTransfer(page: Page) {
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menu', { name: 'Actions' }).getByText('Move or copy').click();
  return page.getByRole('dialog', { name: 'Move or copy' });
}

it.concurrent('retries a failed copy on another shelf without overwriting an existing file', async (ctx) => {
  const { page, folder, createShelf } = await signIn(ctx, 'copy');
  const archive = await createShelf('Archive');
  const source = join(folder, 'Work', 'note.txt');
  await mkdir(join(folder, 'Work'));
  await writeFile(source, 'original');
  await writeFile(join(archive, 'note.txt'), 'existing');
  await page.goto('/files');
  await page.getByRole('button', { name: /^Work,/ }).click();
  await page.getByRole('button', { name: /^note\.txt,/ }).click({ modifiers: ['Control'] });
  const picker = await openTransfer(page);
  await picker.getByText('No folders').waitFor();
  await picker.getByRole('button', { name: 'Move here' }).click();
  await picker.getByText('Already in this folder').waitFor();
  await rename(source, source + '.away');
  await picker.getByRole('button', { name: 'Copy here' }).click();
  await picker.getByText(/This file is unavailable/).waitFor();
  await rename(source + '.away', source);
  await picker.getByRole('combobox', { name: /^Shelf,/ }).click();
  await page.getByRole('option', { name: 'Archive' }).click();
  await picker.getByText(/If names match/).waitFor();
  await picker.getByText('No folders').waitFor();
  await picker.getByRole('button', { name: 'Copy here' }).click();
  await page.getByText('1 item copied to Archive /', { exact: true }).waitFor();
  expect(await readText(source)).toBe('original');
  expect(await readText(archive, 'note.txt')).toBe('existing');
  expect(await readText(archive, 'note (1).txt')).toBe('original');
});

it.concurrent('resolves move conflicts individually and stops the batch on cancel', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'move');
  const archive = join(folder, 'Archive');
  const inbox = join(folder, 'Inbox');
  await mkdir(inbox);
  await mkdir(archive);
  const conflicts = { 'a.txt': 'Keep both', 'b.txt': 'Replace', 'c.txt': 'Skip', 'd.txt': 'Cancel' };
  for (const name of Object.keys(conflicts)) {
    await writeFile(join(inbox, name), 'new ' + name);
    await writeFile(join(archive, name), 'old ' + name);
  }
  await writeFile(join(inbox, 'e.txt'), 'last');
  await page.goto('/files');
  await page.getByRole('button', { name: /^Inbox,/ }).click();
  await page.getByRole('button', { name: /^e\.txt,/ }).waitFor();
  await page.getByRole('checkbox', { name: 'Select all loaded items' }).click();
  const picker = await openTransfer(page);
  await picker.getByText('5 items').waitFor();
  await picker.getByRole('button', { name: 'Home' }).click();
  await picker.getByRole('button', { name: 'Archive' }).click();
  await picker.getByText('No folders').waitFor();
  await picker.getByRole('button', { name: 'Move here' }).click();
  const prompt = page.getByRole('dialog', { name: 'Name already in use' });
  for (const [file, choice] of Object.entries(conflicts)) {
    await prompt.getByText(file, { exact: true }).waitFor();
    await prompt.getByRole('button', { name: choice, exact: true }).click();
  }
  await page.getByText('2 files moved to Personal /Archive · 1 skipped', { exact: true }).waitFor();
  expect((await readdir(inbox)).sort()).toEqual(['c.txt', 'd.txt', 'e.txt']);
  expect(await readdir(archive)).toHaveLength(5);
  expect(await readText(archive, 'a.txt')).toBe('old a.txt');
  expect(await readText(archive, 'a (1).txt')).toBe('new a.txt');
  expect(await readText(archive, 'b.txt')).toBe('new b.txt');
  expect(await readText(archive, 'c.txt')).toBe('old c.txt');
  expect(await readText(archive, 'd.txt')).toBe('old d.txt');
});

it.concurrent('uploads dropped files to the second pane and shows them in the queue', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'upload');
  await mkdir(join(folder, 'Inbox'));
  await page.goto('/files');
  await page.getByRole('button', { name: 'Split view' }).click();
  await page
    .getByRole('button', { name: /^Inbox,/ })
    .nth(1)
    .click();
  await page.getByText('No files', { exact: true }).drop({ files: [textFile('list.txt'), textFile('note.txt')] });
  await add(page, 'Upload queue');
  const queue = page.getByRole('dialog', { name: 'Upload queue' });
  await queue.getByRole('heading', { name: 'Upload complete' }).waitFor();
  await queue.getByText('list.txt', { exact: true }).waitFor();
  await queue.getByText('note.txt', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: /^Inbox,/ }).click();
  await page.getByText('list.txt', { exact: true }).waitFor();
  await page.getByText('note.txt', { exact: true }).waitFor();
});

it.concurrent('keeps both files when an upload collides with an existing name', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'collision');
  const inbox = join(folder, 'Inbox');
  await mkdir(inbox);
  await writeFile(join(inbox, 'list.txt'), 'original');
  await page.goto('/files');
  await page.getByRole('button', { name: /^Inbox,/ }).click();
  await add(page, 'Upload files');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose files' }).click(),
  ]);
  await chooser.setFiles(textFile('list.txt'));
  await page.getByRole('button', { name: 'Upload 1 file' }).click();
  await page.getByRole('button', { name: 'Keep both' }).click();
  await page.getByRole('button', { name: /^list \(1\)\.txt,/ }).waitFor();
  expect(await readText(inbox, 'list.txt')).toBe('original');
  expect(await readText(inbox, 'list (1).txt')).toBe('new');
});

it.concurrent('moves across panes into the open folder or directly into a subfolder', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'drag');
  const archive = join(folder, 'Archive');
  await mkdir(join(archive, 'Drafts'), { recursive: true });
  await writeFile(join(archive, 'existing.txt'), 'existing');
  await writeFile(join(folder, 'list.txt'), 'original');
  await writeFile(join(folder, 'todo.txt'), 'draft');
  await writeFile(join(folder, 'plan.txt'), 'plan');
  await page.goto('/files');
  const row = (name: RegExp) => page.getByRole('button', { name });
  await row(/^Split view$/).click();
  await row(/^Archive,/)
    .nth(1)
    .click();
  await row(/^existing\.txt,/).waitFor();
  await row(/^todo\.txt,/).click({ modifiers: ['Control'] });
  await row(/^list\.txt,/).dragTo(row(/^existing\.txt,/));
  await page.getByText('1 file moved to /Archive', { exact: true }).waitFor();
  await page.getByText('1 selected', { exact: true }).waitFor();
  await row(/^plan\.txt,/).click({ modifiers: ['Control'] });
  await page.getByText('2 selected', { exact: true }).waitFor();
  await row(/^todo\.txt,/).dragTo(row(/^Drafts,/));
  await row(/^todo\.txt,/).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'hidden' });
  await row(/^Drafts,/).click();
  await row(/^todo\.txt,/).waitFor();
  await row(/^plan\.txt,/).waitFor();
  expect(await readText(archive, 'list.txt')).toBe('original');
  expect(await readText(archive, 'Drafts', 'todo.txt')).toBe('draft');
  expect(await readdir(folder)).toEqual(['Archive']);
});
