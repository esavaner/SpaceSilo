import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import sharp from 'sharp';
import { expect, it, type TestContext } from 'vitest';
import { sha256 } from '../test/fixtures/core';
import { add, selectionAction, signIn } from '../test/fixtures/web';

async function jpeg(name: string, background: string) {
  const buffer = await sharp({ create: { width: 12, height: 8, channels: 3, background } })
    .jpeg()
    .toBuffer();
  return { name, mimeType: 'image/jpeg', buffer };
}

const companion = (name: string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(name) });

type UploadFile = ReturnType<typeof companion>;

async function upload(page: Page, ...files: (UploadFile | Promise<UploadFile>)[]) {
  await add(page, 'Upload photos');
  await page.getByRole('button', { name: 'Choose files' }).drop({ files: await Promise.all(files) });
  await page.getByRole('button', { name: `Upload ${files.length} photo${files.length === 1 ? '' : 's'}` }).click();
}

it.concurrent('keeps the JPEG as the main photo and downloads its selected RAW after reload', async (ctx) => {
  const { page } = await signIn(ctx, 'companions');
  await upload(page, companion('A.JPG.xmp'), companion('A.RAF'), companion('B.dng'), jpeg('A.JPG', 'red'));
  await page.getByText('4 uploaded', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: /^B\.dng/ }).waitFor();
  await page.getByRole('button', { name: /^A\.JPG/ }).click();
  const details = page.getByRole('button', { name: 'Show details' });
  await details.click();
  await page.getByRole('tab', { name: 'Main · A.JPG', selected: true }).waitFor();
  await page.getByRole('tab', { name: 'Related file · A.JPG.xmp' }).waitFor();
  await page.getByRole('tab', { name: 'Related file · A.RAF' }).click();
  await page.getByText('A.RAF', { exact: true }).waitFor();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByText('Download', { exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('A.RAF');
  const raw = await readFile(await file.path(), 'utf8');
  expect(raw).toBe('A.RAF');
  await page.getByText(sha256(raw)).waitFor();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await details.click();
  await page.getByRole('tab', { name: 'Related file · A.RAF', selected: true }).waitFor();
});

it.concurrent('keeps focus in photo details opened immediately and saves the capture date on Enter', async (ctx) => {
  const { page } = await signIn(ctx, 'correction');
  await upload(page, jpeg('spring.jpg', 'red'));
  const openDate = async () => {
    await page.getByRole('button', { name: /^spring\.jpg/ }).click();
    await page.getByRole('button', { name: 'Show details' }).click();
    await page.getByRole('button', { name: 'Edit capture date' }).click();
  };
  await openDate();
  const update = Promise.withResolvers<void>();
  await page.route('**/api/gallery/photo/capture-date', (route) => update.promise.then(() => route.continue()));
  const date = page.getByLabel('Capture date and time');
  await date.click();
  expect(await date.evaluate((input) => input === document.activeElement)).toBe(true);
  await date.fill('2025-01-02 03:04:05');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Save', disabled: true }).waitFor();
  expect(await date.isEditable()).toBe(false);
  update.resolve();
  await page.getByText('Capture date updated').waitFor();
  await page.reload();
  await openDate();
  expect(await date.inputValue()).toBe('2025-01-02 03:04:05');
});

it.concurrent('shifts each selected photo thirty minutes earlier', async (ctx) => {
  const { page, prisma } = await signIn(ctx, 'dates');
  await upload(page, jpeg('first.jpg', 'red'), jpeg('second.jpg', 'blue'));
  await page.getByText('2 uploaded', { exact: true }).waitFor();
  await page.reload();
  const photos = () =>
    prisma.media.findMany({ where: { shelfId: 'dates' }, orderBy: { id: 'asc' }, select: { capturedAt: true } });
  const before = await photos();
  expect(before).toHaveLength(2);
  await page.getByRole('button', { name: /^first\.jpg/ }).press('Space');
  await page.getByRole('button', { name: /^second\.jpg/ }).press('Space');
  await selectionAction(page, 'Shift capture dates');
  await page.getByRole('tab', { name: 'Later', selected: true }).waitFor();
  await page.getByRole('tab', { name: 'Earlier' }).click();
  await page.getByLabel('Minutes').fill('30');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Updated capture dates for 2 items').waitFor();
  expect(await photos()).toEqual(
    before.map(({ capturedAt }) => ({ capturedAt: new Date(capturedAt.getTime() - 30 * 60_000) }))
  );
});

it.concurrent('skips a RAW pair and keeps the next pair together under the available name', async (ctx) => {
  const { page } = await signIn(ctx, 'pairs');
  await upload(page, jpeg('A.JPG', 'red'), jpeg('B.JPG', 'green'), jpeg('B (1).JPG', 'blue'));
  await page.getByRole('button', { name: /^B \(1\)\.JPG/ }).waitFor();
  await upload(page, companion('a.RAF'), companion('B.RAF'), jpeg('A.JPG', 'orange'), jpeg('B.JPG', 'pink'));
  const prompt = page.getByRole('dialog', { name: 'Photo name already in use' });
  await prompt.getByText('A.JPG', { exact: true }).waitFor();
  await prompt.getByText('A (1).JPG', { exact: true }).waitFor();
  await prompt.getByText(/a\.RAF/).waitFor();
  expect(await prompt.getByRole('button', { name: 'Replace' }).isDisabled()).toBe(true);
  const all = prompt.getByRole('switch', { name: 'Apply to all conflicts in this upload' });
  await all.check();
  await all.uncheck();
  await prompt.getByRole('button', { name: 'Skip' }).click();
  await prompt.getByText(/B\.RAF/).waitFor();
  await prompt.getByRole('button', { name: 'Keep both' }).click();
  await page.getByText('2 uploaded · 2 skipped', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^B \(2\)\.JPG/ }).click();
  await page.getByRole('button', { name: 'Show details' }).click();
  await page.getByRole('tab', { name: 'Related file · B (2).RAF' }).waitFor();
});

