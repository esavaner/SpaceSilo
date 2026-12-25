// Run with Node from the repository root. Reuse Core's installed Sharp.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { perch, perchViewBox } from '../../shared/src/assets/perch.ts';
import { lightColors, darkColors } from '../../shared/src/config/colors.ts';

const sharp = createRequire(new URL('../../core/package.json', import.meta.url))('sharp');
const asset = (path) => fileURLToPath(new URL('../src/assets/' + path, import.meta.url));
const output = (name) => asset('images/' + name + '.png');

function mark(colors, size, { scale = 1, background = false, radius = 0, monochrome = false } = {}) {
  const paths = Object.entries(perch)
    .map(([part, d]) => `<path fill="${colors.perch[part]}" d="${d}"/>`)
    .join('');
  // The Android launcher tints the whole layer. Cut the wing and eye out of its alpha mask.
  const mask = `<path fill="white" fill-rule="evenodd" d="${perch.body}${perch.wing}${perch.eye}"/>
    <path fill="white" d="${perch.shelf}"/>`;
  const paper = `<rect width="360" height="360" rx="${radius}" fill="${colors.surface.default}"/>`;
  const offset = (1 - scale) * 180;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${perchViewBox}">
    ${background ? paper : ''}
    <g transform="translate(${offset} ${offset}) scale(${scale})">${monochrome ? mask : paths}</g>
  </svg>`;
  return sharp(Buffer.from(svg));
}

for (const [colors, suffix] of [
  [lightColors, ''],
  [darkColors, '-dark'],
]) {
  await mark(colors, 1024, { scale: 0.79, background: true })
    .removeAlpha()
    .png()
    .toFile(output('icon' + suffix));
  await mark(colors, 576)
    .png()
    .toFile(output('splash' + suffix));
}
// Keep the outer tips of the tail and shelf inside the adaptive icon safe circle.
await mark(lightColors, 1024, { scale: 0.55 }).png().toFile(output('android-icon-foreground'));
await mark(lightColors, 1024, { scale: 0.55, monochrome: true }).png().toFile(output('android-icon-monochrome'));
await mark(lightColors, 48, { scale: 0.9, background: true, radius: 76 }).png().toFile(output('favicon'));

// Compose at 4x so the type and the shelf both survive TV downsampling.
const wordmark = await sharp({
  text: {
    text: `<span foreground="${darkColors.text.default}">${en.nav.app}</span>`,
    font: 'Inter ExtraBold 150',
    fontfile: asset('fonts/Inter-Variable.ttf'),
    rgba: true,
  },
})
  .png()
  .toBuffer({ resolveWithObject: true });
const banner = await sharp({
  create: { width: 1280, height: 720, channels: 3, background: darkColors.surface.default },
})
  .composite([
    { input: await mark(darkColors, 448).png().toBuffer(), top: 46, left: 416 },
    { input: wordmark.data, top: 488, left: Math.round((1280 - wordmark.info.width) / 2) },
  ])
  .png()
  .toBuffer();
await sharp(banner).resize(320, 180).removeAlpha().png().toFile(output('tv-banner'));
