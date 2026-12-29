import type { Page } from 'playwright';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { add, signIn } from '../test/fixtures/web';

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

it.concurrent('shows the JPEG as the main photo with its RAW and metadata after reload', async (ctx) => {
  const { page } = await signIn(ctx, 'companions');
  await upload(page, companion('A.JPG.xmp'), companion('A.RAF'), companion('B.dng'), jpeg('A.JPG', 'red'));
  await page.getByText('4 uploaded', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: /^B\.dng/ }).waitFor();
  await page.getByRole('button', { name: /^A\.JPG/ }).click();
  await page.getByRole('button', { name: 'Show details' }).click();
  await page.getByRole('tab', { name: 'Main · A.JPG', selected: true }).waitFor();
  await page.getByRole('tab', { name: 'Related file · A.JPG.xmp' }).waitFor();
  await page.getByRole('tab', { name: 'Related file · A.RAF' }).click();
  await page.getByText('A.RAF', { exact: true }).waitFor();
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