it.concurrent('applies Keep both to this batch only, including conflicts after a new photo', async (ctx) => {
  const { page } = await signIn(ctx, 'batches');
  await upload(page, jpeg('A.JPG', 'red'), jpeg('B.JPG', 'blue'));
  await page.getByRole('button', { name: /^B\.JPG/ }).waitFor();
  await upload(page, jpeg('A.JPG', 'green'), jpeg('new.JPG', 'orange'), jpeg('B.JPG', 'pink'));
  const all = page.getByRole('switch', { name: 'Apply to all conflicts in this upload' });
  expect(await all.isChecked()).toBe(false);
  await all.click();
  await page.getByRole('button', { name: 'Keep both' }).click();
  for (const name of [/^A \(1\)\.JPG/, /^new\.JPG/, /^B \(1\)\.JPG/]) {
    await page.getByRole('button', { name }).waitFor();
  }
  await upload(page, jpeg('A.JPG', 'purple'));
  expect(await all.isChecked()).toBe(false);
  await page.getByRole('button', { name: 'Skip' }).click();
  await page.getByText('1 skipped', { exact: true }).waitFor();
});

it.concurrent('zooms under the pointer and returns to fit when the slideshow starts', async (ctx) => {
  const { page } = await signIn(ctx, 'zoom');
  await upload(page, jpeg('spring.jpg', 'red'));
  await page.getByRole('button', { name: /^spring\.jpg/ }).click();
  const image = page.getByRole('img', { name: 'spring.jpg' });
  await image.locator('img[src]').evaluate((img: HTMLImageElement) => img.decode());
  const fit = (await image.boundingBox())!;
  const x = fit.width / 2 + 100;
  const y = fit.height / 2 - 100;
  const width = async () => (await image.boundingBox())?.width;
  await page.mouse.dblclick(x, y);
  await ctx.expect.poll(width).toBe(fit.width * 2.5);
  await page.mouse.dblclick(x, y);
  await ctx.expect.poll(width).toBe(fit.width);
  await page.mouse.wheel(0, -500);
  await ctx.expect.poll(width).toBeGreaterThan(fit.width);
  const zoomed = (await image.boundingBox())!;
  const scale = zoomed.width / fit.width;
  expect(zoomed.x + x * scale).toBeCloseTo(x, 1);
  expect(zoomed.y + y * scale).toBeCloseTo(y, 1);
  await page.getByRole('button', { name: 'Start slideshow' }).click();
  await ctx.expect.poll(width).toBe(fit.width);
});

