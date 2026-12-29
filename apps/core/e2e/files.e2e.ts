import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { add, selectionAction, signIn } from '../test/fixtures/web';

const textFile = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('new') });
const readText = (...path: string[]) => readFile(join(...path), 'utf8');

async function openTransfer(page: Page) {
  await selectionAction(page, 'Move or copy');
  return page.getByRole('dialog', { name: 'Move or copy' });
}

async function openSplitFolder(page: Page, name: RegExp, pane: 0 | 1) {
  await page.getByRole('button', { name: 'Split view' }).click();
  await page.getByRole('button', { name }).nth(pane).click();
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
  await openSplitFolder(page, /^Inbox,/, 1);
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

it.concurrent('sweeps past an already selected folder only in the starting pane', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'sweep');
  for (const name of ['A', 'B', 'C', 'D', 'E']) await mkdir(join(folder, name));
  await page.goto('/files');
  await page.getByRole('button', { name: 'Split view' }).click();
  const row = (name: string) => page.getByRole('button', { name: new RegExp('^' + name + ',') });
  const selected = (count: number) => page.getByText(count + ' selected', { exact: true }).waitFor();
  await row('C')
    .first()
    .click({ modifiers: ['Meta'] });
  await selected(1);
  await row('B').first().hover();
  await page.mouse.down();
  await selected(2);
  await row('E').nth(1).hover();
  await selected(4);
  await row('B').first().hover();
  await page.mouse.up();
  await row('A').first().hover();
  expect(await page.getByRole('button', { name: 'Clear selection' }).count()).toBe(1);
  for (const name of ['B', 'C', 'D', 'E']) await row(name).first().click();
  await page.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'hidden' });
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
  await openSplitFolder(page, /^Archive,/, 1);
  await row(/^existing\.txt,/).waitFor();
  // Keep Control down so a slow drop target can't turn the drag into a long-press selection.
  await page.keyboard.down('Control');
  await row(/^todo\.txt,/).click();
  const sourceFile = page.getByRole('checkbox', { name: /^Select list\.txt,/ });
  await sourceFile.waitFor();
  await row(/^list\.txt,/).dragTo(row(/^existing\.txt,/));
  await page.keyboard.up('Control');
  await sourceFile.waitFor({ state: 'hidden' });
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

it.concurrent('moves to a breadcrumb and asks for a shelf at Home until the other pane is filtered', async (ctx) => {
  const { page, folder, createShelf } = await signIn(ctx, 'filtered');
  await createShelf('Archive');
  const drafts = join(folder, 'Work', 'Drafts');
  await mkdir(drafts, { recursive: true });
  await writeFile(join(drafts, 'todo.txt'), 'draft');
  await page.goto('/files');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await openSplitFolder(page, /^Work,/, 0);
  await button(/^Drafts,/).click();
  const file = button(/^todo\.txt,/);
  const home = page.getByText('Home', { exact: true }).last();
  const drop = async (target: Locator) => {
    await page.keyboard.down('Control');
    await file.dragTo(target);
    await page.keyboard.up('Control');
  };
  await drop(button('Work'));
  await page.getByText('No files', { exact: true }).waitFor();
  await button('Work').click();
  await drop(home);
  await page.getByRole('dialog', { name: 'Move or copy' }).getByRole('button', { name: 'Cancel' }).click();
  await button('Sort and filter').click();
  await page.getByRole('switch', { name: 'Archive' }).uncheck();
  await page.keyboard.press('Escape');
  await drop(home);
  await page.getByText('1 file moved to /', { exact: true }).waitFor();
  expect(await readText(folder, 'todo.txt')).toBe('draft');
  expect(await readdir(join(folder, 'Work'))).toEqual(['Drafts']);
});

it.concurrent('keeps a canceled drop selected and moves files from two shelves on retry', async (ctx) => {
  const { page, folder, createShelf } = await signIn(ctx, 'drop');
  const inbox = await createShelf('Inbox');
  const drafts = join(await createShelf('Archive'), 'Drafts');
  await mkdir(drafts);
  await writeFile(join(folder, 'one.txt'), 'personal');
  await writeFile(join(inbox, 'two.txt'), 'inbox');
  await page.goto('/files');
  const one = page.getByRole('button', { name: /^one\.txt,/ });
  const drop = () => one.dragTo(page.getByRole('button', { name: /^Drafts,/ }));
  const picker = page.getByRole('dialog', { name: 'Move or copy' });
  await page.keyboard.down('Control');
  await one.click();
  await page.getByRole('button', { name: /^two\.txt,/ }).click();
  await page.getByText('2 selected', { exact: true }).waitFor();
  await drop();
  await picker.getByRole('combobox', { name: /^Shelf, Archive/ }).waitFor();
  await picker.getByText(/Everyone with access.*If names match/s).waitFor();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await page.getByText('2 selected', { exact: true }).waitFor();
  expect(await readdir(drafts)).toEqual([]);
  await drop();
  await page.keyboard.up('Control');
  await picker.getByText('No folders').waitFor();
  await picker.getByRole('button', { name: 'Move here' }).click();
  await picker.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'hidden' });
  await one.waitFor({ state: 'hidden' });
  expect(await readdir(inbox)).toEqual([]);
  expect(await readdir(folder)).toEqual([]);
  expect(await readText(drafts, 'one.txt')).toBe('personal');
  expect(await readText(drafts, 'two.txt')).toBe('inbox');
});

it.concurrent('keeps viewer controls hidden through arrow navigation until Escape', async (ctx) => {
  const { page, folder } = await signIn(ctx, 'viewer');
  for (const [file, background] of Object.entries({ 'one.jpg': 'red', 'two.jpg': 'blue' })) {
    await sharp({ create: { width: 12, height: 8, channels: 3, background } }).toFile(join(folder, file));
  }
  await page.goto('/files');
  await page.getByRole('button', { name: /^one\.jpg,/ }).click();
  const next = page.getByRole('button', { name: 'Next file' });
  await next.waitFor();
  await page.getByRole('img', { name: 'one.jpg' }).click({ force: true });
  await next.waitFor({ state: 'hidden' });
  for (const [key, file] of Object.entries({ ArrowRight: 'two.jpg', ArrowLeft: 'one.jpg' })) {
    await page.keyboard.press(key);
    await page.waitForURL((url) => url.searchParams.get('fileUri') === file);
    expect(await next.isVisible()).toBe(false);
  }
  await page.keyboard.press('Escape');
  await next.click();
  await page.getByText('two.jpg', { exact: true }).filter({ visible: true }).waitFor();
  await page.getByRole('img', { name: 'two.jpg' }).waitFor();
  expect(await page.getByAltText('two.jpg').count()).toBe(0);
});
