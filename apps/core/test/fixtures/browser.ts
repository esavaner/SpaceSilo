import { join } from 'node:path';
import { chromium, type Browser, type BrowserContextOptions } from 'playwright';
import { beforeAll, type TestContext, vi } from 'vitest';
import { credentials } from './core';

let browser: Browser;

beforeAll(async () => {
  vi.stubEnv('WEB_DIST_PATH', join(import.meta.dirname, '../../../native/dist'));
  browser = await chromium.launch();
  return () => browser.close();
});

export async function newPage({ onTestFinished }: TestContext, baseURL: string, options?: BrowserContextOptions) {
  const page = await browser.newPage({ ...options, baseURL });
  onTestFinished(() => page.close());
  page.setDefaultTimeout(10_000);
  return page;
}

export async function signInAt(
  ctx: TestContext,
  baseURL: string,
  account: string | ReturnType<typeof credentials>,
  options?: BrowserContextOptions
) {
  const { email, password } = typeof account === 'string' ? credentials(account) : account;
  const page = await newPage(ctx, baseURL, options);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/gallery');
  return page;
}
