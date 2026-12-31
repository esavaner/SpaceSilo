import { expect, it } from 'vitest';
import { credentials, newPage, openServerTab, signInExisting } from '../test/fixtures/web';

it.concurrent('detects a TV browser and navigates sign-in and Settings with the remote', async (ctx) => {
  const page = await newPage(ctx);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)' });
    // Chromium 94 lacks these operations used by Expo Router when revisiting a tab.
    for (const method of ['findLast', 'findLastIndex', 'toSpliced']) Reflect.deleteProperty(Array.prototype, method);
  });
  await page.goto('/login');
  const { email, password } = credentials('owner');
  const focus = page.locator(':focus');
  const press = (key: string) => page.keyboard.press(key);
  await page.getByLabel('Email', { exact: true }).and(focus).waitFor();
  await page.keyboard.type(email);
  await press('ArrowDown');
  await page.getByLabel('Password', { exact: true }).and(focus).waitFor();
  await page.keyboard.type(password);
  await press('Enter');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Gallery').and(focus).waitFor();
  expect(await button('Add').count()).toBe(0);
  await press('ArrowRight');
  await button('Connections').and(focus).waitFor();
  await press('ArrowRight');
  await press('Enter');
  await page.waitForURL('**/settings');
  await button('Settings').and(focus).waitFor();
  await press('ArrowDown');
  await page.getByRole('tab', { selected: true }).and(focus).waitFor();
  await press('ArrowDown');
  const language = page.getByRole('combobox', { name: /App language/ });
  await language.and(focus).waitFor();
  await press('Enter');
  await page.getByRole('option').and(focus).waitFor();
  await press('Escape');
  await language.and(focus).waitFor();
  await press('ArrowRight');
  await page
    .getByRole('combobox', { name: /Slideshow duration/ })
    .and(focus)
    .waitFor();
  await press('ArrowUp');
  await page
    .getByRole('switch', { name: /Show original photos/ })
    .and(focus)
    .waitFor();
  await press('ArrowLeft');
  await page.getByRole('tab', { selected: true }).and(focus).waitFor();
  await press('ArrowUp');
  await button('Settings').and(focus).waitFor();
  await press('Escape');
  await button('Gallery').and(focus).waitFor();
});

it.concurrent('keeps the VIDAA remote usable after sign-in, reload and resume', async (ctx) => {
  const page = await newPage(ctx);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux) VIDAA/8.0(Hisense;SmartTV)' });
    window.close = () => document.body.setAttribute('data-exited', 'true');
  });
  const remote = (keyCode: number) =>
    page.evaluate((code) => {
      const target = document.activeElement!;
      const init = { key: 'Unidentified', keyCode: code, bubbles: true, cancelable: true };
      const handled = !target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      return handled;
    }, keyCode);
  const focused = (name: string) =>
    page.getByRole('button', { name, exact: true }).and(page.locator(':focus')).waitFor();
  await page.goto('/login');
  const { email, password } = credentials('owner');
  const input = page.getByLabel('Email', { exact: true });
  await input.fill(email + 'x');
  await page.keyboard.press('Backspace');
  expect(await input.inputValue()).toBe(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.keyboard.press('Enter');
  await focused('Gallery');
  await page.reload();
  await focused('Gallery');
  expect(await remote(39)).toBe(true);
  await focused('Connections');
  await remote(39);
  await remote(13);
  await page.waitForURL('**/settings');
  await focused('Settings');
  const connections = page.getByRole('button', { name: 'Connections', exact: true });
  const background = () => connections.evaluate((el) => getComputedStyle(el).backgroundColor);
  const normal = await background();
  await connections.hover();
  expect(await background()).toBe(normal);
  const settings = page
    .locator('[data-tv-scroll]')
    .filter({ has: page.getByRole('combobox', { name: /Slideshow duration/ }) });
  expect(await settings.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    (document.activeElement as HTMLElement).blur();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await focused('Settings');
  await remote(8);
  await focused('Gallery');
  expect(await remote(8)).toBe(false);
  expect(await page.locator('body').getAttribute('data-exited')).toBeNull();
  await page.goto('/gallery?tv=vidaa-app');
  await focused('Gallery');
  expect(await remote(8)).toBe(true);
  expect(await page.locator('body').getAttribute('data-exited')).toBe('true');
});

it.concurrent('moves focus to Notes and back to its drawer entry without opening Files', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  const notes = page.getByRole('button', { name: 'Notes', exact: true });
  await notes.click();
  await page.getByPlaceholder('Search notes').waitFor();
  await page.getByRole('button', { name: 'Files', exact: true }).press('ArrowRight');
  await page.getByRole('button', { name: 'Toggle navigation', expanded: true }).and(page.locator(':focus')).waitFor();
  await page.keyboard.press('ArrowLeft');
  await notes.and(page.locator(':focus')).waitFor();
});

it.concurrent('returns focus to More when the right arrow dismisses the narrow drawer', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  await page.setViewportSize({ width: 390, height: 840 });
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.focus();
  // Focusing the off-screen panel must not scroll it into its final position before it slides in.
  const [offset] = await Promise.all([
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          document.addEventListener(
            'focusin',
            () => {
              let offset = 0;
              for (let node = document.activeElement; node; node = node.parentElement)
                offset += Math.abs(node.scrollLeft);
              resolve(offset);
            },
            { once: true }
          );
        })
    ),
    more.press('Enter'),
  ]);
  expect(offset).toBe(0);
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await drawer.getByRole('button', { name: 'Backups' }).press('ArrowRight');
  await drawer.waitFor({ state: 'hidden' });
  await more.and(page.locator(':focus')).waitFor();
});

it.concurrent('wraps between server tabs with arrows and exits the list with Tab', async (ctx) => {
  const page = await signInExisting(ctx, 'owner');
  await openServerTab(page, 'Overview');
  for (const [key, name] of [
    ['ArrowLeft', 'Settings'],
    ['ArrowRight', 'Overview'],
    ['End', 'Settings'],
    ['Home', 'Overview'],
    ['ArrowDown', 'Overview'],
    ['ArrowUp', 'Overview'],
  ]) {
    await page.keyboard.press(key);
    await page.getByRole('tab', { name, selected: true }).and(page.locator(':focus')).waitFor();
  }
  await page.keyboard.press('Tab');
  expect(await page.getByRole('tab').and(page.locator(':focus')).count()).toBe(0);
});
