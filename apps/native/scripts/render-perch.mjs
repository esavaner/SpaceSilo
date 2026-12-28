// Run with Node from the repository root. Reuse Core's installed Sharp.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { lightColors, darkColors } from '../../shared/src/config/colors.ts';

const sharp = createRequire(new URL('../../core/package.json', import.meta.url))('sharp');
const asset = (path) => fileURLToPath(new URL('../src/assets/' + path, import.meta.url));
const output = (name) => asset('images/' + name + '.png');

const shared = (name) => fileURLToPath(new URL('../../shared/src/assets/' + name, import.meta.url));
const logo = readFileSync(shared('perch.svg'));

// React Native and the splash screen share the same transparent image.
await sharp(logo).resize(576).toFile(shared('perch.png'));

// The beak and tail already span the tile. Use more of its height for browser shortcuts.
await sharp(logo)
  .resize(98, 112, { fit: 'fill' })
  .extract({ left: 1, top: 8, width: 96, height: 96 })
  .toFile(output('favicon'));

function launcher(padding, background, stylesheet) {
  return sharp(logo, { svg: { stylesheet } })
    .resize(1024 - padding * 2)
    .extend({ top: padding, bottom: padding, left: padding, right: padding, background });
}

const background = lightColors.surface.default;
await launcher(108, background).flatten({ background }).toFile(output('icon'));
// Keep the outer tips of the tail and shelf inside the adaptive icon safe circle.
await launcher(230, 'transparent').toFile(output('android-icon-foreground'));

// Android tints this layer. Cut the wing and eye out of its alpha mask.
const mask = await launcher(230, 'black', 'path { fill: white !important } #wing, #eye { fill: black !important }')
  .flatten()
  .greyscale()
  .png()
  .toBuffer();
await sharp({ create: { width: 1024, height: 1024, channels: 3, background: 'white' } })
  .joinChannel(mask)
  .toFile(output('android-icon-monochrome'));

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
    { input: await sharp(logo).resize(448).png().toBuffer(), top: 46, left: 416 },
    { input: wordmark.data, top: 488, left: Math.round((1280 - wordmark.info.width) / 2) },
  ])
  .png()
  .toBuffer();
await sharp(banner).resize(320, 180).removeAlpha().png().toFile(output('tv-banner'));
