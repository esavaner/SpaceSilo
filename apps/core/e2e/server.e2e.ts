import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { darkColors } from '../../shared/src/config/colors';
import { credentials, openServerTab, signInExisting } from '../test/fixtures/web';

it.concurrent('restores a saved dark theme during startup while fonts and the session load', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Dark' }).click();
  const loading = Promise.withResolvers<void>();
  await page.route('**/api/auth/refresh', (route) => loading.promise.then(() => route.continue()));
  await page.route('**/*.ttf', (route) => loading.promise.then(() => route.continue()));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const loader = page.getByRole('progressbar', { name: 'Loading...' });
  await loader.waitFor();
  const background = await loader.evaluate((element) => getComputedStyle(element).backgroundColor);
  const expected = await page.evaluate((color) => {
    const { style } = document.createElement('span');
    style.color = color;
    return style.color;
  }, darkColors.surface.gradient.start);
  expect(background).toBe(expected);
  loading.resolve();
  await page.getByRole('tab', { name: 'Dark', selected: true }).waitFor();
  await loader.waitFor({ state: 'hidden' });
  expect(await page.pageErrors()).toEqual([]);
});

async function addUser(page: Page, name: string) {
  const { email, password } = credentials(name);
  await page.getByRole('button', { name: 'Add user' }).click();
  const form = page.getByRole('dialog', { name: 'Add user' });
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('Temporary password', { exact: true }).fill(password);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  const actions = page.getByRole('button', { name: 'Actions for ' + email });
  await actions.waitFor();
  return actions;
}

it.concurrent('keeps the owner visible when loading users fails and recovers on retry', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  await page.route('**/api/users', (route) => route.fulfill({ status: 503, json: {} }));
  await openServerTab(page, 'Users');
  const owner = page.getByText('owner@example.test', { exact: true });
  const error = page.getByText("Couldn't load users.");
  await page.getByRole('progressbar', { name: 'Loading...' }).waitFor();
  expect(await owner.isVisible()).toBe(true);
  await error.waitFor();
  expect(await owner.isVisible()).toBe(true);
  expect(await page.getByText('No other users yet').count()).toBe(0);
  await page.unroute('**/api/users');
  const retry = page.waitForResponse('**/api/users');
  await page.getByRole('button', { name: 'Retry' }).click();
  expect((await retry).ok()).toBe(true);
  await error.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Add user' }).waitFor();
  expect(await owner.isVisible()).toBe(true);
});

it.concurrent('lets an owner restore and promote a user but keeps role changes owner-only', async (ctx) => {
  const owner = await signInExisting(ctx, 'owner');
  await openServerTab(owner, 'Users');
  await owner.getByText('No other users yet').waitFor();
  await owner.getByText('owner@example.test', { exact: true }).waitFor();
  expect(await owner.getByRole('button', { name: 'Actions for Owner' }).count()).toBe(0);
  const actions = await addUser(owner, 'sam');
  for (const [action, result] of [
    ['Disable', 'User disabled'],
    ['Enable', 'User enabled'],
    ['Make admin', 'User updated'],
  ]) {
    await actions.click();
    await owner.getByText(action, { exact: true }).click();
    await owner.getByText(result, { exact: true }).waitFor();
    expect(await owner.getByText('No other users yet').count()).toBe(0);
  }
  const admin = await signInExisting(ctx, 'sam');
  await openServerTab(admin, 'Users');
  const member = await addUser(admin, 'lee');
  expect(await admin.getByRole('button', { name: /^Actions for / }).count()).toBe(1);
  await member.click();
  const menu = admin.getByRole('menu');
  await menu.getByText('Disable', { exact: true }).waitFor();
  await menu.getByText('Delete user').waitFor();
  expect(await menu.getByText('Make admin').count()).toBe(0);
});

