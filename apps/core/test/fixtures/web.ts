import type { AuthResponse } from '@repo/shared/common';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { beforeAll, type TestContext, vi } from 'vitest';
import { type CoreFixture, expectJson, httpRequest, setupOwner, startCore } from './core';

let server: CoreFixture;
let owner: AuthResponse;
let browser: Browser;

beforeAll(async () => {
  vi.stubEnv('WEB_DIST_PATH', join(import.meta.dirname, '../../../native/dist'));
  server = await startCore();
  owner = await setupOwner(server.apiUrl);
  browser = await chromium.launch();
  return () => browser.close();
});

export async function signIn({ onTestFinished }: TestContext, name: string) {
  const email = name + '@example.test';
  const password = 'Test-password1';
  const body = { email, password, name, shelfId: name };
  const { id: userId } = await expectJson(
    201,
    httpRequest(server.apiUrl + '/users', { token: owner.accessToken, method: 'POST', body })
  );
  const files = join(server.tempDir, 'files');
  async function createShelf(name: string) {
    const { id } = await server.prisma.shelf.create({ data: { name, ownerId: userId } });
    await mkdir(join(files, id));
    return join(files, id);
  }
  const page = await browser.newPage({ baseURL: server.baseUrl });
  onTestFinished(() => page.close());
  page.setDefaultTimeout(10_000);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/gallery');
  return { page, folder: join(files, name), createShelf, prisma: server.prisma, userId, serverOwnerId: owner.user.id };
}

export async function selectionAction(page: Page, action: string) {
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menu', { name: 'Actions' }).getByText(action, { exact: true }).click();
}

export async function add(page: Page, action: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  await page.getByRole('menu', { name: 'Add' }).getByText(action, { exact: true }).click();
}
