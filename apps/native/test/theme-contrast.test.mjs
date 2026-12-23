import { describe, expect, it } from 'vitest';
import { baseColors, contrastTextColor, darkColors, lightColors } from '../../shared/src/config/colors';

const rgb = (hex) =>
  hex
    .slice(1)
    .match(/../g)
    .map((part) => parseInt(part, 16));

// Composite translucent fills before computing WCAG relative luminance.
function over(fill, backdrop) {
  const [r, g, b, alpha = 255] = rgb(fill);
  return [r, g, b].map((value, i) => Math.round(backdrop[i] + ((value - backdrop[i]) * alpha) / 255));
}

function luminance(channels) {
  const [r, g, b] = channels.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function check(foreground, background, minimum = 4.5) {
  const a = luminance(rgb(foreground));
  const b = luminance(background);
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  expect(ratio, `${foreground} on rgb(${background})`).toBeGreaterThanOrEqual(minimum);
}

describe.each([
  ['light', lightColors],
  ['dark', darkColors],
])('%s theme contrast', (_, colors) => {
  const { surface, text, primary, error } = colors;
  const panel = rgb(surface.weak);
  const inset = over(surface.default, panel);

  it('keeps settings, actions, placeholders and validation legible on nested surfaces', () => {
    for (const background of [rgb(surface.weak), panel, inset, over(surface.default, inset)]) {
      for (const ink of [text.default, text.secondary, text.error, text.success, text.warning, primary.inverted]) {
        check(ink, background);
      }
    }
    check(text.secondary, rgb(surface.stronger));
    check(colors.activeBadge.text, rgb(colors.activeBadge.background));
    check(colors.activeBadge.background, rgb(primary.default), 3);
  });

  it('preserves button labels across interaction states', () => {
    for (const fill of [primary.default, primary.hover, primary.active, error.base, error.hover, error.active]) {
      check(text.light, rgb(fill));
    }
    for (const fill of Object.values(colors.secondary)) check(text.default, rgb(fill));
    for (const fill of [colors.tertiary.hover, colors.tertiary.active]) check(primary.inverted, rgb(fill));
  });

  it('distinguishes switch tracks from their panel and thumb and selected tabs from their track', () => {
    for (const track of [colors.switchOff, primary.default, error.base]) {
      check(track, panel, 3);
      check(text.light, rgb(track), 3);
    }
    check(primary.default, inset, 3);
  });
});

it('keeps dark inputs darker than the surrounding panel', () => {
  const panel = rgb(darkColors.surface.weak);
  expect(luminance(over(darkColors.surface.default, panel))).toBeLessThan(luminance(panel));
});

it('keeps viewer labels legible over pure white media and during interaction', () => {
  const { white, black80 } = baseColors.base;
  check(white, over(black80, rgb(white)));
  check(white, rgb(baseColors.slate[700]));
  check(white, rgb(baseColors.blue[500]));
});

it('chooses legible initials and badge text even around the black and white crossover', () => {
  for (const color of ['#757575', '#767676', '#777777', ...Object.values(baseColors).flatMap(Object.values)]) {
    const background = over(color, rgb(baseColors.base.white));
    check(contrastTextColor(color), background);
  }
});
