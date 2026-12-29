import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { beforeAll, type TestContext, vi } from 'vitest';

let browser: Browser;

beforeAll(async () => {
  vi.stubEnv('WEB_DIST_PATH', join(import.meta.dirname, '../../../native/dist'));
  browser = await chromium.launch();
  return () => browser.close();
});

export const credentials = (name: string) => ({ email: name + '@example.test', password: 'Test-password1' });

export async function newPage({ onTestFinished }: TestContext, baseURL: string) {
  const page = await browser.newPage({ baseURL });
  onTestFinished(() => page.close());
  page.setDefaultTimeout(10_000);
  return page;
}

export async function signInAt(ctx: TestContext, baseURL: string, name: string) {
  const { email, password } = credentials(name);
  const page = await newPage(ctx, baseURL);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/gallery');
  return page;
}