it.concurrent('keeps the active preview while decoding and preloads just the next slide', async (ctx) => {
  const { page } = await signIn(ctx, 'slides');
  await upload(page, jpeg('spring.jpg', 'red'), jpeg('summer.jpg', 'blue'), jpeg('fall.jpg', 'green'));
  await page.getByText('3 uploaded', { exact: true }).waitFor();
  await page.reload();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/preview')) requests.push(request.url());
  });
  const resume = await page.evaluateHandle(() => {
    const gate = Promise.withResolvers<void>();
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      this.dataset.decoding = 'true';
      await gate.promise;
    };
    return gate.resolve;
  });
  await page
    .getByRole('button', { name: /^(spring|fall|summer)\.jpg/ })
    .nth(1)
    .click();
  const decoding = page.locator('img[data-decoding][loading="eager"]');
  await decoding.waitFor();
  const middle = (await page.getByRole('img').filter({ has: decoding }).getAttribute('aria-label'))!;
  const placeholder = page
    .getByRole('img', { name: middle })
    .locator('..')
    .locator('img[src^="data:"][loading="eager"]');
  await placeholder.waitFor();
  expect(requests).toHaveLength(1);
  await page.keyboard.press('ArrowLeft');
  await decoding.nth(1).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByText(middle, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start slideshow' }).click();
  await page.waitForFunction(() => !!document.fullscreenElement);
  expect(requests).toHaveLength(2);
  await resume.evaluate((resolve) => resolve());
  await placeholder.waitFor({ state: 'hidden' });
  await decoding.nth(2).waitFor();
  expect(requests).toHaveLength(3);
  expect(new Set(requests).size).toBe(3);
});

async function openAlbums(ctx: TestContext, shelfId: string) {
  const { page, prisma, userId } = await signIn(ctx, shelfId);
  const shelf = { shelfId, ownerId: userId };
  await prisma.album.create({
    data: { ...shelf, name: 'Family', subalbums: { create: { ...shelf, name: 'Beach' } } },
  });
  await page.reload();
  return page;
}

