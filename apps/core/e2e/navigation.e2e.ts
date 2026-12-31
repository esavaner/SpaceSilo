import { expect, it } from 'vitest';
import { createAccount, credentials, newPage, openServerTab, signIn, signInExisting } from '../test/fixtures/web';

it.concurrent('detects a TV browser and navigates sign-in and Settings with the remote', async (ctx) => {
  const page = await newPage(ctx);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)' });
    // Chromium 94 lacks these operations used by Expo Router when revisiting a tab.
    for (const method of ['findLast', 'findLastIndex', 'toSpliced']) Reflect.deleteProperty(Array.prototype, method);
  });
  await page.goto('/login');
  expect(await page.getByRole('navigation').count()).toBe(0);
  await createAccount('tv-settings');
  const { email, password } = credentials('tv-settings');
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
  await press('ArrowDown');
  await button('Connections').and(focus).waitFor();
  await press('ArrowDown');
  await press('Enter');
  await page.waitForURL('**/settings');
  await button('Settings').and(focus).waitFor();
  const section = (name: string) => page.getByRole('tab', { name, selected: true }).and(focus).waitFor();
  await page.getByRole('tab', { name: 'Appearance' }).waitFor();
  await press('ArrowRight');
  await section('Appearance');
  await press('ArrowRight');
  await page.getByRole('combobox', { name: /Theme/ }).and(focus).waitFor();
  await press('ArrowLeft');
  await press('ArrowDown');
  await section('Language');
  await press('ArrowRight');
  const language = page.getByRole('combobox', { name: /App language/ });
  await language.and(focus).waitFor();
  await press('Enter');
  await page.getByRole('option').and(focus).waitFor();
  await press('Escape');
  await language.and(focus).waitFor();
  await press('ArrowLeft');
  await press('ArrowDown');
  await section('Viewer');
  await press('ArrowRight');
  await page
    .getByRole('switch', { name: /Show original photos/ })
    .and(focus)
    .waitFor();
  await press('ArrowDown');
  await page
    .getByRole('combobox', { name: /Slideshow duration/ })
    .and(focus)
    .waitFor();
  await press('ArrowLeft');
  await section('Viewer');
  await press('ArrowDown');
  await section('About');
  await page.getByText(/^Version /).waitFor();
  await press('ArrowLeft');
  await button('Settings').and(focus).waitFor();
  await press('Escape');
  await button('Gallery').and(focus).waitFor();
});

it.concurrent('registers supported Samsung playback keys and confirms exit only at the app root', async (ctx) => {
  const { page } = await signIn(ctx, 'tv-tizen');
  await page.addInitScript(() => {
    const keys: string[] = [];
    Object.assign(window, {
      tizen: {
        tvinputdevice: {
          registerKey(name: string) {
            if (name === 'MediaRewind') throw new Error('Unsupported key');
            keys.push(name);
            document.body.dataset.keys = keys.join(',');
          },
          unregisterKey(name: string) {
            keys.splice(keys.indexOf(name), 1);
          },
        },
        application: { getCurrentApplication: () => ({ exit: () => (document.body.dataset.exited = 'yes') }) },
      },
    });
  });
  await page.goto('/settings?tv=tizen');
  const remote = (keyCode: number, repeat = false) =>
    page.evaluate(
      ({ keyCode, repeat }) =>
        !document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Unidentified',
            keyCode,
            bubbles: true,
            cancelable: true,
            repeat,
          })
        ),
      { keyCode, repeat }
    );
  const focus = page.locator(':focus');
  const focused = (name: string) => page.getByRole('button', { name, exact: true }).and(focus).waitFor();
  await focused('Settings');
  const body = page.locator('body');
  expect((await body.getAttribute('data-keys'))?.split(',').sort()).toEqual([
    'MediaFastForward',
    'MediaPause',
    'MediaPlay',
    'MediaPlayPause',
    'MediaStop',
    'MediaTrackNext',
    'MediaTrackPrevious',
  ]);
  expect(await remote(10009)).toBe(true);
  await focused('Gallery');
  await remote(10009, true);
  const title = page.getByText('Exit Stowfinch?');
  expect(await title.count()).toBe(0);
  const search = page.getByPlaceholder('Search albums');
  await search.fill('missing');
  await remote(10009);
  expect(await search.inputValue()).toBe('');
  expect(await title.count()).toBe(0);
  await remote(10009);
  await title.waitFor();
  await remote(10009);
  await title.waitFor({ state: 'detached' });
  expect(await body.getAttribute('data-exited')).toBeNull();
  await remote(10009);
  await focused('Close');
  await remote(40);
  await focused('Exit');
  await remote(13);
  expect(await body.getAttribute('data-exited')).toBe('yes');
});

