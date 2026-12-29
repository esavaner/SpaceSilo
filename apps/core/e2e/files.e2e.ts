import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { beforeAll, expect, it, type TestContext, vi } from 'vitest';
import { type CoreFixture, expectStatus, httpRequest, setupOwner, startCore } from '../test/fixtures/core';

let server: CoreFixture;
let owner: string;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv('WEB_DIST_PATH', join(import.meta.dirname, '../../native/dist'));
  server = await startCore();
  owner = (await setupOwner(server.apiUrl)).accessToken;
  browser = await chromium.launch();
  return () => browser.close();
});

async function signIn({ onTestFinished }: TestContext, name: string) {
  const email = name + '@example.test';
  const password = 'Test-password1';
  const body = { email, password, name, shelfId: name };
  await expectStatus(201, httpRequest(server.apiUrl + '/users', { token: owner, method: 'POST', body }));
  const page = await browser.newPage({ baseURL: server.baseUrl });
  onTestFinished(() => page.close());
  page.setDefaultTimeout(10_000);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/gallery');
  return { page, folder: join(server.tempDir, 'files', name) };
}

async function add(page: Page, action: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  await page.getByRole('menu', { name: 'Add' }).getByText(action, { exact: true }).click();
}

const textFile = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('new') });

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
  expect(await readFile(join(inbox, 'list.txt'), 'utf8')).toBe('original');
  expect(await readFile(join(inbox, 'list (1).txt'), 'utf8')).toBe('new');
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
  expect(await readFile(join(archive, 'list.txt'), 'utf8')).toBe('original');
  expect(await readFile(join(archive, 'Drafts', 'todo.txt'), 'utf8')).toBe('draft');
  expect(await readdir(folder)).toEqual(['Archive']);
});