it.concurrent('keeps TV focus through nested albums, the viewer and refresh', async (ctx) => {
  const page = await openAlbums(ctx, 'tv-gallery');
  await upload(page, jpeg('spring.jpg', 'red'), jpeg('sea.jpg', 'blue'));
  await page.getByText('2 uploaded', { exact: true }).waitFor();
  await page.goto('/gallery?tv=1');
  const focus = page.locator(':focus');
  const press = (key: string) => page.keyboard.press(key);
  const family = page.getByRole('button', { name: /^Family/ });
  const beach = page.getByRole('button', { name: /^Beach/ });
  const photos = page.getByRole('button', { name: /^(spring|sea)\.jpg/ });
  await photos.first().and(focus).waitFor();
  await press('ArrowRight');
  await press('ArrowRight');
  await family.and(focus).waitFor();
  await press('Enter');
  await beach.and(focus).waitFor();
  await press('Enter');
  await beach.waitFor({ state: 'hidden' });
  await press('Escape');
  await beach.and(focus).waitFor();
  await press('Escape');
  await family.and(focus).waitFor();
  await press('ArrowLeft');
  await press('ArrowLeft');
  await photos.first().and(focus).waitFor();
  await press('Enter');
  const viewer = page.getByRole('dialog');
  await viewer.waitFor();
  await viewer.locator('[data-tv-preferred]:focus').waitFor();
  expect(await focus.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
  await press('ArrowRight');
  await press('ArrowDown');
  await viewer.getByRole('button', { name: 'Previous file' }).and(focus).waitFor();
  await press('ArrowRight');
  await viewer.getByRole('button', { name: 'Start slideshow' }).and(focus).waitFor();
  await press('Escape');
  await press('Escape');
  await photos.last().and(focus).waitFor();
  await photos.last().click();
  const close = viewer.getByRole('button', { name: 'Close viewer' });
  await close.waitFor();
  await viewer.click({ position: { x: 400, y: 300 } });
  await close.waitFor({ state: 'hidden' });
  await viewer.click({ position: { x: 400, y: 300 } });
  await close.click();
  await photos.last().and(focus).waitFor();
  await photos.first().click();
  await close.waitFor();
  await viewer.getByRole('button', { name: 'Next file' }).click();
  await viewer.getByRole('button', { name: 'Previous file', disabled: false }).waitFor();
  await page.goBack();
  await viewer.waitFor({ state: 'hidden' });
  await photos.last().and(focus).waitFor();
  await page.getByRole('button', { name: 'Refresh page' }).click();
  await photos.last().and(focus).waitFor();
});

it.concurrent('prevents album cycles and groups the selected branch under a new album', async (ctx) => {
  const page = await openAlbums(ctx, 'grouping');
  const family = page.getByRole('button', { name: /^Family/ });
  await family.press('Space');
  await selectionAction(page, 'Add to album');
  await page.getByText('Create an album first, then add your selection.').waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await selectionAction(page, 'Create album from selection');
  await page.getByRole('radio', { name: /Top-level album/, checked: true }).waitFor();
  await page.getByRole('radio', { name: /Family\. 1 album/, disabled: true }).waitFor();
  await page.getByRole('radio', { name: /Family \/ Beach/, disabled: true }).waitFor();
  await page.getByLabel('Album name').fill('Summer');
  await page.getByRole('button', { name: 'Create album', exact: true }).click();
  await page.getByRole('button', { name: /^Summer/ }).click();
  await family.click();
  await page.getByRole('button', { name: /^Beach/ }).waitFor();
  await page.getByRole('button', { name: 'Album actions' }).click();
  await page.getByText('Move album', { exact: true }).click();
  await page.getByRole('radio', { name: /Summer/, checked: true }).waitFor();
  expect(await page.getByRole('radio', { name: /Family|Beach/ }).count()).toBe(0);
});

it.concurrent('removes only direct photos and keeps the subalbum photo selected', async (ctx) => {
  const page = await openAlbums(ctx, 'removal');
  await upload(page, jpeg('spring.jpg', 'red'), jpeg('sea.jpg', 'blue'));
  await page.getByText('2 uploaded', { exact: true }).waitFor();
  const direct = page.getByRole('button', { name: /^spring\.jpg/ });
  const nested = page.getByRole('button', { name: /^sea\.jpg/ });
  for (const [photo, album] of [
    [direct, /Family\. 1 album/],
    [nested, /Family \/ Beach/],
  ] as const) {
    await photo.hover();
    await page.getByRole('button', { name: /^Select photo,/ }).click();
    await selectionAction(page, 'Add to album');
    await page.getByRole('button', { name: album }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  }
  await page.reload();
  await page.getByRole('button', { name: /^Family/ }).click();
  await page.getByRole('button', { name: 'Album actions' }).waitFor();
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByText('Photos only', { exact: true }).click();
  await direct.press('Space');
  await nested.press('Space');
  await selectionAction(page, 'Remove from album');
  await page.getByText(/Remove 1 photo from Family\?/).waitFor();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Removed 1 photo from album').waitFor();
  await page.getByRole('button', { name: /^Deselect photo, sea\.jpg/ }).waitFor();
  await direct.waitFor({ state: 'hidden' });
});