it.concurrent('hands webOS focus between the Magic Remote cursor and D-pad without opening an album', async (ctx) => {
  const { page, prisma, userId } = await signIn(ctx, 'tv-webos');
  await prisma.album.createMany({
    data: ['First', 'Second', 'Third'].map((name) => ({ shelfId: 'tv-webos', ownerId: userId, name })),
  });
  await page.goto('/gallery?tv=webos');
  const tiles = page.getByRole('button', { name: /^(First|Second|Third)/ });
  const focus = page.locator(':focus');
  const cursor = (visibility: boolean) =>
    page.evaluate((visibility) => {
      document.dispatchEvent(new CustomEvent('cursorStateChange', { detail: { visibility } }));
    }, visibility);
  const back = () =>
    page.evaluate(
      () =>
        !document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 461, bubbles: true, cancelable: true })
        )
    );
  await tiles.first().and(focus).waitFor();
  await cursor(true);
  await tiles.nth(1).hover();
  await cursor(false);
  await tiles.nth(1).and(focus).waitFor();
  await page.keyboard.press('ArrowRight');
  await tiles.nth(2).and(focus).waitFor();
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    (document.activeElement as HTMLElement).blur();
    document.dispatchEvent(new Event('webOSRelaunch'));
  });
  await tiles.nth(2).and(focus).waitFor();
  await cursor(true);
  await tiles.nth(1).click();
  await tiles.first().waitFor({ state: 'hidden' });
  await cursor(false);
  expect(await back()).toBe(true);
  await tiles.nth(1).and(focus).waitFor();
  expect(await back()).toBe(false);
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
  await createAccount('tv-vidaa');
  const { email, password } = credentials('tv-vidaa');
  const input = page.getByLabel('Email', { exact: true });
  await input.fill(email + 'x');
  await page.keyboard.press('Backspace');
  expect(await input.inputValue()).toBe(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.keyboard.press('Enter');
  await focused('Gallery');
  await page.reload();
  await focused('Gallery');
  expect(await remote(40)).toBe(true);
  await focused('Connections');
  await remote(40);
  await remote(13);
  await page.waitForURL('**/settings');
  await focused('Settings');
  const connections = page.getByRole('button', { name: 'Connections', exact: true });
  const background = () => connections.evaluate((el) => getComputedStyle(el).backgroundColor);
  const normal = await background();
  await page.getByRole('tab', { name: 'Appearance' }).waitFor();
  await connections.hover();
  expect(await background()).toBe(normal);
  await remote(39);
  await remote(40);
  await remote(40);
  await page.getByRole('tab', { name: 'Viewer', selected: true }).waitFor();
  const settings = page
    .locator('[data-tv-scroll]')
    .filter({ has: page.getByRole('combobox', { name: /Slideshow duration/ }) });
  expect(await settings.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await remote(37);
  await focused('Settings');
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

it.concurrent('returns from the TV rail to the same tile deep in Gallery', async (ctx) => {
  const { page, prisma, userId } = await signIn(ctx, 'tv-rail');
  await page.setViewportSize({ width: 1280, height: 720 });
  await prisma.album.createMany({
    data: Array.from({ length: 36 }, (_, i) => ({ shelfId: 'tv-rail', ownerId: userId, name: `row-${i}` })),
  });
  await page.goto('/gallery?tv=1');
  const tiles = page.getByRole('button', { name: /^row-/ });
  const focus = page.locator(':focus');
  await tiles.first().and(focus).waitFor();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  const selected = await tiles.and(focus).getAttribute('aria-label');
  const scroll = page.locator('[data-tv-scroll]').filter({ has: tiles.first() });
  const offset = await scroll.evaluate((el) => el.scrollTop);
  expect(offset).toBeGreaterThan(0);
  await page.keyboard.press('ArrowLeft');
  const gallery = page.getByRole('button', { name: 'Gallery', exact: true });
  await gallery.and(focus).waitFor();
  expect(await gallery.innerText()).toContain('Gallery');
  await page.keyboard.press('ArrowRight');
  expect(await tiles.and(focus).getAttribute('aria-label')).toBe(selected);
  expect(Math.abs((await scroll.evaluate((el) => el.scrollTop)) - offset)).toBeLessThanOrEqual(1);
  expect(await gallery.innerText()).toBe('');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Add a connection' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await tiles.first().waitFor();
  await page.keyboard.press('ArrowRight');
  expect(await tiles.and(focus).getAttribute('aria-label')).toBe(selected);
});

it.concurrent('manages TV connections without entering a server details page', async (ctx) => {
  const { page } = await signIn(ctx, 'tv-connections');
  await page.goto('/connections/saved?tv=1');
  await page.waitForURL('**/connections');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const focus = page.locator(':focus');
  const press = (key: string) => page.keyboard.press(key);
  await button('Connections').and(focus).waitFor();
  await button('Add a connection').waitFor();
  await page.getByText('Online servers', { exact: true }).waitFor();
  expect(await page.getByRole('link').count()).toBe(0);
  await press('ArrowRight');
  await button('Add a connection').and(focus).waitFor();
  await press('Enter');
  const address = page.getByLabel('Server address', { exact: true });
  await address.and(focus).waitFor();
  expect(await address.inputValue()).toBe('');
  await press('Escape');
  await button('Add a connection').and(focus).waitFor();
  await press('ArrowDown');
  await button('Sign out').and(focus).waitFor();
  await press('ArrowRight');
  await page
    .getByRole('button', { name: /^Remove / })
    .and(focus)
    .waitFor();
  await press('ArrowLeft');
  await press('Enter');
  await button('Sign in again').and(focus).waitFor();
  await page.getByText('Other servers', { exact: true }).waitFor();
  expect(await page.getByText('Online servers', { exact: true }).count()).toBe(0);
  await press('Enter');
  await address.waitFor();
  expect(await address.inputValue()).toContain(new URL(page.url()).host);
  const { email, password } = credentials('tv-connections');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await press('Enter');
  await page.waitForURL('**/gallery');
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