it.concurrent('loads server fields before editing and persists upload and preview settings', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  const settings = Promise.withResolvers<void>();
  await page.route('**/api/settings', (route) => settings.promise.then(() => route.continue()), { times: 1 });
  await openServerTab(page, 'Settings');
  await page.getByText('Gallery maintenance', { exact: true }).waitFor();
  const name = page.getByLabel('Server name', { exact: true });
  const fields = [
    [page.getByLabel('Upload limit (MB)'), '10240', '10'],
    [page.getByLabel('Thumbnail (px)'), '300', '250'],
    [page.getByLabel('Preview (px)'), '1920', '1600'],
  ] as const;
  const previews = page.getByRole('switch', { name: 'Generate previews' });
  const thumbSide = () =>
    previews.evaluate((control) => {
      const track = control.firstElementChild!;
      const thumb = track.firstElementChild!;
      const box = thumb.getBoundingClientRect();
      if (!box.height || getComputedStyle(thumb).backgroundColor === 'rgba(0, 0, 0, 0)') return 'hidden';
      const bounds = track.getBoundingClientRect();
      return box.x + box.width / 2 > bounds.x + bounds.width / 2 ? 'right' : 'left';
    });
  const apply = page.getByRole('button', { name: 'Apply changes' });
  expect(await name.count()).toBe(0);
  settings.resolve();
  await ctx.expect.poll(() => previews.isChecked()).toBe(true);
  await ctx.expect.poll(thumbSide).toBe('right');
  expect(await name.inputValue()).toBe('Test');
  for (const [field, initial] of fields) expect(await field.inputValue()).toBe(initial);

  let saves = 0;
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/settings') saves++;
  });
  await apply.click();
  await page.getByText('Make a change before saving.').waitFor();
  expect(saves).toBe(0);
  for (const [field, , changed] of fields) await field.fill(changed);
  await previews.uncheck();
  await ctx.expect.poll(thumbSide).toBe('left');
  await apply.click();
  await page.getByText('Server settings saved').waitFor();
  expect(saves).toBe(1);
  await page.reload();
  await page.getByRole('tab', { name: 'Settings' }).click();
  for (const [field, initial, changed] of fields) {
    await ctx.expect.poll(() => field.inputValue()).toBe(changed);
    await field.fill(initial);
  }
  expect(await previews.isChecked()).toBe(false);
  await previews.check();
  await apply.click();
  await page.getByText('Server settings saved').waitFor();
});

it.concurrent('requires fresh confirmation to enable or shorten Gallery Trash expiry', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  await openServerTab(page, 'Settings');
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Automatic deletion from Gallery Trash' });
  const enabled = dialog.getByRole('switch');
  const days = dialog.getByLabel('Days to keep in Trash');
  const confirm = dialog.getByRole('checkbox', { name: /I understand/ });
  const save = dialog.getByRole('button', { name: 'Save' });
  const confirmationError = dialog.getByText('Check the box to confirm before saving.');
  await edit.click();
  await save.click();
  await dialog.getByText('Make a change before saving.').waitFor();
  await enabled.check();
  await save.click();
  await confirmationError.waitFor();
  await confirm.check();
  await confirmationError.waitFor({ state: 'hidden' });
  await days.fill('0');
  await save.click();
  await dialog.getByText(/Enter a whole number from 1 to/).waitFor();
  await days.fill('7');
  expect(await confirm.isChecked()).toBe(false);
  await days.press('Enter');
  await confirmationError.waitFor();
  await confirm.check();
  await save.click();
  await page.getByText(/permanently deleted after 7 days in Trash/).waitFor();

  await edit.click();
  await days.fill('3');
  expect(await confirm.isChecked()).toBe(false);
  await save.click();
  await confirmationError.waitFor();
  await days.fill('60');
  await confirmationError.waitFor({ state: 'hidden' });
  await enabled.uncheck();
  await save.click();
  await page.getByText(/Off\. Photos and videos stay in Trash/).waitFor();
});
