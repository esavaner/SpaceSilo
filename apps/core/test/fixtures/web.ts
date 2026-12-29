import type { AuthResponse } from '@repo/shared/common';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { beforeAll, type TestContext } from 'vitest';
import { type CoreFixture, credentials, expectJson, httpRequest, setupOwner, startCore } from './core';
import { newPage as openPage, signInAt } from './browser';
export { credentials };

let server: CoreFixture;
let owner: AuthResponse;

beforeAll(async () => {
  server = await startCore();
  owner = await setupOwner(server.apiUrl);
});

export const newPage = (ctx: TestContext) => openPage(ctx, server.baseUrl);
export const signInExisting = (ctx: TestContext, name: string) => signInAt(ctx, server.baseUrl, name);

export async function createAccount(name: string) {
  const body = { ...credentials(name), name, shelfId: name };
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
  return {
    storage: join(server.tempDir, 'storage', name),
    folder: join(files, name),
    createShelf,
    prisma: server.prisma,
    userId,
    serverOwnerId: owner.user.id,
  };
}

export async function signIn(ctx: TestContext, name: string) {
  const account = await createAccount(name);
  return { ...account, page: await signInExisting(ctx, name) };
}

export async function openServerTab(page: Page, name: string) {
  await page.getByRole('button', { name: /^Test, default server/ }).click();
  await page.getByRole('tab', { name, exact: true }).click();
}

export async function selectionAction(page: Page, action: string) {
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menu', { name: 'Actions' }).getByText(action, { exact: true }).click();
}

export async function add(page: Page, action: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  await page.getByRole('menu', { name: 'Add' }).getByText(action, { exact: true }).click();
}
